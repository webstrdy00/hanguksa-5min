import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm';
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
import {
  addDays,
  assertStudyDate,
  canCompleteSessionAt,
  isWithinGraceWindow,
  toStudyDate,
  type StudyDate,
} from '../lib/kst.ts';
import {
  SESSION_SIZE,
  selectDailySet,
  selectPracticeSet,
  type MasterySnapshot,
  type PoolQuestion,
  type SchedulerInput,
  type SelectedSlot,
} from '../domain/session-scheduler.ts';
import { selectedChoiceNote } from '../domain/questions.ts';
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
  memoryKeyword?: string | null;
  /** 고른 오답 보기의 해설. 재진입해도 답한 직후와 같은 해설을 보여 준다. */
  choiceNote?: string | null;
}

export interface SessionView {
  session: {
    id: string;
    studyDate: StudyDate;
    /** 0 = 오늘 학습, 1 이상 = 추가 연습 회차 */
    practiceRound: number;
    completedAt: string | null;
    /**
     * 완료 전에는 null. 유효 문항(voided 제외) 중 맞힌 수를 조회 시점에 다시 센다.
     * 완료 뒤 문항이 void 되어도 validCount 와 같은 기준이라 5/4 같은 표시가 생기지 않는다 (09 §2).
     */
    score: number | null;
    /** voided 를 제외한 채점 대상 문항 수. score 의 분모다. */
    validCount: number;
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
      // 미답 문항의 긴 해설은 DB에서 가져오지 않는다. 선택지 0도 답안이다.
      explanation: sql<
        string | null
      >`case when ${answers.selectedIndex} is not null then ${questionRevisions.explanation} end`,
      memoryKeyword: questionRevisions.memoryKeyword,
      wrongAnswerNotes:
        sql<unknown>`case when ${answers.selectedIndex} is not null then ${questionRevisions.wrongAnswerNotes} end`.mapWith(
          questionRevisions.wrongAnswerNotes,
        ),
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

  // study_sessions.score 는 완료 시점 기록으로만 남긴다. 표시 점수는 countProgress 와 같은 기준이다.
  const valid = rows.filter((row) => row.status !== 'voided');

  return {
    session: {
      id: session.id,
      studyDate: assertStudyDate(session.studyDate),
      practiceRound: session.practiceRound,
      completedAt: session.completedAt?.toISOString() ?? null,
      score:
        session.completedAt == null ? null : valid.filter((row) => row.isCorrect === true).length,
      validCount: valid.length,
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

      if (row.selectedIndex != null && row.isCorrect != null && row.explanation != null) {
        item.selectedIndex = row.selectedIndex;
        item.isCorrect = row.isCorrect;
        item.correctIndex = row.correctIndex;
        item.explanation = row.explanation;
        item.memoryKeyword = row.memoryKeyword;
        item.choiceNote = selectedChoiceNote(
          row.wrongAnswerNotes,
          row.selectedIndex,
          row.correctIndex,
        );
      }

      return item;
    }),
  };
}

type StudyTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface NewSession {
  userId: string;
  studyDate: StudyDate;
  practiceRound: number;
  now: Date;
}

interface SchedulingContext {
  targetExamId: string | null;
  input: SchedulerInput;
}

/** 출제 후보·복습 상태·숙련도를 한 번에 읽는다. 오늘 학습과 추가 연습이 같은 입력을 쓴다. */
async function loadSchedulingContext(
  tx: StudyTransaction,
  params: NewSession,
): Promise<SchedulingContext> {
  const { userId, now, practiceRound } = params;
  // 출제 후보는 published revision 뿐이다. retired/voided 는 제외된다 (08 §4).
  const poolRows = await tx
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

  // 배정과 답안 제출이 겹쳐도 복습 상태와 미응답 목록이 서로 다른 시점을 보지 않게 한다.
  // 자정 양쪽의 배정 요청은 같은 사용자 행을 잠그고, 일반 일일 학습은 잠그지 않는다.
  const profileQuery = tx
    .select({ targetGrade: users.targetGrade, targetExamId: users.targetExamId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const [profile] = await (practiceRound > 0 || isWithinGraceWindow(now)
    ? profileQuery.for('no key update')
    : profileQuery);

  const stateRows = await tx
    .select({
      canonicalQuestionId: userQuestionState.canonicalQuestionId,
      reviewDueAt: userQuestionState.reviewDueAt,
      lastSeenAt: userQuestionState.lastSeenAt,
    })
    .from(userQuestionState)
    .where(eq(userQuestionState.userId, userId));

  const masteryRows = await tx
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

async function selectSlots(
  tx: StudyTransaction,
  params: NewSession,
  input: SchedulerInput,
): Promise<SelectedSlot[]> {
  const { userId, studyDate, practiceRound } = params;
  const practice = practiceRound > 0;
  const excluded = new Set<string>();

  if (practice || isWithinGraceWindow(input.now)) {
    const sessions = tx
      .select({ id: studySessionItems.canonicalQuestionId })
      .from(studySessions)
      .innerJoin(studySessionItems, eq(studySessionItems.sessionId, studySessions.id));
    const mine = eq(studySessions.userId, userId);
    const reserved = practice
      ? await sessions.where(
          and(
            mine,
            or(
              eq(studySessions.studyDate, studyDate),
              // 자정 직전 접수한 연습보다 다음 날 일일 학습이 먼저 배정될 수 있다.
              and(
                eq(studySessions.studyDate, addDays(studyDate, 1)),
                eq(studySessions.practiceRound, 0),
              ),
            ),
          ),
        )
      : await sessions
          .leftJoin(
            answers,
            and(
              eq(answers.sessionId, studySessionItems.sessionId),
              eq(answers.questionRevisionId, studySessionItems.questionRevisionId),
            ),
          )
          .where(
            and(
              mine,
              eq(studySessions.studyDate, addDays(studyDate, -1)),
              gt(studySessions.practiceRound, 0),
              isNull(studySessions.completedAt),
              // 이미 틀린 문항은 오늘의 정상적인 복습 후보가 될 수 있다.
              isNull(answers.sessionId),
            ),
          );
    for (const row of reserved) excluded.add(row.id);
  }

  const selection = practice
    ? selectPracticeSet({ ...input, excludeCanonicalIds: excluded })
    : selectDailySet(
        excluded.size === 0
          ? input
          : {
              ...input,
              pool: input.pool.filter((question) => !excluded.has(question.canonicalQuestionId)),
            },
      );
  if (selection.length === SESSION_SIZE) return selection;
  if (practice) {
    throw new AppError('STATE_CONFLICT', {
      userMessage: '지금은 더 풀 수 있는 새 문제가 없어요. 내일 다시 만나요.',
      details: { reason: 'practice_pool_exhausted', selected: selection.length },
    });
  }
  throw new AppError('DEPENDENCY_UNAVAILABLE', {
    userMessage: '오늘의 문제를 준비하는 중이에요. 잠시 후 다시 시도해주세요.',
    details: { selected: selection.length, required: SESSION_SIZE },
  });
}

/** 배정 확인과 5개 슬롯 삽입을 묶고, 같은 회차를 먼저 만든 요청이 있으면 그 세션을 돌려준다. */
async function createSession(params: NewSession): Promise<string> {
  const { userId, studyDate, practiceRound } = params;
  try {
    return await db.transaction(async (tx) => {
      const { input, targetExamId } = await loadSchedulingContext(tx, params);
      const selection = await selectSlots(tx, params, input);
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
  // 09 §1: 00:00~01:00 KST 에는 전날 시작한 세션을 아직 마칠 수 있다.
  // 그 세션이 남아 있으면 새 날 세션을 만들지 않고 이어서 풀게 한다. 마치면 오늘 세션이 열린다.
  const carried = await findCarriedDailyId(userId, now);
  if (carried != null) return await loadSessionView(carried);

  const studyDate = toStudyDate(now);

  const existing = await findSessionId(userId, studyDate, 0);
  if (existing != null) return await loadSessionView(existing);

  const sessionId = await createSession({
    userId,
    studyDate,
    practiceRound: 0,
    now,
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
  /** 홈이 세션을 만들지 않고 "시작 / 이어 풀기 / 결과 보기"를 고를 수 있게 주는 오늘 학습 진행 */
  daily: DailyProgress;
}

/**
 * POST /v1/study/today 가 돌려줄 오늘 학습의 진행 상태. 조회만 하고 세션을 만들지 않는다.
 * 유예창에 전날 미완료 세션이 있으면 그 세션이고 carriedOver 가 true 다.
 */
export interface DailyProgress {
  started: boolean;
  carriedOver: boolean;
  completed: boolean;
  /** 유효 문항 중 답한 수 */
  answeredCount: number;
  /** voided 를 제외한 문항 수. 아직 시작하지 않았으면 0 */
  validCount: number;
  /**
   * 전날 시작한 오늘 학습이 미완료인 채 유예창(01:00 KST)이 지났는지.
   * 홈이 "어제 학습은 마감됐어요"를 알리는 데 쓴다 (§9 #21). 유예창 안에서는 늘 false 다.
   */
  yesterdayClosed: boolean;
}

async function loadDailyProgress(
  daily: RoundRow | undefined,
  carriedOver: boolean,
  yesterdayClosed: boolean,
): Promise<DailyProgress> {
  const sessionId = daily?.id;
  if (sessionId == null) {
    return {
      started: false,
      carriedOver: false,
      completed: false,
      answeredCount: 0,
      validCount: 0,
      yesterdayClosed,
    };
  }

  const progress = await countProgress(sessionId);
  return {
    started: true,
    carriedOver,
    completed: daily?.completedAt != null,
    answeredCount: progress.answeredValid,
    validCount: progress.valid,
    yesterdayClosed,
  };
}

interface RoundRow {
  id: string;
  practiceRound: number;
  completedAt: Date | null;
}

/** 유예창(00:00~01:00 KST)에 아직 마칠 수 있는 전날 일일 학습. */
async function findCarriedDailyId(userId: string, now: Date): Promise<string | null> {
  if (!isWithinGraceWindow(now)) return null;
  const yesterday = addDays(toStudyDate(now), -1);

  const [row] = await db
    .select({ id: studySessions.id })
    .from(studySessions)
    .where(
      and(
        eq(studySessions.userId, userId),
        eq(studySessions.studyDate, yesterday),
        eq(studySessions.practiceRound, 0),
        isNull(studySessions.completedAt),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

// 하루 최대 3회차다. 유예 중에는 전날 연습 전체, 유예가 지나면 마감 안내에 필요한
// 전날 미완료 일일 학습만 함께 읽는다. 일일 학습과 연습은 서로 다른 날일 수 있다.
async function loadRounds(userId: string, now: Date) {
  const today = toStudyDate(now);
  const yesterday = addDays(today, -1);
  const inGrace = isWithinGraceWindow(now);
  const all = await db
    .select({
      id: studySessions.id,
      studyDate: studySessions.studyDate,
      practiceRound: studySessions.practiceRound,
      completedAt: studySessions.completedAt,
    })
    .from(studySessions)
    .where(
      and(
        eq(studySessions.userId, userId),
        or(
          eq(studySessions.studyDate, today),
          and(
            eq(studySessions.studyDate, yesterday),
            inGrace
              ? undefined
              : and(eq(studySessions.practiceRound, 0), isNull(studySessions.completedAt)),
          ),
        ),
      ),
    )
    .orderBy(asc(studySessions.practiceRound));

  const previous = all.filter((row) => row.studyDate === yesterday);
  const current = all.filter((row) => row.studyDate === today);
  const unfinishedDaily = previous.find(
    (row) => row.practiceRound === 0 && row.completedAt == null,
  );
  const carryDaily = inGrace && unfinishedDaily != null;
  const carryPractice =
    inGrace && previous.some((row) => row.practiceRound > 0 && row.completedAt == null);
  return {
    studyDate: carryPractice ? yesterday : today,
    rows: carryPractice ? previous : current,
    daily: carryDaily ? unfinishedDaily : current.find((row) => row.practiceRound === 0),
    carryDaily,
    yesterdayClosed: !inGrace && unfinishedDaily != null,
  };
}

async function toPracticeStatus({
  studyDate,
  rows,
  daily,
  carryDaily,
  yesterdayClosed,
}: Awaited<ReturnType<typeof loadRounds>>): Promise<PracticeStatus> {
  const practice = rows.filter((row) => row.practiceRound > 0);
  const latest = practice.at(-1);

  return {
    studyDate,
    dailyCompleted: rows.some((row) => row.practiceRound === 0 && row.completedAt != null),
    maxRounds: MAX_PRACTICE_ROUNDS,
    startedRounds: practice.length,
    completedRounds: practice.filter((row) => row.completedAt != null).length,
    current: latest == null ? null : await loadSessionView(latest.id),
    daily: await loadDailyProgress(daily, carryDaily, yesterdayClosed),
  };
}

/** 오늘의 추가 연습 현황. 조회만 하고 세션을 만들지 않는다. */
export async function getPracticeStatus(userId: string, now: Date): Promise<PracticeStatus> {
  return await toPracticeStatus(await loadRounds(userId, now));
}

/**
 * 추가 연습 회차 시작 (AGENTS.md §9 #19).
 *
 * - 오늘 학습을 마친 뒤에만 연다.
 * - 진행 중인 회차가 있으면 새로 만들지 않고 그 회차를 돌려준다(연타·재진입 멱등).
 * - 하루 MAX_PRACTICE_ROUNDS 회까지. 오늘 이미 나온 문항은 다시 내지 않는다.
 */
export async function startPracticeRound(userId: string, now: Date): Promise<PracticeStatus> {
  // 유예창의 전날 진행 중 회차는 아래 "진행 중이면 그대로 돌려준다" 분기로 이어진다.
  const rounds = await loadRounds(userId, now);
  const { studyDate, rows } = rounds;

  const daily = rows.find((row) => row.practiceRound === 0);
  if (daily?.completedAt == null) {
    throw new AppError('STATE_CONFLICT', {
      userMessage: '오늘의 5문제를 먼저 풀어주세요.',
      details: { reason: 'daily_not_completed' },
    });
  }

  const latest = rows.at(-1) ?? daily;
  if (latest.practiceRound > 0 && latest.completedAt == null) {
    return await toPracticeStatus(rounds);
  }

  if (latest.practiceRound >= MAX_PRACTICE_ROUNDS) {
    throw new AppError('STATE_CONFLICT', {
      userMessage: '오늘 추가 연습을 모두 마쳤어요. 내일 다시 만나요.',
      details: { reason: 'practice_limit_reached', maxRounds: MAX_PRACTICE_ROUNDS },
    });
  }

  await createSession({
    userId,
    studyDate,
    practiceRound: latest.practiceRound + 1,
    now,
  });
  return await getPracticeStatus(userId, now);
}

export interface AnswerResult {
  isCorrect: boolean;
  correctIndex: number;
  explanation: string;
  /** 고른 오답 보기의 해설. 정답이거나 해설이 없으면 null */
  choiceNote: string | null;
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
        .select({
          canonicalQuestionId: studySessionItems.canonicalQuestionId,
          intervalStep: userQuestionState.intervalStep,
        })
        .from(studySessionItems)
        .innerJoin(questions, eq(questions.id, studySessionItems.canonicalQuestionId))
        // 사용자 잠금으로 간격 갱신을 직렬화한다. KEY SHARE 대상은 questions만 유지한다.
        .leftJoin(
          userQuestionState,
          and(
            eq(userQuestionState.userId, userId),
            eq(userQuestionState.canonicalQuestionId, studySessionItems.canonicalQuestionId),
          ),
        )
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
        intervalStep: assigned.intervalStep,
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
    choiceNote: selectedChoiceNote(item.wrongAnswerNotes, selectedIndex, item.correctIndex),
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
  tx: StudyTransaction,
  params: {
    userId: string;
    canonicalQuestionId: string;
    intervalStep: number | null;
    isCorrect: boolean;
    studyDate: StudyDate;
    answeredAt: Date;
  },
): Promise<void> {
  const next = nextReviewState(params.intervalStep, params.isCorrect, params.studyDate);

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
  tx: StudyTransaction,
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
  executor: StudyTransaction | typeof db = db,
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
        // 재요청은 오류가 아니다. 완료 기록은 그대로 두고, 점수와 분모는 지금의 유효 문항으로
        // 함께 다시 센다. 완료 뒤 void 가 생겨도 세션 조회·최근 기록과 같은 값이 된다.
        const progress = await countProgress(sessionId, tx);
        return {
          session: {
            id: session.id,
            studyDate,
            practiceRound: session.practiceRound,
            score: progress.correctValid,
            completedAt: session.completedAt.toISOString(),
          },
          streak: {
            days: profile.streakDays,
            lastStreakDate: assertStudyDate(profile.lastStreakDate ?? studyDate),
          },
          validCount: progress.valid,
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
