import type postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.ts';
import type { IdentityProvider, VerificationOutcome } from '../auth/identity-provider.ts';
import {
  createQuestionPool,
  createTestClient,
  insertAdmin,
  truncateAll,
} from '../db/test-helpers.ts';
import type { AppInstance } from '../http/types.ts';
import { startPracticeRound, startTodaySession } from '../services/study-session.ts';

/**
 * 추가 연습 통합 테스트 (AGENTS.md §9 #19).
 *
 * 오늘 학습 완료 후에만 열리고, 하루 2회까지, streak·최근 기록에는 반영하지 않으며,
 * 답안은 복습 큐·숙련도에 반영되는지 실제 DB 로 검증한다.
 */
class AlwaysValidProvider implements IdentityProvider {
  readonly name = 'stub';
  verifyAnonKey(): Promise<VerificationOutcome> {
    return Promise.resolve({ status: 'valid' });
  }
}

interface SessionView {
  session: {
    id: string;
    studyDate: string;
    practiceRound: number;
    completedAt: string | null;
    score: number | null;
  };
  items: { questionRevisionId: string; slotSource: string; answered: boolean }[];
}

interface PracticeStatus {
  enabled: boolean;
  studyDate: string;
  dailyCompleted: boolean;
  maxRounds: number;
  startedRounds: number;
  completedRounds: number;
  current: SessionView | null;
}

interface ErrorBody {
  code: string;
  retryable: boolean;
  details?: { reason?: string };
}

/** KST 2026-08-17 14:00 */
const NOW = new Date('2026-08-17T05:00:00Z');

let sql: postgres.Sql;
let app: AppInstance;
let token: string;
let reviewerId: string;

function auth() {
  return { authorization: `Bearer ${token}` };
}

async function bootstrap(): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/bootstrap',
    payload: { anonKey: 'anon-practice-user' },
  });
  token = response.json<{ accessToken: string }>().accessToken;
}

async function startToday(): Promise<SessionView> {
  const response = await app.inject({ method: 'POST', url: '/v1/study/today', headers: auth() });
  expect(response.statusCode).toBe(200);
  return response.json<SessionView>();
}

async function getPractice() {
  return await app.inject({ method: 'GET', url: '/v1/study/practice', headers: auth() });
}

async function startPractice() {
  return await app.inject({ method: 'POST', url: '/v1/study/practice', headers: auth() });
}

/** 정답은 0 이다(test-helpers). 모든 문항에 같은 결과로 답하고 완료한다. */
async function finish(session: SessionView, correct: boolean) {
  for (const item of session.items) {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/sessions/${session.session.id}/answer`,
      headers: auth(),
      payload: { questionRevisionId: item.questionRevisionId, selectedIndex: correct ? 0 : 1 },
    });
    expect(response.statusCode).toBe(200);
  }
  return await app.inject({
    method: 'POST',
    url: `/v1/sessions/${session.session.id}/complete`,
    headers: auth(),
  });
}

async function startedPractice(): Promise<SessionView> {
  const response = await startPractice();
  expect(response.statusCode).toBe(200);
  const current = response.json<PracticeStatus>().current;
  expect(current).not.toBeNull();
  return current!;
}

beforeAll(() => {
  sql = createTestClient();
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  await truncateAll(sql);
  app = await buildApp({ identityProvider: new AlwaysValidProvider() });
  await app.ready();

  reviewerId = await insertAdmin(sql, 'reviewer@example.test');
  await createQuestionPool(sql, reviewerId, 20);
  await bootstrap();
});

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

describe('추가 연습 열림 조건', () => {
  it('인증 없이 조회하거나 시작할 수 없다', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/study/practice' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/study/practice' })).statusCode).toBe(401);
  });

  it('오늘 학습을 마치기 전에는 409 로 거부하고 세션을 만들지 않는다', async () => {
    const today = await startToday();

    const response = await startPractice();

    expect(response.statusCode).toBe(409);
    expect(response.json<ErrorBody>()).toMatchObject({
      code: 'STATE_CONFLICT',
      retryable: false,
      details: { reason: 'daily_not_completed' },
    });
    const status = (await getPractice()).json<PracticeStatus>();
    expect(status).toMatchObject({
      enabled: true,
      studyDate: '2026-08-17',
      dailyCompleted: false,
      maxRounds: 2,
      startedRounds: 0,
      completedRounds: 0,
      current: null,
    });
    const [row] = await sql<
      { count: string }[]
    >`select count(*)::text as count from study_sessions`;
    expect(row?.count).toBe('1');
    expect(today.session.practiceRound).toBe(0);
  });

  it('조회는 세션을 만들지 않는다', async () => {
    await finish(await startToday(), true);

    await getPractice();
    await getPractice();

    const [row] = await sql<
      { count: string }[]
    >`select count(*)::text as count from study_sessions`;
    expect(row?.count).toBe('1');
  });

  it('kill switch 가 꺼지면 시작은 503, 조회는 enabled=false 를 준다', async () => {
    await finish(await startToday(), true);
    await sql`
      insert into feature_flags (key, enabled, description)
      values ('extra_practice', false, '오늘 학습 완료 후 추가 연습')
    `;

    const response = await startPractice();

    expect(response.statusCode).toBe(503);
    expect(response.json<ErrorBody>().code).toBe('DEPENDENCY_UNAVAILABLE');
    expect((await getPractice()).json<PracticeStatus>().enabled).toBe(false);
  });
});

describe('추가 연습 회차', () => {
  it('오늘 나온 문항을 다시 내지 않고 복습 슬롯 없이 5문제를 고정한다', async () => {
    const today = await startToday();
    await finish(today, true);

    const practice = await startedPractice();

    expect(practice.session).toMatchObject({
      studyDate: '2026-08-17',
      practiceRound: 1,
      completedAt: null,
    });
    expect(practice.items).toHaveLength(5);
    expect(practice.items.map((item) => item.slotSource)).not.toContain('review');
    const todayIds = new Set(today.items.map((item) => item.questionRevisionId));
    expect(practice.items.filter((item) => todayIds.has(item.questionRevisionId))).toEqual([]);
  });

  it('진행 중인 회차가 있으면 연타·동시 요청에도 같은 회차를 돌려준다', async () => {
    await finish(await startToday(), true);

    const responses = await Promise.all([startPractice(), startPractice(), startPractice()]);
    const again = await startPractice();

    const ids = [...responses, again].map(
      (response) => response.json<PracticeStatus>().current?.session.id,
    );
    expect(new Set(ids).size).toBe(1);
    const [row] = await sql<{ count: string }[]>`
      select count(*)::text as count from study_sessions where practice_round = 1
    `;
    expect(row?.count).toBe('1');
    expect(again.json<PracticeStatus>().startedRounds).toBe(1);
  });

  it('하루 2회를 마치면 409 로 막고 오늘 학습 세션은 그대로 돌려준다', async () => {
    const today = await startToday();
    await finish(today, true);

    const first = await startedPractice();
    expect((await finish(first, true)).statusCode).toBe(200);
    const second = await startedPractice();
    expect(second.session.practiceRound).toBe(2);
    const firstIds = new Set(first.items.map((item) => item.questionRevisionId));
    expect(second.items.filter((item) => firstIds.has(item.questionRevisionId))).toEqual([]);
    expect((await finish(second, false)).statusCode).toBe(200);

    const blocked = await startPractice();

    expect(blocked.statusCode).toBe(409);
    expect(blocked.json<ErrorBody>().details?.reason).toBe('practice_limit_reached');
    expect((await getPractice()).json<PracticeStatus>()).toMatchObject({
      startedRounds: 2,
      completedRounds: 2,
      current: { session: { id: second.session.id, practiceRound: 2, score: 0 } },
    });
    expect((await startToday()).session.id).toBe(today.session.id);
  });

  it('새 문항이 5개보다 적게 남으면 반쪽 회차를 만들지 않고 409 로 알린다', async () => {
    await sql`
      update question_revisions set status = 'retired'
      where id in (select id from question_revisions order by id limit 12)
    `;
    // 남은 8문항 중 5개는 오늘 학습에 쓰인다.
    await finish(await startToday(), true);

    const response = await startPractice();

    expect(response.statusCode).toBe(409);
    expect(response.json<ErrorBody>().details?.reason).toBe('practice_pool_exhausted');
    const [row] = await sql<{ count: string }[]>`
      select count(*)::text as count from study_sessions where practice_round > 0
    `;
    expect(row?.count).toBe('0');
  });
});

describe('추가 연습 결과 반영 범위', () => {
  it('완료해도 streak 와 최근 기록은 오늘 학습만 따른다', async () => {
    const daily = await finish(await startToday(), true);
    expect(daily.json<{ streak: { days: number } }>().streak.days).toBe(1);

    const practice = await startedPractice();
    const completed = await finish(practice, false);

    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({
      session: { practiceRound: 1, score: 0 },
      streak: { days: 1, lastStreakDate: '2026-08-17' },
      alreadyCompleted: false,
    });
    const progress = await app.inject({ method: 'GET', url: '/v1/progress', headers: auth() });
    const body = progress.json<{
      streak: { days: number };
      recentDays: { studyDate: string; score: number | null; answeredCount: number }[];
      summary: { totalSeen: number; totalCorrect: number };
    }>();
    expect(body.streak.days).toBe(1);
    expect(body.recentDays.filter((day) => day.studyDate === '2026-08-17')).toEqual([
      expect.objectContaining({ score: 5, answeredCount: 5 }),
    ]);
    // 숙련도에는 오늘 학습 5개 + 추가 연습 5개가 모두 들어간다.
    expect(body.summary).toMatchObject({ totalSeen: 10, totalCorrect: 5 });
  });

  it('추가 연습 오답은 다음 날 복습 큐와 오답노트에 들어간다', async () => {
    await finish(await startToday(), true);
    const practice = await startedPractice();
    await finish(practice, false);

    const rows = await sql<{ review_due_at: Date | null; interval_step: number }[]>`
      select s.review_due_at, s.interval_step
      from user_question_state s
      join study_session_items i on i.canonical_question_id = s.canonical_question_id
      where i.session_id = ${practice.session.id}
    `;
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.interval_step).toBe(1);
      // KST 2026-08-18 00:00
      expect(row.review_due_at?.toISOString()).toBe('2026-08-17T15:00:00.000Z');
    }

    const notes = await app.inject({
      method: 'GET',
      url: '/v1/wrong-notes?status=unreviewed',
      headers: auth(),
    });
    expect(notes.json<{ total: number }>().total).toBe(5);

    // 다음 날 오늘 학습은 추가 연습 오답을 복습으로 다시 낸다.
    vi.setSystemTime(new Date('2026-08-18T05:00:00Z'));
    await bootstrap();
    const nextDay = await startToday();
    const practiceIds = new Set(practice.items.map((item) => item.questionRevisionId));
    const reviews = nextDay.items.filter((item) => item.slotSource === 'review');
    expect(reviews).toHaveLength(2);
    expect(reviews.every((item) => practiceIds.has(item.questionRevisionId))).toBe(true);
  });

  it('유예 중 어제 연습의 미응답 문항은 오늘 학습에 다시 배정하지 않는다', async () => {
    await finish(await startToday(), true);
    const previous = await startedPractice();
    vi.setSystemTime(new Date('2026-08-17T15:30:00Z'));
    await bootstrap();
    const today = await startToday();
    const reserved = new Set(previous.items.map((item) => item.questionRevisionId));
    expect(today.items.filter((item) => reserved.has(item.questionRevisionId))).toHaveLength(0);
    expect((await finish(today, false)).statusCode).toBe(200);
    expect((await finish(previous, true)).statusCode).toBe(200);
    const [row] = await sql<
      { count: number }[]
    >`select count(*)::int as count from user_question_state
      where last_result = 'wrong' and interval_step = 1 and review_due_at = '2026-08-18T15:00:00Z'`;
    expect(row?.count).toBe(5);
  });

  it.each(['daily-first', 'concurrent'])(
    '자정 직전 연습 요청이 늦어져도 다음 날 일일 배정과 겹치지 않는다 (%s)',
    async (order) => {
      await finish(await startToday(), true);
      const [user] = await sql<{ id: string }[]>`select id from users`;
      const before = new Date('2026-08-17T14:59:59.999Z');
      const after = new Date('2026-08-17T15:00:00Z');
      const today = startTodaySession(user!.id, after);
      if (order === 'daily-first') await today;
      const [daily, practice] = await Promise.all([today, startPracticeRound(user!.id, before)]);
      expect(practice.current?.items).toHaveLength(5);
      const reserved = new Set(practice.current!.items.map((item) => item.questionRevisionId));
      expect(daily.items.filter((item) => reserved.has(item.questionRevisionId))).toHaveLength(0);
    },
  );

  it('유예 중 어제 연습에서 이미 틀린 문제는 복습하되 남은 문제는 보호한다', async () => {
    await finish(await startToday(), true);
    const previous = await startedPractice();
    const wrongId = previous.items[0]!.questionRevisionId;
    const answer = await app.inject({
      method: 'POST',
      url: `/v1/sessions/${previous.session.id}/answer`,
      headers: auth(),
      payload: { questionRevisionId: wrongId, selectedIndex: 1 },
    });
    expect(answer.statusCode).toBe(200);
    vi.setSystemTime(new Date('2026-08-17T15:00:00Z'));
    await bootstrap();
    const today = await startToday();
    const ids = today.items.map((item) => item.questionRevisionId);
    expect(ids).toContain(wrongId);
    for (const item of previous.items.slice(1)) expect(ids).not.toContain(item.questionRevisionId);
    expect((await startToday()).session.id).toBe(today.session.id);
  });

  it('유예 중 5개를 채울 수 없으면 중복 배정하지 않고 01시부터 다시 출제한다', async () => {
    await finish(await startToday(), true);
    const previous = await startedPractice();
    const ids = previous.items.map((item) => item.questionRevisionId);
    await sql`update question_revisions set status = 'retired' where id not in ${sql(ids)}`;
    vi.setSystemTime(new Date('2026-08-17T15:59:59Z'));
    await bootstrap();
    const blocked = await app.inject({ method: 'POST', url: '/v1/study/today', headers: auth() });
    expect(blocked.statusCode).toBe(503);
    vi.setSystemTime(new Date('2026-08-17T16:00:00Z'));
    const daily = await startToday();
    expect(daily.items).toHaveLength(5);
  });

  it('유예 중 어제 연습과 오늘 일일 학습을 구분하고 01시에 어제 연습을 닫는다', async () => {
    await finish(await startToday(), true);
    const previous = await startedPractice();
    vi.setSystemTime(new Date('2026-08-17T15:30:00Z'));
    await bootstrap();
    const today = await startToday();
    expect(today.session.studyDate).toBe('2026-08-18');
    expect((await getPractice()).json<PracticeStatus>()).toMatchObject({
      studyDate: '2026-08-17',
      current: { session: { id: previous.session.id } },
      dailyCompleted: true,
      daily: { started: true, carriedOver: false, completed: false, yesterdayClosed: false },
    });
    vi.setSystemTime(new Date('2026-08-17T16:00:00Z'));
    await bootstrap();
    expect((await getPractice()).json<PracticeStatus>()).toMatchObject({
      studyDate: '2026-08-18',
      current: null,
      startedRounds: 0,
      dailyCompleted: false,
      daily: { started: true, carriedOver: false, completed: false, yesterdayClosed: false },
    });
  });

  it('날짜가 바뀌면 추가 연습 횟수가 새로 시작된다', async () => {
    await finish(await startToday(), true);
    await finish(await startedPractice(), true);

    vi.setSystemTime(new Date('2026-08-18T05:00:00Z'));
    await bootstrap();

    expect((await getPractice()).json<PracticeStatus>()).toMatchObject({
      studyDate: '2026-08-18',
      dailyCompleted: false,
      startedRounds: 0,
      current: null,
    });
  });
});
