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

/**
 * 결과 정합성과 자정 유예창 통합 테스트 (07 §9, 09 §1·§2).
 *
 * - 완료 뒤 문항이 void 되어도 점수와 분모를 같은 기준으로 다시 센다.
 *   세션 조회·완료 재요청·최근 7일 기록이 같은 값을 낸다.
 * - 23:59 에 시작한 세션은 01:00 KST 전까지 오늘 조회·추가 연습 조회로 그대로 이어진다.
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
    validCount: number;
  };
  items: { questionRevisionId: string; answered: boolean; voided: boolean }[];
}

interface DailyProgress {
  started: boolean;
  carriedOver: boolean;
  completed: boolean;
  answeredCount: number;
  validCount: number;
  yesterdayClosed: boolean;
}

interface PracticeStatus {
  studyDate: string;
  dailyCompleted: boolean;
  startedRounds: number;
  current: SessionView | null;
  daily: DailyProgress;
}

interface CompleteBody {
  session: { id: string; studyDate: string; score: number; completedAt: string };
  streak: { days: number; lastStreakDate: string };
  validCount: number;
  alreadyCompleted: boolean;
}

interface RecentDay {
  studyDate: string;
  completed: boolean;
  score: number | null;
  answeredCount: number;
  validCount: number;
}

/** KST 2026-08-17 14:00 */
const NOON = new Date('2026-08-17T05:00:00Z');
/** KST 2026-08-17 23:59 */
const BEFORE_MIDNIGHT = new Date('2026-08-17T14:59:00Z');
/** KST 2026-08-18 00:30 — 유예창 안 */
const AFTER_MIDNIGHT = new Date('2026-08-17T15:30:00Z');
/** KST 2026-08-18 01:00 — 유예창 종료 */
const GRACE_END = new Date('2026-08-17T16:00:00Z');

let sql: postgres.Sql;
let app: AppInstance;
let token: string;
let reviewerId: string;

function auth() {
  return { authorization: `Bearer ${token}` };
}

/** 토큰은 30분짜리라 시계를 옮길 때마다 같은 사용자로 다시 받는다. */
async function at(instant: Date): Promise<void> {
  vi.setSystemTime(instant);
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/bootstrap',
    payload: { anonKey: 'anon-integrity-user' },
  });
  // 처음에는 계정을 만들고(201), 이후에는 같은 계정으로 토큰만 다시 받는다(200).
  expect([200, 201]).toContain(response.statusCode);
  token = response.json<{ accessToken: string }>().accessToken;
}

async function startToday(): Promise<SessionView> {
  const response = await app.inject({ method: 'POST', url: '/v1/study/today', headers: auth() });
  expect(response.statusCode).toBe(200);
  return response.json<SessionView>();
}

async function answer(sessionId: string, questionRevisionId: string, selectedIndex: number) {
  return await app.inject({
    method: 'POST',
    url: `/v1/sessions/${sessionId}/answer`,
    headers: auth(),
    payload: { questionRevisionId, selectedIndex },
  });
}

/** 정답은 0 이다(test-helpers). correct 에 든 슬롯만 맞힌다. */
async function answerSlots(
  session: SessionView,
  slots: number[],
  correct: (slot: number) => boolean,
) {
  for (const slot of slots) {
    const item = session.items[slot]!;
    const response = await answer(
      session.session.id,
      item.questionRevisionId,
      correct(slot) ? 0 : 1,
    );
    expect(response.statusCode).toBe(200);
  }
}

async function complete(sessionId: string) {
  return await app.inject({
    method: 'POST',
    url: `/v1/sessions/${sessionId}/complete`,
    headers: auth(),
  });
}

async function getPractice(): Promise<PracticeStatus> {
  const response = await app.inject({ method: 'GET', url: '/v1/study/practice', headers: auth() });
  expect(response.statusCode).toBe(200);
  return response.json<PracticeStatus>();
}

async function startPractice() {
  return await app.inject({ method: 'POST', url: '/v1/study/practice', headers: auth() });
}

async function recentDay(studyDate: string): Promise<RecentDay | undefined> {
  const response = await app.inject({ method: 'GET', url: '/v1/progress', headers: auth() });
  expect(response.statusCode).toBe(200);
  return response
    .json<{ recentDays: RecentDay[] }>()
    .recentDays.find((day) => day.studyDate === studyDate);
}

async function voidRevision(revisionId: string): Promise<void> {
  await sql`
    update question_revisions set status = 'voided', status_reason = '중대한 사실 오류'
    where id = ${revisionId}
  `;
}

beforeAll(() => {
  sql = createTestClient();
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
  await truncateAll(sql);
  app = await buildApp({ identityProvider: new AlwaysValidProvider() });
  await app.ready();

  reviewerId = await insertAdmin(sql, 'reviewer@example.test');
  await createQuestionPool(sql, reviewerId, 20);
  await at(NOON);
});

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

describe('완료 뒤 void 정정 (07 §9, 09 §2)', () => {
  const ALL = [0, 1, 2, 3, 4];

  /** 조회·완료 재요청·최근 7일이 모두 같은 점수와 분모를 내는지 */
  async function expectScore(session: SessionView, score: number, validCount: number) {
    const viewed = await startToday();
    expect(viewed.session.id).toBe(session.session.id);
    expect(viewed.session).toMatchObject({ score, validCount });

    const replay = await complete(session.session.id);
    expect(replay.statusCode).toBe(200);
    expect(replay.json<CompleteBody>()).toMatchObject({
      session: { score },
      validCount,
      alreadyCompleted: true,
    });

    expect(await recentDay('2026-08-17')).toMatchObject({
      completed: true,
      score,
      validCount,
    });
  }

  it.each([
    {
      name: '맞힌 문항을 제외하면 5/5 가 4/4',
      wrongSlot: null,
      voidSlots: [0],
      score: 4,
      valid: 4,
    },
    { name: '틀린 문항을 제외하면 4/5 가 4/4', wrongSlot: 0, voidSlots: [0], score: 4, valid: 4 },
    {
      name: '맞힌 문항 둘을 제외하면 4/5 가 2/3',
      wrongSlot: 0,
      voidSlots: [1, 2],
      score: 2,
      valid: 3,
    },
    { name: '모두 제외하면 채점 대상이 없다', wrongSlot: 0, voidSlots: ALL, score: 0, valid: 0 },
  ])('$name', async ({ wrongSlot, voidSlots, score, valid }) => {
    const session = await startToday();
    await answerSlots(session, ALL, (slot) => slot !== wrongSlot);
    const first = await complete(session.session.id);
    expect(first.json<CompleteBody>()).toMatchObject({
      session: { score: wrongSlot == null ? 5 : 4 },
      validCount: 5,
      streak: { days: 1 },
    });

    for (const slot of voidSlots) await voidRevision(session.items[slot]!.questionRevisionId);

    await expectScore(session, score, valid);

    // 완료 기록·완료 시각·streak 는 그대로다. 저장된 완료 시점 점수도 감사용으로 남는다.
    const [stored] = await sql<{ score: number; completed_at: Date }[]>`
      select score, completed_at from study_sessions where id = ${session.session.id}
    `;
    expect(stored?.score).toBe(wrongSlot == null ? 5 : 4);
    expect(stored?.completed_at.toISOString()).toBe(first.json<CompleteBody>().session.completedAt);
    const replay = await complete(session.session.id);
    expect(replay.json<CompleteBody>()).toMatchObject({
      session: { completedAt: first.json<CompleteBody>().session.completedAt },
      streak: { days: 1 },
    });
  });

  it('완료 전 세션은 점수 없이 분모만 내려준다', async () => {
    const session = await startToday();
    expect(session.session).toMatchObject({ score: null, validCount: 5 });
    await voidRevision(session.items[0]!.questionRevisionId);
    expect((await startToday()).session).toMatchObject({ score: null, validCount: 4 });
  });
});

describe('자정 유예창 (09 §1)', () => {
  it('23:59 에 시작한 세션은 00:30 오늘 조회에서 그대로 이어 풀고 전날로 완료된다', async () => {
    await at(BEFORE_MIDNIGHT);
    const session = await startToday();
    expect(session.session.studyDate).toBe('2026-08-17');
    await answerSlots(session, [0, 1], () => true);

    await at(AFTER_MIDNIGHT);
    const resumed = await startToday();
    expect(resumed.session.id).toBe(session.session.id);
    expect(resumed.items.filter((item) => item.answered)).toHaveLength(2);
    expect((await getPractice()).daily).toEqual({
      started: true,
      carriedOver: true,
      completed: false,
      answeredCount: 2,
      validCount: 5,
      // 아직 마칠 수 있으니 마감 안내는 없다.
      yesterdayClosed: false,
    });

    await answerSlots(resumed, [2, 3, 4], () => true);
    const done = await complete(session.session.id);
    expect(done.statusCode).toBe(200);
    expect(done.json<CompleteBody>()).toMatchObject({
      session: { studyDate: '2026-08-17', score: 5 },
      streak: { days: 1, lastStreakDate: '2026-08-17' },
    });

    // 전날 세션을 마치면 오늘 조회는 새 날 세션을 연다. 전날 기록은 건드리지 않는다.
    const today = await startToday();
    expect(today.session.id).not.toBe(session.session.id);
    expect(today.session.studyDate).toBe('2026-08-18');
    expect((await getPractice()).daily).toMatchObject({ carriedOver: false, answeredCount: 0 });

    const sessions = await sql<{ study_date: string; done: boolean }[]>`
      select study_date::text, completed_at is not null as done
      from study_sessions order by study_date
    `;
    expect(sessions).toEqual([
      { study_date: '2026-08-17', done: true },
      { study_date: '2026-08-18', done: false },
    ]);
  });

  it('01:00 이 지나면 전날 미완료 세션을 잇지 않고 오늘 세션을 연다', async () => {
    await at(BEFORE_MIDNIGHT);
    const session = await startToday();
    await answerSlots(session, [0], () => true);

    await at(GRACE_END);
    // 홈은 오늘 학습을 시작하기 전에도 어제 학습이 마감됐다고 알릴 수 있다 (§9 #21).
    expect((await getPractice()).daily).toEqual({
      started: false,
      carriedOver: false,
      completed: false,
      answeredCount: 0,
      validCount: 0,
      yesterdayClosed: true,
    });

    const today = await startToday();
    expect(today.session.id).not.toBe(session.session.id);
    expect(today.session.studyDate).toBe('2026-08-18');
    expect((await getPractice()).daily).toMatchObject({
      carriedOver: false,
      started: true,
      yesterdayClosed: true,
    });

    // 마감된 전날 세션에는 더 답할 수 없다.
    const late = await answer(session.session.id, session.items[1]!.questionRevisionId, 0);
    expect(late.statusCode).toBe(409);
  });

  it('어제 학습을 마쳤거나 시작하지 않았으면 마감 안내가 없다', async () => {
    await at(GRACE_END);
    expect((await getPractice()).daily.yesterdayClosed).toBe(false);

    await at(BEFORE_MIDNIGHT);
    const session = await startToday();
    await answerSlots(session, [0, 1, 2, 3, 4], () => true);
    expect((await complete(session.session.id)).statusCode).toBe(200);

    await at(GRACE_END);
    expect((await getPractice()).daily.yesterdayClosed).toBe(false);
  });

  it('이미 마친 전날 세션은 00:30 에도 잇지 않는다', async () => {
    await at(BEFORE_MIDNIGHT);
    const session = await startToday();
    await answerSlots(session, [0, 1, 2, 3, 4], () => true);
    expect((await complete(session.session.id)).statusCode).toBe(200);

    await at(AFTER_MIDNIGHT);
    const today = await startToday();
    expect(today.session.studyDate).toBe('2026-08-18');
  });

  it('23:50 에 시작한 추가 연습은 00:30 에도 진행 중으로 보이고 전날 회차로 마친다', async () => {
    await at(BEFORE_MIDNIGHT);
    const daily = await startToday();
    await answerSlots(daily, [0, 1, 2, 3, 4], () => true);
    expect((await complete(daily.session.id)).statusCode).toBe(200);
    const started = await startPractice();
    expect(started.statusCode).toBe(200);
    const round = started.json<PracticeStatus>().current!;
    await answerSlots(round, [0, 1], () => true);

    await at(AFTER_MIDNIGHT);
    const status = await getPractice();
    expect(status).toMatchObject({
      studyDate: '2026-08-17',
      dailyCompleted: true,
      startedRounds: 1,
    });
    expect(status.current?.session.id).toBe(round.session.id);

    // 다시 시작을 눌러도 새 회차를 만들지 않고 진행 중인 전날 회차를 돌려준다.
    const resumed = await startPractice();
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json<PracticeStatus>().current?.session.id).toBe(round.session.id);

    await answerSlots(round, [2, 3, 4], () => true);
    const done = await complete(round.session.id);
    expect(done.json<CompleteBody>()).toMatchObject({
      session: { studyDate: '2026-08-17', score: 5 },
      // 추가 연습은 streak 를 바꾸지 않는다.
      streak: { days: 1, lastStreakDate: '2026-08-17' },
    });

    // 회차를 마치면 현황은 새 날로 넘어가고, 오늘 학습 전이라 추가 연습은 닫혀 있다.
    const after = await getPractice();
    expect(after).toMatchObject({
      studyDate: '2026-08-18',
      dailyCompleted: false,
      startedRounds: 0,
    });
    expect((await startPractice()).statusCode).toBe(409);
  });

  it('01:00 이 지나면 전날 추가 연습은 현황에서 사라지고 답할 수 없다', async () => {
    await at(BEFORE_MIDNIGHT);
    const daily = await startToday();
    await answerSlots(daily, [0, 1, 2, 3, 4], () => true);
    expect((await complete(daily.session.id)).statusCode).toBe(200);
    const round = (await startPractice()).json<PracticeStatus>().current!;

    await at(GRACE_END);
    expect(await getPractice()).toMatchObject({ studyDate: '2026-08-18', current: null });
    const late = await answer(round.session.id, round.items[0]!.questionRevisionId, 0);
    expect(late.statusCode).toBe(409);
  });
});
