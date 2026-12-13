import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.ts';
import { questionRevisions, questions } from '../db/schema/content.ts';
import { users } from '../db/schema/identity.ts';
import {
  MAX_PRACTICE_ROUNDS,
  answers,
  mastery,
  studySessionItems,
  studySessions,
  userQuestionState,
} from '../db/schema/learning.ts';
import { withLiveJournalSubject } from '../deletion-journal/runtime.ts';
import { AppError } from '../http/errors.ts';
import { assertStudyDate, canCompleteSessionAt, toStudyDate, type StudyDate } from '../lib/kst.ts';
import {
  SESSION_SIZE,
  selectDailySet,
  selectPracticeSet,
  type MasterySnapshot,
  type PoolQuestion,
  type SchedulerInput,
  type SelectedSlot,
} from '../domain/session-scheduler.ts';
import { nextReviewState } from '../domain/review-schedule.ts';
import { nextStreak } from '../domain/streak.ts';

/**
 * 오늘 학습 세션 (08 §2·§4, 09 §1~2).
 *
 * 서버가 정하는 것: study_date, 5문항 구성, 정답 여부, 점수, 완료 상태, streak.
 * 클라이언트는 어떤 문항을 풀지도, 며칠인지도 결정하지 않는다.
 */

export interface SessionItemView {
  slotIndex: number;
  slotSource: string;
  questionRevisionId: string;
  era: string;
  topic: string;
  difficulty: number;
  prompt: string;
  choices: string[];
  /** voided 문항은 유효 답안에서 제외된다 (07 §9). */
  voided: boolean;
  answered: boolean;
  selectedIndex?: number;
  isCorrect?: boolean;
  /** 답한 문항에만 채워진다. 풀기 전에는 정답을 내려보내지 않는다. */
  correctIndex?: number;
  explanation?: string;
}

export interface SessionView {
  session: {
    id: string;
    studyDate: StudyDate;
    /** 0 = 오늘 학습, 1 이상 = 추가 연습 회차 */
    practiceRound: number;
    completedAt: string | null;
    score: number | null;
    createdAt: string;
  };
  items: SessionItemView[];
}

function toChoices(value: unknown): string[] {
  return Array.isArray(value) ? value.map((choice) => String(choice)) : [];
}

/** 세션과 문항을 조회해 응답 형태로 만든다. 정답은 답한 문항에만 포함한다. */
async function loadSessionView(sessionId: string): Promise<SessionView> {
  const [session] = await db
    .select()
    .from(studySessions)
    .where(eq(studySessions.id, sessionId))
    .limit(1);

  if (session == null) throw new AppError('NOT_FOUND');

  const rows = await db
    .select({
      slotIndex: studySessionItems.slotIndex,
      slotSource: studySessionItems.slotSource,
      revisionId: questionRevisions.id,
      era: questionRevisions.era,
      topic: questionRevisions.topic,
      difficulty: questionRevisions.difficulty,
      prompt: questionRevisions.prompt,
      choices: questionRevisions.choices,
      correctIndex: questionRevisions.correctIndex,
      explanation: questionRevisions.explanation,
      status: questionRevisions.status,
      selectedIndex: answers.selectedIndex,
      isCorrect: answers.isCorrect,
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
    .where(eq(studySessionItems.sessionId, sessionId))
    .orderBy(studySessionItems.slotIndex);

  return {
    session: {
      id: session.id,
      studyDate: assertStudyDate(session.studyDate),
      practiceRound: session.practiceRound,
      completedAt: session.completedAt?.toISOString() ?? null,
      score: session.score,
      createdAt: session.createdAt.toISOString(),
    },
    items: rows.map((row) => {
      const answered = row.selectedIndex != null;
      const item: SessionItemView = {
        slotIndex: row.slotIndex,
        slotSource: row.slotSource,
        questionRevisionId: row.revisionId,
        era: row.era,
        topic: row.topic,
        difficulty: row.difficulty,
        prompt: row.prompt,
        choices: toChoices(row.choices),
        voided: row.status === 'voided',
        answered,
      };

      if (answered && row.selectedIndex != null && row.isCorrect != null) {
        item.selectedIndex = row.selectedIndex;
        item.isCorrect = row.isCorrect;
        item.correctIndex = row.correctIndex;
        item.explanation = row.explanation;
      }

      return item;
    }),
  };
}

interface SchedulingContext {
  targetExamId: string | null;
  input: SchedulerInput;
}

/** 출제 후보·복습 상태·숙련도를 한 번에 읽는다. 오늘 학습과 추가 연습이 같은 입력을 쓴다. */
async function loadSchedulingContext(userId: string, now: Date): Promise<SchedulingContext> {
  const [profile] = await db
    .select({ targetGrade: users.targetGrade, targetExamId: users.targetExamId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  // 출제 후보는 published revision 뿐이다. retired/voided 는 제외된다 (08 §4).
  const poolRows = await db
    .select({
      canonicalQuestionId: questionRevisions.questionId,
      revisionId: questionRevisions.id,
      era: questionRevisions.era,
      topic: questionRevisions.topic,
      difficulty: questionRevisions.difficulty,
    })
    .from(questionRevisions)
    .where(eq(questionRevisions.status, 'published'));

  if (poolRows.length < SESSION_SIZE) {
    // 문항이 모자라면 반쪽 세션을 만들지 않는다. 운영 문제이므로 503 으로 알린다.
    throw new AppError('DEPENDENCY_UNAVAILABLE', {
      userMessage: '오늘의 문제를 준비하는 중이에요. 잠시 후 다시 시도해주세요.',
      details: { availableQuestions: poolRows.length, required: SESSION_SIZE },
    });
  }

  const stateRows = await db
    .select({
      canonicalQuestionId: userQuestionState.canonicalQuestionId,
      reviewDueAt: userQuestionState.reviewDueAt,
      lastSeenAt: userQuestionState.lastSeenAt,
    })
    .from(userQuestionState)
    .where(eq(userQuestionState.userId, userId));

  const masteryRows = await db
    .select({
      era: mastery.era,
      topic: mastery.topic,
      seenCount: mastery.seenCount,
      correctCount: mastery.correctCount,
    })
    .from(mastery)
    .where(eq(mastery.userId, userId));

  return {
    targetExamId: profile?.targetExamId ?? null,
    input: {
      // era/topic 은 DB 에서 text 로 오지만 CHECK 제약이 값 집합을 보장한다.
      pool: poolRows as PoolQuestion[],
      states: stateRows,
      mastery: masteryRows as MasterySnapshot[],
      targetGrade: profile?.targetGrade ?? null,
      now,
    },
  };
}

async function findSessionId(
  userId: string,
  studyDate: StudyDate,
  practiceRound: number,
): Promise<string | null> {
  const [row] = await db
    .select({ id: studySessions.id })
    .from(studySessions)
    .where(
      and(
        eq(studySessions.userId, userId),
        eq(studySessions.studyDate, studyDate),
        eq(studySessions.practiceRound, practiceRound),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * 세션과 5개 슬롯을 한 트랜잭션에 넣는다.
 *
 * UNIQUE(user_id, study_date, practice_round) 가 같은 회차의 중복 생성을 막는다.
 * 동시 요청이 먼저 만들었다면 그 세션을 그대로 돌려준다.
 */
async function createSession(params: {
  userId: string;
  studyDate: StudyDate;
  practiceRound: number;
  targetExamId: string | null;
  selection: SelectedSlot[];
}): Promise<string> {
  const { userId, studyDate, practiceRound, targetExamId, selection } = params;

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(studySessions)
        .values({
          userId,
          studyDate,
          practiceRound,
          ...(targetExamId == null ? {} : { targetExamId }),
        })
        .returning({ id: studySessions.id });

      if (created == null) throw new AppError('INTERNAL_ERROR');

      // 5행이 아니면 커밋 시점에 deferred 제약 트리거가 트랜잭션 전체를 되돌린다.
      await tx.insert(studySessionItems).values(
        selection.map((slot) => ({
          sessionId: created.id,
          questionRevisionId: slot.revisionId,
          canonicalQuestionId: slot.canonicalQuestionId,
          slotIndex: slot.slotIndex,
          slotSource: slot.slotSource,
        })),
      );

      return created.id;
    });
  } catch (error) {
    const raced = await findSessionId(userId, studyDate, practiceRound);
    if (raced != null) return raced;
    throw error;
  }
}

/**
 * 오늘 세션 생성 또는 재사용 (08 §2 멱등).
 *
 * practice_round 0 행이 하루 한 오늘 학습이다. 추가 연습 회차와 섞이지 않는다.
 */
export async function startTodaySession(userId: string, now: Date): Promise<SessionView> {
  const studyDate = toStudyDate(now);

  const existing = await findSessionId(userId, studyDate, 0);
  if (existing != null) return await loadSessionView(existing);

  const context = await loadSchedulingContext(userId, now);
  const selection = selectDailySet(context.input);

  if (selection.length < SESSION_SIZE) {
    throw new AppError('DEPENDENCY_UNAVAILABLE', {
      userMessage: '오늘의 문제를 준비하는 중이에요. 잠시 후 다시 시도해주세요.',
      details: { selected: selection.length, required: SESSION_SIZE },
    });
  }

  const sessionId = await createSession({
    userId,
    studyDate,
    practiceRound: 0,
    targetExamId: context.targetExamId,
    selection,
  });
  return await loadSessionView(sessionId);
}

export interface PracticeStatus {
  studyDate: StudyDate;
  /** 오늘 학습을 마쳐야 추가 연습이 열린다. */
  dailyCompleted: boolean;
  maxRounds: number;
  /** 오늘 시작한 추가 연습 회차 수 (진행 중 포함) */
  startedRounds: number;
  completedRounds: number;
  /** 오늘 가장 최근 추가 연습. 아직 없으면 null */
  current: SessionView | null;
}

interface RoundRow {
  id: string;
  practiceRound: number;
  completedAt: Date | null;
}

async function loadTodayRounds(userId: string, studyDate: StudyDate): Promise<RoundRow[]> {
  return await db
    .select({
      id: studySessions.id,
      practiceRound: studySessions.practiceRound,
      completedAt: studySessions.completedAt,
    })
    .from(studySessions)
    .where(and(eq(studySessions.userId, userId), eq(studySessions.studyDate, studyDate)))
    .orderBy(asc(studySessions.practiceRound));
}

async function toPracticeStatus(studyDate: StudyDate, rows: RoundRow[]): Promise<PracticeStatus> {
  const practice = rows.filter((row) => row.practiceRound > 0);
  const latest = practice.at(-1);

  return {
    studyDate,
    dailyCompleted: rows.some((row) => row.practiceRound === 0 && row.completedAt != null),
    maxRounds: MAX_PRACTICE_ROUNDS,
    startedRounds: practice.length,
    completedRounds: practice.filter((row) => row.completedAt != null).length,
    current: latest == null ? null : await loadSessionView(latest.id),
  };
}

/** 오늘의 추가 연습 현황. 조회만 하고 세션을 만들지 않는다. */
export async function getPracticeStatus(userId: string, now: Date): Promise<PracticeStatus> {
  const studyDate = toStudyDate(now);
  return await toPracticeStatus(studyDate, await loadTodayRounds(userId, studyDate));
}

/**
 * 추가 연습 회차 시작 (AGENTS.md §9 #19).
 *
 * - 오늘 학습을 마친 뒤에만 연다.
 * - 진행 중인 회차가 있으면 새로 만들지 않고 그 회차를 돌려준다(연타·재진입 멱등).
 * - 하루 MAX_PRACTICE_ROUNDS 회까지. 오늘 이미 나온 문항은 다시 내지 않는다.
 */
export async function startPracticeRound(userId: string, now: Date): Promise<PracticeStatus> {
  const studyDate = toStudyDate(now);
  const rows = await loadTodayRounds(userId, studyDate);

  const daily = rows.find((row) => row.practiceRound === 0);
  if (daily?.completedAt == null) {
    throw new AppError('STATE_CONFLICT', {
      userMessage: '오늘의 5문제를 먼저 풀어주세요.',
      details: { reason: 'daily_not_completed' },
    });
  }

  const latest = rows.at(-1) ?? daily;
  if (latest.practiceRound > 0 && latest.completedAt == null) {
    return await toPracticeStatus(studyDate, rows);
  }

  if (latest.practiceRound >= MAX_PRACTICE_ROUNDS) {
    throw new AppError('STATE_CONFLICT', {
      userMessage: '오늘 추가 연습을 모두 마쳤어요. 내일 다시 만나요.',
      details: { reason: 'practice_limit_reached', maxRounds: MAX_PRACTICE_ROUNDS },
    });
  }

  const usedToday = await db
    .select({ canonicalQuestionId: studySessionItems.canonicalQuestionId })
    .from(studySessionItems)
    .where(
      inArray(
        studySessionItems.sessionId,
        rows.map((row) => row.id),
      ),
    );

  const context = await loadSchedulingContext(userId, now);
  const selection = selectPracticeSet({
    ...context.input,
    excludeCanonicalIds: new Set(usedToday.map((row) => row.canonicalQuestionId)),
  });

  if (selection.length < SESSION_SIZE) {
    // 문항이 바닥난 것은 재시도로 풀리지 않는다. 사용자가 판단할 수 있게 409 로 알린다.
    throw new AppError('STATE_CONFLICT', {
      userMessage: '지금은 더 풀 수 있는 새 문제가 없어요. 내일 다시 만나요.',
      details: { reason: 'practice_pool_exhausted', selected: selection.length },
    });
  }

  await createSession({
    userId,
    studyDate,
    practiceRound: latest.practiceRound + 1,
    targetExamId: context.targetExamId,
    selection,
  });

  return await toPracticeStatus(studyDate, await loadTodayRounds(userId, studyDate));
}

export interface AnswerResult {
  isCorrect: boolean;
  correctIndex: number;
  explanation: string;
  wrongAnswerNotes: unknown;
  memoryKeyword: string | null;
  answeredCount: number;
  validCount: number;
  /** 같은 답을 다시 보냈을 때 기존 판정을 그대로 돌려줬는지 */
  replayed: boolean;
}

/**
 * 답안 제출 (08 §2: 서버 판정, answer immutable).
 *
 * 연타로 같은 답이 두 번 오면 기존 판정을 그대로 돌려준다(중복 행을 만들지 않는다).
 * 같은 문항에 다른 답을 보내면 422 로 거부한다.
 */
export async function submitAnswer(
  userId: string,
  sessionId: string,
  questionRevisionId: string,
  selectedIndex: number,
  now: Date,
): Promise<AnswerResult> {
  // 외부 원장 → 사용자 → canonical question → revision 순서로만 잠근다.
  const { item, isCorrect, replayed } = await withLiveJournalSubject(userId, async () =>
    db.transaction(async (tx) => {
      // 전체 재계산도 이 잠금을 snapshot 전에 잡는다. 증분과 전량 교체가 교차하지 않는다.
      const [user] = await tx
        .select({ identityStatus: users.identityStatus })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (user == null || user.identityStatus === 'deleted') throw new AppError('USER_DELETED');
      if (user.identityStatus !== 'active') throw new AppError('FORBIDDEN');

      const [session] = await tx
        .select()
        .from(studySessions)
        .where(eq(studySessions.id, sessionId))
        .limit(1);

      if (session == null || session.userId !== userId) throw new AppError('NOT_FOUND');

      const studyDate = assertStudyDate(session.studyDate);
      if (!canCompleteSessionAt(studyDate, now)) {
        throw new AppError('STATE_CONFLICT', {
          userMessage: '이 세션은 마감됐어요. 오늘 문제를 새로 시작해주세요.',
        });
      }

      // 발행 경로는 canonical question 을 먼저 잠근다. 복습 상태 INSERT 의 FK 잠금도
      // revision 잠금보다 먼저 잡아 발행(canonical → revision)과의 역순 대기를 피한다.
      const [assigned] = await tx
        .select({ canonicalQuestionId: studySessionItems.canonicalQuestionId })
        .from(studySessionItems)
        .innerJoin(questions, eq(questions.id, studySessionItems.canonicalQuestionId))
        .where(
          and(
            eq(studySessionItems.sessionId, sessionId),
            eq(studySessionItems.questionRevisionId, questionRevisionId),
          ),
        )
        .for('key share', { of: questions });
      if (assigned == null) throw new AppError('NOT_FOUND');

      const [item] = await tx
        .select({
          era: questionRevisions.era,
          topic: questionRevisions.topic,
          correctIndex: questionRevisions.correctIndex,
          explanation: questionRevisions.explanation,
          wrongAnswerNotes: questionRevisions.wrongAnswerNotes,
          memoryKeyword: questionRevisions.memoryKeyword,
          status: questionRevisions.status,
        })
        .from(questionRevisions)
        .where(eq(questionRevisions.id, questionRevisionId))
        .for('share');
      if (item == null) throw new AppError('NOT_FOUND');

      const [existing] = await tx
        .select({ selectedIndex: answers.selectedIndex, isCorrect: answers.isCorrect })
        .from(answers)
        .where(
          and(eq(answers.sessionId, sessionId), eq(answers.questionRevisionId, questionRevisionId)),
        )
        .limit(1);

      if (existing != null) {
        if (existing.selectedIndex !== selectedIndex)
          throw new AppError('ANSWER_ALREADY_SUBMITTED');
        return { item, isCorrect: existing.isCorrect, replayed: true };
      }

      // 이미 제출한 답안의 재생은 유지하지만, void 뒤에는 새 답안을 만들지 않는다.
      // 같은 SHARE 잠금 안에서 검사하므로 뒤따르는 void 는 기존 답안만 감사용으로 보존한다.
      if (item.status === 'voided') {
        throw new AppError('STATE_CONFLICT', {
          userMessage: '이 문제는 학습에서 제외됐어요. 새로고침 후 이어서 풀어주세요.',
          details: { revisionStatus: 'voided' },
        });
      }

      const isCorrect = selectedIndex === item.correctIndex;
      await tx.insert(answers).values({
        sessionId,
        questionRevisionId,
        selectedIndex,
        isCorrect,
      });

      // SHARE 잠금은 판정부터 커밋까지 void 와 직렬화한다. 뒤따르는 void 는 job 으로 제외한다.
      await applyReviewState(tx, {
        userId,
        canonicalQuestionId: assigned.canonicalQuestionId,
        isCorrect,
        studyDate,
        answeredAt: now,
      });

      await applyMastery(tx, {
        userId,
        era: item.era,
        topic: item.topic,
        isCorrect,
        answeredAt: now,
      });

      return { item, isCorrect, replayed: false };
    }),
  );

  const progress = await countProgress(sessionId);

  return {
    isCorrect,
    correctIndex: item.correctIndex,
    explanation: item.explanation,
    wrongAnswerNotes: item.wrongAnswerNotes,
    memoryKeyword: item.memoryKeyword,
    answeredCount: progress.answeredValid,
    validCount: progress.valid,
    replayed,
  };
}

/**
 * 복습 상태 갱신 (07 §2, 08 §1).
 *
 * user_question_state 는 canonical question 기준이다.
 * 문항이 새 revision 으로 바뀌어도 사용자의 복습 상태는 그대로 이어진다.
 */
async function applyReviewState(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    userId: string;
    canonicalQuestionId: string;
    isCorrect: boolean;
    studyDate: StudyDate;
    answeredAt: Date;
  },
): Promise<void> {
  const [current] = await tx
    .select({ intervalStep: userQuestionState.intervalStep })
    .from(userQuestionState)
    .where(
      and(
        eq(userQuestionState.userId, params.userId),
        eq(userQuestionState.canonicalQuestionId, params.canonicalQuestionId),
      ),
    )
    .limit(1);

  const next = nextReviewState(current?.intervalStep ?? null, params.isCorrect, params.studyDate);

  await tx
    .insert(userQuestionState)
    .values({
      userId: params.userId,
      canonicalQuestionId: params.canonicalQuestionId,
      intervalStep: next.intervalStep,
      reviewDueAt: next.reviewDueAt,
      lastResult: next.lastResult,
      lastSeenAt: params.answeredAt,
      wrongCount: params.isCorrect ? 0 : 1,
      correctCount: params.isCorrect ? 1 : 0,
    })
    .onConflictDoUpdate({
      target: [userQuestionState.userId, userQuestionState.canonicalQuestionId],
      set: {
        intervalStep: next.intervalStep,
        reviewDueAt: next.reviewDueAt,
        lastResult: next.lastResult,
        lastSeenAt: params.answeredAt,
        wrongCount: params.isCorrect
          ? userQuestionState.wrongCount
          : sql`${userQuestionState.wrongCount} + 1`,
        correctCount: params.isCorrect
          ? sql`${userQuestionState.correctCount} + 1`
          : userQuestionState.correctCount,
        updatedAt: params.answeredAt,
      },
    });
}

/**
 * 시대×주제 숙련도 증분 갱신 (03 §2, 07 §3).
 *
 * 답안 시점에는 published 문항만 출제되므로 그대로 집계한다.
 * 나중에 void 되면 7단계의 재계산 job 이 mastery 를 다시 계산한다 (07 §9).
 */
async function applyMastery(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    userId: string;
    era: string;
    topic: string;
    isCorrect: boolean;
    answeredAt: Date;
  },
): Promise<void> {
  await tx
    .insert(mastery)
    .values({
      userId: params.userId,
      era: params.era,
      topic: params.topic,
      seenCount: 1,
      correctCount: params.isCorrect ? 1 : 0,
      lastSeenAt: params.answeredAt,
    })
    .onConflictDoUpdate({
      target: [mastery.userId, mastery.era, mastery.topic],
      set: {
        seenCount: sql`${mastery.seenCount} + 1`,
        correctCount: params.isCorrect ? sql`${mastery.correctCount} + 1` : mastery.correctCount,
        lastSeenAt: params.answeredAt,
        updatedAt: params.answeredAt,
      },
    });
}

interface SessionProgress {
  /** voided 를 제외한 유효 문항 수 */
  valid: number;
  /** 유효 문항 중 답한 수 */
  answeredValid: number;
  /** 유효 문항 중 정답 수 */
  correctValid: number;
}

async function countProgress(
  sessionId: string,
  executor: Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db = db,
): Promise<SessionProgress> {
  const rows = await executor
    .select({
      status: questionRevisions.status,
      selectedIndex: answers.selectedIndex,
      isCorrect: answers.isCorrect,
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
    .where(eq(studySessionItems.sessionId, sessionId));

  // 07 §9: void 문항은 집계에서 제외한다. 사용자의 실수로 취급하지 않는다.
  const valid = rows.filter((row) => row.status !== 'voided');

  return {
    valid: valid.length,
    answeredValid: valid.filter((row) => row.selectedIndex != null).length,
    correctValid: valid.filter((row) => row.isCorrect === true).length,
  };
}

export interface CompleteResult {
  session: {
    id: string;
    studyDate: StudyDate;
    practiceRound: number;
    score: number;
    completedAt: string;
  };
  streak: { days: number; lastStreakDate: StudyDate };
  validCount: number;
  alreadyCompleted: boolean;
}

/**
 * 세션 완료 (08 §2: 유효 답안 기준 완료/streak/통계).
 *
 * void 로 유효 문항이 줄어도 학습 완료와 streak 는 유지한다 (07 §9, 09 §2).
 */
export async function completeSession(
  userId: string,
  sessionId: string,
  now: Date,
): Promise<CompleteResult> {
  // 답안과 같은 외부 원장 → 사용자 순서다. 세션/진행/streak 는 사용자 잠금 뒤에 읽는다.
  // 같은 세션의 연타와 유예창의 전날/오늘 완료가 오래된 상태를 덮어쓰지 못한다.
  return await withLiveJournalSubject(userId, async () =>
    db.transaction(async (tx) => {
      const [profile] = await tx
        .select({
          identityStatus: users.identityStatus,
          streakDays: users.streakDays,
          lastStreakDate: users.lastStreakDate,
        })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (profile == null || profile.identityStatus === 'deleted') {
        throw new AppError('USER_DELETED');
      }
      if (profile.identityStatus !== 'active') throw new AppError('FORBIDDEN');

      const [session] = await tx
        .select()
        .from(studySessions)
        .where(and(eq(studySessions.id, sessionId), eq(studySessions.userId, userId)))
        .limit(1);
      if (session == null) throw new AppError('NOT_FOUND');

      const studyDate = assertStudyDate(session.studyDate);

      if (session.completedAt != null) {
        // 재요청은 오류가 아니다. 같은 결과를 그대로 돌려준다.
        return {
          session: {
            id: session.id,
            studyDate,
            practiceRound: session.practiceRound,
            score: session.score ?? 0,
            completedAt: session.completedAt.toISOString(),
          },
          streak: {
            days: profile.streakDays,
            lastStreakDate: assertStudyDate(profile.lastStreakDate ?? studyDate),
          },
          validCount: (await countProgress(sessionId, tx)).valid,
          alreadyCompleted: true,
        };
      }

      if (!canCompleteSessionAt(studyDate, now)) {
        throw new AppError('STATE_CONFLICT', {
          userMessage: '이 세션은 마감됐어요. 오늘 문제를 새로 시작해주세요.',
        });
      }

      const progress = await countProgress(sessionId, tx);

      if (progress.answeredValid < progress.valid) {
        throw new AppError('STATE_CONFLICT', {
          userMessage: '아직 풀지 않은 문제가 있어요.',
          details: { answered: progress.answeredValid, required: progress.valid },
        });
      }

      const completedAt = new Date();
      const currentStreak = {
        streakDays: profile.streakDays,
        lastStreakDate:
          profile.lastStreakDate == null ? null : assertStudyDate(profile.lastStreakDate),
      };
      // streak 는 오늘 학습(practice_round 0)만 반영한다. 추가 연습은 이어가기 기록을 바꾸지 않는다.
      const streak =
        session.practiceRound === 0 ? nextStreak(currentStreak, studyDate) : currentStreak;

      await tx
        .update(studySessions)
        .set({ score: progress.correctValid, completedAt })
        .where(eq(studySessions.id, sessionId));

      await tx
        .update(users)
        .set({
          streakDays: streak.streakDays,
          ...(streak.lastStreakDate == null ? {} : { lastStreakDate: streak.lastStreakDate }),
          lastSeenAt: completedAt,
        })
        .where(eq(users.id, userId));

      return {
        session: {
          id: session.id,
          studyDate,
          practiceRound: session.practiceRound,
          score: progress.correctValid,
          completedAt: completedAt.toISOString(),
        },
        streak: { days: streak.streakDays, lastStreakDate: streak.lastStreakDate ?? studyDate },
        validCount: progress.valid,
        alreadyCompleted: false,
      };
    }),
  );
}
