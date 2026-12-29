import { and, count, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.ts';
import { questionRevisions } from '../db/schema/content.ts';
import type { Era, Topic } from '../db/schema/enums.ts';
import { users } from '../db/schema/identity.ts';
import { answers, mastery, studySessionItems, studySessions } from '../db/schema/learning.ts';
import { withLiveJournalSubjects } from '../deletion-journal/runtime.ts';
import {
  compareMasteryAreas,
  buildProgressView,
  type MasteryAggregate,
  type ProgressView,
} from '../domain/mastery.ts';
import { currentStreakDays } from '../domain/streak.ts';
import {
  addDays,
  assertStudyDate,
  isWithinGraceWindow,
  startOfKstDay,
  toStudyDate,
  type StudyDate,
} from '../lib/kst.ts';

/**
 * 학습현황 (08 §2 GET /v1/progress, 02 UX 학습현황 화면).
 *
 * 07 §3 표시 규칙은 domain/mastery.ts 가 강제한다.
 * 이 파일은 데이터를 모으고 최근 7일 이력을 붙이는 역할만 한다.
 */

const RECENT_DAYS = 7;

export interface DailyRecord {
  studyDate: StudyDate;
  completed: boolean;
  /** 완료 전에는 null. 오늘 결과 화면과 같이 voided 를 뺀 유효 문항 기준으로 센다. */
  score: number | null;
  /** 유효 문항 중 답한 수 */
  answeredCount: number;
  /** voided 를 제외한 채점 대상 문항 수. score 의 분모다. */
  validCount: number;
}

export interface ProgressResponse extends ProgressView {
  streak: { days: number; lastStreakDate: string | null };
  recentDays: DailyRecord[];
}

export async function loadProgress(userId: string, now: Date): Promise<ProgressResponse> {
  const rows = await db
    .select({
      era: mastery.era,
      topic: mastery.topic,
      seenCount: mastery.seenCount,
      correctCount: mastery.correctCount,
      lastSeenAt: mastery.lastSeenAt,
    })
    .from(mastery)
    .where(eq(mastery.userId, userId));

  const aggregates: MasteryAggregate[] = rows.map((row) => ({
    era: row.era as Era,
    topic: row.topic as Topic,
    seenCount: row.seenCount,
    correctCount: row.correctCount,
    lastSeenAt: row.lastSeenAt ?? now,
  }));

  const view = buildProgressView(aggregates);

  const [profile] = await db
    .select({ streakDays: users.streakDays, lastStreakDate: users.lastStreakDate })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const lastStreakDate =
    profile?.lastStreakDate == null ? null : assertStudyDate(profile.lastStreakDate);
  const { recentDays, canFinishYesterday } = await loadRecentDays(userId, now);

  return {
    ...view,
    streak: {
      days: currentStreakDays(
        { streakDays: profile?.streakDays ?? 0, lastStreakDate },
        now,
        canFinishYesterday,
      ),
      lastStreakDate,
    },
    recentDays,
  };
}

/** 최근 7일 학습 이력. 학습하지 않은 날도 빈 칸으로 채워 달력처럼 쓸 수 있게 한다. */
async function loadRecentDays(
  userId: string,
  now: Date,
): Promise<{ recentDays: DailyRecord[]; canFinishYesterday: boolean }> {
  const today = toStudyDate(now);
  const from = addDays(today, -(RECENT_DAYS - 1));

  const sessions = await db
    .select({
      id: studySessions.id,
      studyDate: studySessions.studyDate,
      completedAt: studySessions.completedAt,
    })
    .from(studySessions)
    .where(
      and(
        eq(studySessions.userId, userId),
        gte(studySessions.studyDate, from),
        // 최근 기록은 날짜별 오늘 학습만 보여준다. 추가 연습은 숭련도에만 반영된다.
        eq(studySessions.practiceRound, 0),
      ),
    )
    .orderBy(desc(studySessions.studyDate));

  // 세션마다 따로 세면 N+1 이 된다. 한 번에 묶어서 센다.
  // 저장된 study_sessions.score 는 완료 시점 기록이라 이후 void 를 반영하지 않는다.
  // 결과 화면과 같은 기준(유효 문항·유효 답안)으로 조회 시점에 다시 센다 (09 §2).
  const counts = new Map<string, { valid: number; answered: number; correct: number }>();
  const sessionIds = sessions.map((session) => session.id);

  if (sessionIds.length > 0) {
    const isValid = sql`${questionRevisions.status} <> 'voided'`;
    const counted = await db
      .select({
        sessionId: studySessionItems.sessionId,
        valid: sql<number>`count(*) filter (where ${isValid})`.mapWith(Number),
        answered: sql<number>`count(${answers.sessionId}) filter (where ${isValid})`.mapWith(
          Number,
        ),
        correct: sql<number>`count(*) filter (where ${isValid} and ${answers.isCorrect})`.mapWith(
          Number,
        ),
      })
      .from(studySessionItems)
      .innerJoin(questionRevisions, eq(questionRevisions.id, studySessionItems.questionRevisionId))
      .leftJoin(
        answers,
        and(
          eq(answers.sessionId, studySessionItems.sessionId),
          eq(answers.questionRevisionId, studySessionItems.questionRevisionId),
        ),
      )
      .where(inArray(studySessionItems.sessionId, sessionIds))
      .groupBy(studySessionItems.sessionId);

    for (const row of counted) {
      counts.set(row.sessionId, { valid: row.valid, answered: row.answered, correct: row.correct });
    }
  }

  const byDate = new Map(sessions.map((session) => [session.studyDate, session]));

  const records: DailyRecord[] = [];
  for (let offset = RECENT_DAYS - 1; offset >= 0; offset -= 1) {
    const date = addDays(today, -offset);
    const session = byDate.get(date);
    const counted = session == null ? undefined : counts.get(session.id);
    const completed = session?.completedAt != null;

    records.push({
      studyDate: date,
      completed,
      score: completed ? (counted?.correct ?? 0) : null,
      answeredCount: counted?.answered ?? 0,
      validCount: counted?.valid ?? 0,
    });
  }

  // 빈 달력 칸도 completed=false다. 어제 실제로 시작한 일일 세션만 이월한다.
  const yesterday = byDate.get(addDays(today, -1));
  return {
    recentDays: records,
    canFinishYesterday:
      isWithinGraceWindow(now) && yesterday != null && yesterday.completedAt == null,
  };
}

/**
 * 숙련도 전체 재계산 (07 §9).
 *
 * void 처리된 문항을 집계에서 빼고 answers 이력으로부터 mastery 를 다시 만든다.
 * 멱등하다. 몇 번 돌려도 같은 결과가 된다.
 */
export async function recalculateMastery(userId: string, now: Date): Promise<MasteryAggregate[]> {
  const id = userId.toLowerCase();
  const rows = await recalculateMasteryBatch([id], now);
  return rows.map(({ userId: _id, ...area }) => area).sort(compareMasteryAreas);
}

/** 원장과 사용자 행을 같은 순서로 잠근 뒤 묶음별로 확정한다. */
export async function recalculateMasteryBatch(userIds: string[], now: Date) {
  return await withLiveJournalSubjects(userIds, async (liveIds) => {
    if (liveIds.length === 0) return [];
    return await db.transaction(async (tx) => {
      // 답안 제출과 같은 잠금을 먼저 잡고, 다음 SQL에서 최신 이력을 읽는다.
      const locked = await tx
        .select({ id: users.id, identityStatus: users.identityStatus })
        .from(users)
        .where(inArray(users.id, liveIds))
        .orderBy(users.id)
        .for('update');
      const activeIds = locked
        .filter((user) => user.identityStatus !== 'deleted')
        .map((user) => user.id);
      if (activeIds.length === 0) return [];

      const aggregates = await tx
        .select({
          userId: studySessions.userId,
          era: sql<Era>`${questionRevisions.era}`,
          topic: sql<Topic>`${questionRevisions.topic}`,
          seenCount: count(),
          correctCount: sql<number>`count(*) filter (where ${answers.isCorrect})`.mapWith(Number),
          lastSeenAt: sql`max(${answers.answeredAt})`.mapWith(answers.answeredAt),
        })
        .from(answers)
        .innerJoin(studySessions, eq(studySessions.id, answers.sessionId))
        .innerJoin(
          studySessionItems,
          and(
            eq(studySessionItems.sessionId, answers.sessionId),
            eq(studySessionItems.questionRevisionId, answers.questionRevisionId),
          ),
        )
        .innerJoin(questionRevisions, eq(questionRevisions.id, answers.questionRevisionId))
        .where(
          and(inArray(studySessions.userId, activeIds), ne(questionRevisions.status, 'voided')),
        )
        .groupBy(studySessions.userId, questionRevisions.era, questionRevisions.topic);

      // 유효한 답안이 하나도 남지 않은 사용자의 이전 숙련도도 지운다.
      await tx.delete(mastery).where(inArray(mastery.userId, activeIds));
      if (aggregates.length > 0) {
        await tx.insert(mastery).values(aggregates.map((row) => ({ ...row, recalculatedAt: now })));
      }
      return aggregates;
    });
  });
}

/** KST 오늘 00:00 (테스트 및 조회 경계용) */
export function startOfToday(now: Date): Date {
  return startOfKstDay(toStudyDate(now));
}
