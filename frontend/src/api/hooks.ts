import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  InfiniteData,
  UseInfiniteQueryResult,
  UseMutationResult,
  UseQueryResult,
} from '@tanstack/react-query';
import { ApiError, getSessionGeneration, request } from './client.ts';
import type { QueryClient } from '@tanstack/react-query';
import type {
  AnswerResponse,
  CompleteResponse,
  CorrectionNotice,
  ExamsResponse,
  FeatureFlag,
  PracticeStatus,
  ProgressResponse,
  ReportReason,
  SessionResponse,
  WrongNoteItem,
  WrongNotesResponse,
} from './types.ts';

/**
 * 서버 상태 훅 (공통 02 §1: 서버 상태와 화면 상태 분리).
 *
 * 재시도 정책은 공통 05 §2 를 따른다.
 * **429/503 만** 자동 재시도한다. 409/422 는 상태를 갱신하고 사용자가 선택해야 한다.
 */

function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (error instanceof ApiError) return error.retryable;
  // 네트워크 오류는 한 번 더 시도해본다.
  return true;
}

export const queryKeys = {
  exams: ['exams'] as const,
  session: ['session', 'today'] as const,
  practice: ['session', 'practice'] as const,
  /** 모든 탭·시대 필터의 오답노트. 무효화할 때 쓴다. */
  allWrongNotes: ['wrong-notes'] as const,
  wrongNotes: (status: string, era: string | null) => ['wrong-notes', status, era] as const,
  progress: ['progress'] as const,
  corrections: ['corrections'] as const,
  flags: ['feature-flags'] as const,
};

export function useExams(
  enabled: boolean,
  { retryOnMount = true } = {},
): UseQueryResult<ExamsResponse, unknown> {
  return useQuery({
    queryKey: queryKeys.exams,
    queryFn: () => request<ExamsResponse>('/v1/exams'),
    retryOnMount,
    retry: shouldRetry,
    enabled,
  });
}

export function useUpdateGoal(): UseMutationResult<
  { goal: ExamsResponse['goal'] },
  unknown,
  // targetExamId: null 은 목표 회차를 비운다(회차는 나중에 고르기).
  { targetGrade?: number; targetExamId?: string | null },
  number
> {
  const client = useQueryClient();

  return useMutation({
    onMutate: getSessionGeneration,
    mutationFn: (body) =>
      request<{ goal: ExamsResponse['goal'] }>('/v1/profile/goal', { method: 'PATCH', body }),
    onSuccess: ({ goal }, _body, generation) => {
      // 캐시를 비워도 먼저 보낸 PATCH의 성공 콜백은 나중에 실행될 수 있다.
      if (generation !== getSessionGeneration()) return;
      // 홈으로 이동하기 전에 서버가 확정한 목표를 반영한다.
      // 재조회만 시작하면 진입 라우트가 이전 목표를 보고 온보딩으로 되돌릴 수 있다.
      client.setQueryData<ExamsResponse>(queryKeys.exams, (previous) =>
        previous == null ? previous : { ...previous, goal },
      );
      void client.invalidateQueries({ queryKey: queryKeys.exams });
    },
    retry: false,
  });
}

/** 오늘 학습(daily)과 오늘 학습 완료 후의 추가 연습(practice) */
export type StudyKind = 'daily' | 'practice';

function sessionKey(kind: StudyKind) {
  return kind === 'daily' ? queryKeys.session : queryKeys.practice;
}

/** 캐시에 든 세션을 바꾼다. 추가 연습 캐시는 현황(PracticeStatus) 안의 current 다. */
function updateCachedSession(
  client: QueryClient,
  kind: StudyKind,
  sessionId: string,
  update: (session: SessionResponse) => SessionResponse,
): void {
  if (kind === 'daily') {
    client.setQueryData<SessionResponse>(queryKeys.session, (previous) =>
      previous == null || previous.session.id !== sessionId ? previous : update(previous),
    );
    return;
  }
  client.setQueryData<PracticeStatus>(queryKeys.practice, (previous) =>
    previous?.current == null || previous.current.session.id !== sessionId
      ? previous
      : { ...previous, current: update(previous.current) },
  );
}

/**
 * 오늘 세션 시작/재사용.
 *
 * 서버가 UNIQUE(user_id, study_date, practice_round) 로 멱등을 보장하므로 여러 번 호출해도 안전하다.
 * 그래도 화면에서 중복 호출이 나가지 않도록 쿼리로 감싼다.
 */
export function useTodaySession(enabled: boolean): UseQueryResult<SessionResponse, unknown> {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: () => request<SessionResponse>('/v1/study/today', { method: 'POST' }),
    retry: shouldRetry,
    enabled,
    // 재진입 시 서버 상태를 다시 확인한다.
    staleTime: 0,
  });
}

/**
 * 추가 연습 현황. 조회만 하고 회차를 만들지 않는다.
 * 새 회차는 사용자가 버튼을 눌렀을 때 useStartPractice 로만 연다.
 */
export function usePracticeStatus(enabled: boolean): UseQueryResult<PracticeStatus, unknown> {
  return useQuery({
    queryKey: queryKeys.practice,
    queryFn: () => request<PracticeStatus>('/v1/study/practice'),
    retry: shouldRetry,
    enabled,
    staleTime: 0,
  });
}

/**
 * 문제·결과 화면이 쓰는 세션. 추가 연습은 시작된 회차가 없으면 null 이다.
 * 같은 캐시 키를 쓰므로 답안·완료 갱신이 현황 화면에도 그대로 보인다.
 */
export function useStudySession(kind: StudyKind): UseQueryResult<SessionResponse | null, unknown> {
  return useQuery<SessionResponse | PracticeStatus, unknown, SessionResponse | null>({
    queryKey: sessionKey(kind),
    queryFn:
      kind === 'daily'
        ? () => request<SessionResponse>('/v1/study/today', { method: 'POST' })
        : () => request<PracticeStatus>('/v1/study/practice'),
    select: (data) => ('items' in data ? data : data.current),
    retry: shouldRetry,
    staleTime: 0,
  });
}

/** 다음 추가 연습 회차를 연다. 진행 중인 회차가 있으면 서버가 그 회차를 돌려준다. */
export function useStartPractice(): UseMutationResult<PracticeStatus, unknown, void> {
  const client = useQueryClient();

  return useMutation({
    mutationFn: () => request<PracticeStatus>('/v1/study/practice', { method: 'POST' }),
    onSuccess: (status) => {
      client.setQueryData<PracticeStatus>(queryKeys.practice, status);
    },
    onError: (error) => {
      // 409(오늘 학습 미완료·횟수 소진)는 현황을 다시 받아 버튼 상태를 맞춘다.
      if (error instanceof ApiError && error.status === 409) {
        void client.invalidateQueries({ queryKey: queryKeys.practice });
      }
    },
    retry: false,
  });
}

/**
 * 답안 제출. 세션은 제출할 때 함께 넘긴다.
 * 응답을 기다리는 동안 화면의 세션이 새 날 것으로 바뀌어도 원래 세션에만 반영된다.
 */
export function useSubmitAnswer(
  kind: StudyKind = 'daily',
): UseMutationResult<
  AnswerResponse,
  unknown,
  { sessionId: string; questionRevisionId: string; selectedIndex: number }
> {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({ sessionId, questionRevisionId, selectedIndex }) =>
      request<AnswerResponse>(`/v1/sessions/${sessionId}/answer`, {
        method: 'POST',
        body: { questionRevisionId, selectedIndex },
      }),
    onSuccess: (answer, submitted) => {
      // 서버의 저장 성공을 즉시 반영해 재조회 중에도 같은 문항으로 되돌아가지 않는다.
      updateCachedSession(client, kind, submitted.sessionId, (previous) => ({
        ...previous,
        items: previous.items.map((item) =>
          item.questionRevisionId === submitted.questionRevisionId
            ? {
                ...item,
                answered: true,
                selectedIndex: submitted.selectedIndex,
                correctIndex: answer.correctIndex,
                isCorrect: answer.isCorrect,
                explanation: answer.explanation,
              }
            : item,
        ),
      }));
      void client.invalidateQueries({ queryKey: sessionKey(kind) });
      // 틀린 문항은 답한 즉시 오답노트에 들어간다.
      void client.invalidateQueries({ queryKey: queryKeys.allWrongNotes });
    },
    onError: (error) => {
      if (error instanceof ApiError && (error.status === 409 || error.status === 422)) {
        // 화면이 재조회를 기다리는 동안 오류를 유지해 오래된 답안을 다시 보내지 않는다.
        // 여기서는 stale 표시만 하고, 잠금 해제와 재조회는 화면에서 함께 처리한다.
        void client.invalidateQueries({ queryKey: sessionKey(kind), refetchType: 'none' });
      }
    },
    // 답안은 자동 재시도하지 않는다. 중복 제출로 보이지 않게 사용자가 결정한다.
    retry: false,
  });
}

export function useCompleteSession(
  sessionId: string | undefined,
  kind: StudyKind = 'daily',
): UseMutationResult<CompleteResponse, unknown, void> {
  const client = useQueryClient();

  return useMutation({
    mutationFn: () => {
      if (sessionId == null) throw new Error('세션이 없습니다.');
      return request<CompleteResponse>(`/v1/sessions/${sessionId}/complete`, { method: 'POST' });
    },
    onSuccess: (data) => {
      // 비활성 쿼리는 무효화만 되고 다시 받지 않는다. 재방문이 완료 전 캐시로 다시 POST 하지 않게
      // 서버가 확정한 완료 상태를 먼저 기록한다.
      updateCachedSession(client, kind, data.session.id, (previous) => ({
        ...previous,
        session: { ...previous.session, ...data.session },
      }));
      void client.invalidateQueries({ queryKey: sessionKey(kind) });
      // 추가 연습이면 위의 sessionKey가 이미 같은 현황 쿼리다.
      if (kind === 'daily') void client.invalidateQueries({ queryKey: queryKeys.practice });
      void client.invalidateQueries({ queryKey: queryKeys.progress });
      void client.invalidateQueries({ queryKey: queryKeys.allWrongNotes });
    },
    retry: false,
  });
}

/** 한 번에 받는 오답 수. 서버 상한(50)과 같다. */
export const WRONG_NOTES_PAGE_SIZE = 50;

/**
 * 오답노트 목록. 서버가 페이지당 최대 50개를 주므로 "더 보기"로 다음 페이지를 이어 받는다.
 * 복습 표시 등으로 무효화되면 받은 페이지를 처음부터 다시 받아 목록이 어긋나지 않는다.
 */
export function useWrongNotes(
  status: 'all' | 'unreviewed' | 'reviewed',
  era: string | null,
  enabled: boolean,
): UseInfiniteQueryResult<InfiniteData<WrongNotesResponse, number>, unknown> {
  return useInfiniteQuery({
    queryKey: queryKeys.wrongNotes(status, era),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({
        status,
        page: String(pageParam),
        limit: String(WRONG_NOTES_PAGE_SIZE),
      });
      if (era != null) params.set('era', era);
      return request<WrongNotesResponse>(`/v1/wrong-notes?${params.toString()}`);
    },
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.limit < last.total ? last.page + 1 : undefined),
    retry: shouldRetry,
    enabled,
  });
}

type ReviewResult = Pick<WrongNoteItem, 'reviewed' | 'lastReviewedAt'>;

/** 해설과 페이지 경계를 유지하며 같은 풀이에 해당하는 카드만 갱신한다. */
function applyReview(
  data: InfiniteData<WrongNotesResponse, number> | undefined,
  canonicalQuestionId: string,
  lastSeenAt: string,
  saved: ReviewResult,
) {
  if (!data) return;
  let changed = false;
  const pages = data.pages.map((page) => {
    const index = page.items.findIndex(
      (item) => item.canonicalQuestionId === canonicalQuestionId && item.lastSeenAt === lastSeenAt,
    );
    if (index === -1) return page;
    changed = true;
    const items = [...page.items];
    items[index] = { ...items[index]!, reviewed: true, lastReviewedAt: saved.lastReviewedAt };
    return { ...page, items };
  });
  return changed ? { ...data, pages } : undefined;
}

export function useMarkReviewed(
  { canonicalQuestionId, lastSeenAt }: WrongNoteItem,
  onReviewed: () => void,
) {
  const client = useQueryClient();
  const mutationKey = ['mark-reviewed', canonicalQuestionId, lastSeenAt] as const;

  const mutation = useMutation({
    mutationKey,
    mutationFn: async () => {
      const saved = await request<ReviewResult>(`/v1/wrong-notes/${canonicalQuestionId}/review`, {
        method: 'POST',
      });
      return saved.reviewed ? saved : null;
    },
    onSuccess: async (saved) => {
      const filters = { queryKey: queryKeys.allWrongNotes };
      if (saved != null) {
        // 카드를 닫거나 다른 필터로 이동해도 저장 성공에 한 번만 연결한다.
        onReviewed();
        // 저장 전 시작된 조회가 비활성 필터의 완료 표시까지 덮지 않게 한다.
        await client.cancelQueries(filters);
        client.setQueriesData<InfiniteData<WrongNotesResponse, number>>(filters, (data) =>
          applyReview(data, canonicalQuestionId, lastSeenAt, saved),
        );
      }
      void client.invalidateQueries(filters);
    },
    retry: false,
  });

  return {
    isPending: mutation.isPending,
    error: mutation.error,
    mark: () => {
      // 연타와 필터 전환 직후에는 버튼보다 저장 상태가 먼저 바뀐다.
      const existing = client.getMutationCache().find({
        mutationKey,
        predicate: ({ state }) =>
          state.status === 'pending' || (state.status === 'success' && state.data != null),
      });
      if (!existing) mutation.mutate();
    },
  };
}

export function useProgress(enabled: boolean): UseQueryResult<ProgressResponse, unknown> {
  return useQuery({
    queryKey: queryKeys.progress,
    queryFn: () => request<ProgressResponse>('/v1/progress'),
    retry: shouldRetry,
    enabled,
  });
}

export function useCorrections(
  enabled: boolean,
): UseQueryResult<{ corrections: CorrectionNotice[] }, unknown> {
  return useQuery({
    queryKey: queryKeys.corrections,
    queryFn: () => request<{ corrections: CorrectionNotice[] }>('/v1/corrections'),
    retry: shouldRetry,
    enabled,
  });
}

export function useFeatureFlags(
  enabled: boolean,
): UseQueryResult<{ flags: FeatureFlag[] }, unknown> {
  return useQuery({
    queryKey: queryKeys.flags,
    queryFn: () => request<{ flags: FeatureFlag[] }>('/v1/feature-flags'),
    retry: shouldRetry,
    enabled,
  });
}

export function useReportQuestion(): UseMutationResult<
  { id: string; merged: boolean },
  unknown,
  { questionRevisionId: string; reason: ReportReason; detail?: string }
> {
  return useMutation({
    mutationFn: ({ questionRevisionId, reason, detail }) =>
      request<{ id: string; merged: boolean }>(`/v1/questions/${questionRevisionId}/report`, {
        method: 'POST',
        body: detail == null || detail.length === 0 ? { reason } : { reason, detail },
      }),
    retry: false,
  });
}
