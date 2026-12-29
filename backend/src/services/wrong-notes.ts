import { and, count, desc, eq, exists, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.ts';
import { questionRevisions } from '../db/schema/content.ts';
import {
  answers,
  studySessionItems,
  studySessions,
  userQuestionState,
} from '../db/schema/learning.ts';
import { selectedChoiceNote } from '../domain/questions.ts';
import { isReviewed } from '../domain/review-schedule.ts';
import { AppError } from '../http/errors.ts';

/**
 * 오답노트 (03 §3, 02 UX).
 *
 * 사용자가 **실제로 푼 revision** 을 보여준다. 문항이 수정돼도 그때 본 내용 그대로 재현된다 (09 §2).
 * voided 문항은 목록에서 제외한다. 잘못된 내용을 다시 학습시키지 않기 위해서다 (07 §9).
 * retired 문항은 내용 자체는 유효하므로 남기되 새 세션에 나오지 않는다는 표시를 준다.
 */

export interface WrongNoteItem {
  canonicalQuestionId: string;
  questionRevisionId: string;
  era: string;
  topic: string;
  difficulty: number;
  prompt: string;
  choices: string[];
  correctIndex: number;
  explanation: string;
  memoryKeyword: string | null;
  /** 사용자가 마지막으로 고른 선택지 */
  selectedIndex: number;
  /** 마지막으로 고른 오답 보기의 해설. 그 보기의 해설이 없으면 null */
  choiceNote: string | null;
  wrongCount: number;
  intervalStep: number;
  reviewDueAt: string | null;
  lastSeenAt: string;
  lastReviewedAt: string | null;
  reviewed: boolean;
  /** 더 이상 새 세션에 출제되지 않는 문항 */
  retired: boolean;
}

export interface WrongNoteQuery {
  era?: string | undefined;
  /** unreviewed | reviewed | all */
  status: 'unreviewed' | 'reviewed' | 'all';
  page: number;
  limit: number;
}

function toChoices(value: unknown): string[] {
  return Array.isArray(value) ? value.map((choice) => String(choice)) : [];
}

export interface WrongNoteList {
  items: WrongNoteItem[];
  page: number;
  limit: number;
  total: number;
}

export async function listWrongNotes(
  userId: string,
  query: WrongNoteQuery,
): Promise<WrongNoteList> {
  // JS Date로 판정하던 밀리초 경계와 동점을 유지한다.
  const reviewed = sql`${userQuestionState.lastReviewedAt} is not null and
    date_trunc('milliseconds', ${userQuestionState.lastReviewedAt}) >= date_trunc('milliseconds', ${userQuestionState.lastSeenAt})`;
  const latest = db
    .selectDistinctOn([studySessionItems.canonicalQuestionId], {
      canonicalQuestionId: studySessionItems.canonicalQuestionId,
      questionRevisionId: answers.questionRevisionId,
      selectedIndex: answers.selectedIndex,
      intervalStep: userQuestionState.intervalStep,
      reviewDueAt: userQuestionState.reviewDueAt,
      lastSeenAt: userQuestionState.lastSeenAt,
      lastReviewedAt: userQuestionState.lastReviewedAt,
      wrongCount: userQuestionState.wrongCount,
    })
    .from(studySessions)
    .innerJoin(studySessionItems, eq(studySessionItems.sessionId, studySessions.id))
    .innerJoin(
      answers,
      and(
        eq(answers.sessionId, studySessionItems.sessionId),
        eq(answers.questionRevisionId, studySessionItems.questionRevisionId),
      ),
    )
    .innerJoin(
      userQuestionState,
      and(
        eq(userQuestionState.userId, studySessions.userId),
        eq(userQuestionState.canonicalQuestionId, studySessionItems.canonicalQuestionId),
      ),
    )
    .where(
      and(
        eq(userQuestionState.userId, userId),
        eq(userQuestionState.lastResult, 'wrong'),
        query.status === 'all'
          ? undefined
          : query.status === 'reviewed'
            ? reviewed
            : sql`not (${reviewed})`,
      ),
    )
    .orderBy(studySessionItems.canonicalQuestionId, desc(answers.answeredAt), desc(answers.id))
    .as('latest');

  // 최신 답안을 먼저 고른다. 무효·시대 조건을 먼저 적용하면 예전 revision이 되살아난다.
  const eligible = db.$with('eligible').as(
    db
      .select()
      .from(latest)
      .where(
        exists(
          db
            .select({ id: questionRevisions.id })
            .from(questionRevisions)
            .where(
              and(
                eq(questionRevisions.id, latest.questionRevisionId),
                ne(questionRevisions.status, 'voided'),
                query.era == null ? undefined : eq(questionRevisions.era, query.era),
              ),
            ),
        ),
      ),
  );
  const totals = db
    .select({ total: count().as('total') })
    .from(eligible)
    .as('totals');
  const page = db
    .select()
    .from(eligible)
    .orderBy(desc(eligible.lastSeenAt), eligible.canonicalQuestionId)
    .limit(query.limit)
    .offset((query.page - 1) * query.limit)
    .as('page');

  // 같은 스냅샷에서 본문은 현재 페이지만 가져온다. 범위를 벗어나도 total 한 행은 남긴다.
  const rows = await db
    .with(eligible)
    .select({
      total: totals.total,
      state: {
        canonicalQuestionId: page.canonicalQuestionId,
        selectedIndex: page.selectedIndex,
        intervalStep: page.intervalStep,
        reviewDueAt: page.reviewDueAt,
        lastSeenAt: page.lastSeenAt,
        lastReviewedAt: page.lastReviewedAt,
        wrongCount: page.wrongCount,
      },
      revision: {
        id: questionRevisions.id,
        era: questionRevisions.era,
        topic: questionRevisions.topic,
        difficulty: questionRevisions.difficulty,
        prompt: questionRevisions.prompt,
        choices: questionRevisions.choices,
        correctIndex: questionRevisions.correctIndex,
        explanation: questionRevisions.explanation,
        memoryKeyword: questionRevisions.memoryKeyword,
        wrongAnswerNotes: questionRevisions.wrongAnswerNotes,
        status: questionRevisions.status,
      },
    })
    .from(totals)
    .leftJoin(page, sql`true`)
    .leftJoin(questionRevisions, eq(questionRevisions.id, page.questionRevisionId))
    .orderBy(desc(page.lastSeenAt), page.canonicalQuestionId);

  const items: WrongNoteItem[] = [];
  for (const { state, revision } of rows) {
    if (state == null || revision == null) continue;
    items.push({
      canonicalQuestionId: state.canonicalQuestionId,
      questionRevisionId: revision.id,
      era: revision.era,
      topic: revision.topic,
      difficulty: revision.difficulty,
      prompt: revision.prompt,
      choices: toChoices(revision.choices),
      correctIndex: revision.correctIndex,
      explanation: revision.explanation,
      memoryKeyword: revision.memoryKeyword,
      selectedIndex: state.selectedIndex,
      choiceNote: selectedChoiceNote(
        revision.wrongAnswerNotes,
        state.selectedIndex,
        revision.correctIndex,
      ),
      wrongCount: state.wrongCount,
      intervalStep: state.intervalStep,
      reviewDueAt: state.reviewDueAt?.toISOString() ?? null,
      lastSeenAt: state.lastSeenAt.toISOString(),
      lastReviewedAt: state.lastReviewedAt?.toISOString() ?? null,
      reviewed: isReviewed(state.lastSeenAt, state.lastReviewedAt),
      retired: revision.status === 'retired',
    });
  }
  return { items, page: query.page, limit: query.limit, total: rows[0]?.total ?? 0 };
}

export interface ReviewResult {
  canonicalQuestionId: string;
  lastReviewedAt: string;
  reviewed: boolean;
  /** 복습 간격은 바뀌지 않는다는 것을 클라이언트에 명시한다. */
  reviewDueAt: string | null;
  intervalStep: number;
}

/**
 * 오답노트 복습 기록 (03 §3).
 *
 * AGENTS.md §9 #6 (2026-08-17 확정): last_reviewed_at 만 기록한다.
 * review_due_at / interval_step / mastery 는 건드리지 않는다.
 * 정답 판정이 없는 자율 열람이라 이걸로 간격을 전진시키면 실제 재출제 기회를 잃는다.
 *
 * 여러 번 호출해도 결과가 같도록 마지막 시각만 갱신한다.
 */
export async function recordReview(
  userId: string,
  canonicalQuestionId: string,
  now: Date,
): Promise<ReviewResult> {
  // 같은 조건부 쓰기에서 확인해야 동시 정답 제출 뒤 복습으로 기록되지 않는다.
  const [updated] = await db
    .update(userQuestionState)
    .set({ lastReviewedAt: now })
    .where(
      and(
        eq(userQuestionState.userId, userId),
        eq(userQuestionState.canonicalQuestionId, canonicalQuestionId),
        eq(userQuestionState.lastResult, 'wrong'),
      ),
    )
    .returning({
      lastReviewedAt: userQuestionState.lastReviewedAt,
      lastSeenAt: userQuestionState.lastSeenAt,
      reviewDueAt: userQuestionState.reviewDueAt,
      intervalStep: userQuestionState.intervalStep,
    });

  if (updated == null) throw new AppError('NOT_FOUND');

  return {
    canonicalQuestionId,
    lastReviewedAt: (updated.lastReviewedAt ?? now).toISOString(),
    reviewed: isReviewed(updated.lastSeenAt, updated.lastReviewedAt),
    reviewDueAt: updated.reviewDueAt?.toISOString() ?? null,
    intervalStep: updated.intervalStep,
  };
}

/** 오답노트 요약. 홈 화면에서 미복습 개수를 보여줄 때 쓴다. */
export async function countUnreviewed(userId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(userQuestionState)
    .where(and(eq(userQuestionState.userId, userId), eq(userQuestionState.lastResult, 'wrong')));

  return Number(row?.value ?? 0);
}
