import { and, count, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.ts';
import { questionRevisions } from '../db/schema/content.ts';
import type { Era, Topic } from '../db/schema/enums.ts';
import { users } from '../db/schema/identity.ts';
import { answers, mastery, studySessionItems, studySessions } from '../db/schema/learning.ts';
import { withLiveJournalSubject } from '../deletion-journal/runtime.ts';
import {
  compareMasteryAreas,
  buildProgressView,
  type MasteryAggregate,
  type ProgressView,
} from '../domain/mastery.ts';
import { currentStreakDays } from '../domain/streak.ts';
import { AppError } from '../http/errors.ts';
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
 *
 * 7단계에서 void 이벤트와 배치 job 에 연결한다. 여기서는 재계산 자체만 제공한다.
 */
export async function recalculateMastery(userId: string, now: Date): Promise<MasteryAggregate[]> {
  try {
    return await withLiveJournalSubject(userId, async () =>
      db.transaction(async (tx) => {
        // submitAnswer 와 같은 사용자 잠금을 snapshot 전에 잡는다.
        // SELECT 를 트랜잭션 안으로 옮기는 것만으로는 READ COMMITTED 의 증분 유실을 막지 못한다.
        const [user] = await tx
          .select({ identityStatus: users.identityStatus })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');
        // 삭제 배치는 이미 deleted 로 바꾼 사용자만 파기한다. 늦은 job 이 데이터를 되살리지 않는다.
        if (user == null || user.identityStatus === 'deleted') return [];

        // 사용자 잠금 뒤 같은 snapshot에서 집계한다. 무효 답안을 빼고 영역당 한 행만 받는다.
        const aggregates = await tx
          .select({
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
          .where(and(eq(studySessions.userId, userId), ne(questionRevisions.status, 'voided')))
          .groupBy(questionRevisions.era, questionRevisions.topic);
        aggregates.sort(compareMasteryAreas);
        // 전량 교체가 가장 단순하고 멱등하다. 사용자당 행 수가 최대 48개(시대 8 × 주제 6)라 부담이 없다.
        await tx.delete(mastery).where(eq(mastery.userId, userId));

        if (aggregates.length > 0) {
          await tx.insert(mastery).values(
            aggregates.map((row) => ({
              userId,
              era: row.era,
              topic: row.topic,
              seenCount: row.seenCount,
              correctCount: row.correctCount,
              lastSeenAt: row.lastSeenAt,
              recalculatedAt: now,
            })),
          );
        }

        return aggregates;
      }),
    );
  } catch (error) {
    // 원장 intent 는 main DB 반영보다 먼저 저장된다. 삭제 대상은 재계산할 필요가 없다.
    if (error instanceof AppError && error.code === 'USER_DELETED') return [];
    throw error;
  }
}

/** KST 오늘 00:00 (테스트 및 조회 경계용) */
export function startOfToday(now: Date): Date {
  return startOfKstDay(toStudyDate(now));
}
