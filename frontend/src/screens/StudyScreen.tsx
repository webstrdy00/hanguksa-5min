import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client.ts';
import { useStudySession, useSubmitAnswer, type StudyKind } from '../api/hooks.ts';
import { ERA_LABELS, TOPIC_LABELS, type SessionItem } from '../api/types.ts';
import { trackClick, trackOperational, trackScreen } from '../analytics/events.ts';
import { scheduleFirstQuestionReady } from '../analytics/study-performance.ts';
import { ReportDialog } from '../components/ReportDialog.tsx';
import {
  ActionButton,
  AsyncBoundary,
  BottomCta,
  ChoiceNote,
  EmptyState,
  ErrorState,
  MIN_TOUCH_SIZE,
  Screen,
  Section,
  StatusTag,
} from '../components/common.tsx';
import { choiceNumber, colors } from '../theme.ts';

/**
 * 문제 + 해설 (02 UX §3).
 *
 * 한 화면에서 "풀이 → 해설" 두 단계를 전환한다. 한 번에 하나의 행동만 강조한다.
 *
 * 지키는 것:
 * - 정답은 서버가 판정한다. 클라이언트는 correctIndex 를 답하기 전까지 갖고 있지 않다.
 * - 답안 제출 중에는 선택지를 잠가 중복 제출을 막는다 (02 UX §5).
 * - 정답/오답을 색만으로 구분하지 않는다. 아이콘과 텍스트를 함께 쓴다 (공통 05 §3).
 * - void 된 문항은 풀지 않고 넘어간다. 사용자 잘못이 아니다 (09 §2).
 *
 * 추가 연습(kind="practice")도 같은 화면을 쓴다. 세션 출처와 결과 경로만 다르다.
 */
export function StudyScreen({ kind = 'daily' }: { kind?: StudyKind }): JSX.Element {
  const navigate = useNavigate();
  const session = useStudySession(kind);
  const isPractice = kind === 'practice';
  const resultPath = isPractice ? '/practice/result' : '/result';
  const preparingLabel = isPractice
    ? '추가 연습 문제를 준비하고 있어요'
    : '오늘의 문제를 준비하고 있어요';
  const [studyEntryAtMs] = useState(() => performance.now());
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [reportTarget, setReportTarget] = useState<string | null>(null);

  const sessionId = session.data?.session.id;
  const submitAnswer = useSubmitAnswer(kind);
  // 유예창이 지나 세션이 새 날 것으로 바뀌면 이전 세션의 채점 결과·오류를 새 문항에 붙이지 않는다.
  const ownSubmission = submitAnswer.variables?.sessionId === sessionId;
  const graded = ownSubmission ? submitAnswer.data : undefined;
  const submitError = ownSubmission ? submitAnswer.error : null;
  const promptRef = useRef<HTMLHeadingElement>(null);
  const explanationRef = useRef<HTMLDivElement>(null);
  const shownCursorRef = useRef(cursor);
  const justGraded = graded != null;

  useEffect(() => {
    trackScreen(isPractice ? 'extra_practice' : 'study');
  }, [isPractice]);

  const items = useMemo(() => session.data?.items ?? [], [session.data]);

  // 다시 들어오면 이미 답한 문항을 건너뛰고 첫 미답 문항부터 시작한다. 아직 못 본 void 문항은
  // 건너뛰지 않고 제외 안내를 보여 준다 (09 §2). 세션을 처음 볼 때만 정하므로,
  // 방금 채점한 문항은 같은 세션이 다시 조회돼도 해설을 읽기 전에 넘어가지 않는다.
  const [entry, setEntry] = useState<{ sessionId: string; allAnswered: boolean } | null>(null);
  const isNewEntry = sessionId != null && entry?.sessionId !== sessionId;
  // 캐시에 남은 마친 세션은 자정 전의 것일 수 있다. 서버가 지금 풀 세션을 알려 줄 때까지
  // 결과 화면으로 보내지 않는다 (09 §1). 조회가 실패하면 오류와 재시도를 보여 준다.
  const unconfirmedFinished =
    isNewEntry &&
    (session.data?.session.completedAt != null || items.every((item) => item.answered)) &&
    (session.isError || (session.isFetching && !session.isFetchedAfterMount));
  if (isNewEntry && !unconfirmedFinished) {
    const firstOpen = items.findIndex((item) => !item.answered);
    setEntry({ sessionId, allAnswered: items.length > 0 && firstOpen === -1 });
    setCursor(firstOpen === -1 ? 0 : firstOpen);
    setSelected(null);
    setReportTarget(null);
  }
  const entryAllAnswered = entry?.allAnswered === true;
  useEffect(() => {
    // 모두 답한 세션에 다시 들어오면 풀 문제가 없다. 결과 화면이 완료를 마무리한다.
    if (entryAllAnswered) void navigate(resultPath, { replace: true });
  }, [entryAllAnswered, navigate, resultPath]);

  const current: SessionItem | undefined = items[cursor];
  const showExplanation = graded != null || current?.answered === true;
  const needsSessionRefresh =
    submitError instanceof ApiError && (submitError.status === 409 || submitError.status === 422);
  // 마친 세션인지 확인하지 못했거나 답안 충돌 뒤의 재동기화가 실패했으면 캐시를 믿을 수 없다.
  // 그 밖의 자동 재조회 실패는 보던 문항·해설을 그대로 둔다.
  const cacheUntrusted = unconfirmedFinished || (needsSessionRefresh && session.isError);
  const questionReady =
    !cacheUntrusted &&
    current != null &&
    current.voided === false &&
    current.answered === false &&
    !showExplanation &&
    !submitAnswer.isPending &&
    submitError == null &&
    current.prompt.trim().length > 0 &&
    current.choices.length >= 2 &&
    current.choices.every((choice) => choice.trim().length > 0);

  // Cancel a pending impression during the commit, before a now-unusable view can paint.
  useLayoutEffect(() => {
    return questionReady ? scheduleFirstQuestionReady(studyEntryAtMs) : undefined;
  }, [questionReady, studyEntryAtMs]);

  /** 아직 답하지 않은 유효 문항이 있는지 */
  // 09 §2: 오류 문항이 사용자에게 노출된 사실을 운영 지표로 남긴다.
  useEffect(() => {
    if (current?.voided === true) {
      trackOperational('voided_question_seen', { slot_index: current.slotIndex });
    }
  }, [current]);

  // 채점 직후 해설이 선택지 아래로 밀려 화면 밖에 있으면 읽지 않고 넘기기 쉽다.
  // 해설을 화면 안으로 가져오고, 스크린리더가 채점 결과부터 읽도록 포커스를 옮긴다.
  useEffect(() => {
    const box = explanationRef.current;
    if (!justGraded || box == null) return;
    box.focus({ preventScroll: true });
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [justGraded]);

  // 다음 문제로 넘어가면 해설을 읽던 스크롤 위치가 아니라 새 문제의 처음에서 시작한다.
  useEffect(() => {
    if (shownCursorRef.current === cursor) return;
    shownCursorRef.current = cursor;
    (document.scrollingElement ?? document.documentElement).scrollTop = 0;
    promptRef.current?.focus({ preventScroll: true });
  }, [cursor]);

  const remaining = items.filter((item) => !item.voided && !item.answered).length;
  const showsBottomCta =
    !cacheUntrusted &&
    session.data != null &&
    !(session.data.session.completedAt != null && remaining === 0) &&
    current != null;

  const refreshSession = async (cancelRefetch = false): Promise<void> => {
    // 충돌 이전의 조회는 교체하고, 이후 새로고침·재시도는 재동기화 요청을 기다린다.
    const refreshed = await session.refetch({ cancelRefetch });
    if (!refreshed.isSuccess) return;
    // 권위 있는 상태를 받은 뒤에만 오류 잠금을 해제한다. 실패 시 재시도 경로를 유지한다.
    if (cancelRefetch || needsSessionRefresh) {
      submitAnswer.reset();
      setSelected(null);
    }
  };

  const goNext = (): void => {
    submitAnswer.reset();
    setSelected(null);

    const nextIndex = items.findIndex(
      (item, index) => index > cursor && !item.voided && !item.answered,
    );

    if (nextIndex === -1) {
      const anyLeft = items.findIndex((item) => !item.voided && !item.answered);
      if (anyLeft === -1) {
        void navigate(resultPath);
        return;
      }
      setCursor(anyLeft);
      return;
    }

    setCursor(nextIndex);
  };

  const submit = (): void => {
    if (
      sessionId == null ||
      current == null ||
      selected == null ||
      current.voided ||
      showExplanation ||
      submitAnswer.isPending ||
      needsSessionRefresh
    ) {
      return;
    }
    // 문항 원문이나 고른 답을 보내지 않는다. 진행 위치만 남긴다 (07 §7).
    trackClick('answer', { slot_index: current.slotIndex });
    submitAnswer.mutate(
      {
        sessionId,
        questionRevisionId: current.questionRevisionId,
        selectedIndex: selected,
      },
      {
        onError: (error) => {
          if (error instanceof ApiError && (error.status === 409 || error.status === 422)) {
            void refreshSession(true);
          }
        },
      },
    );
  };

  return (
    <Screen hasBottomCta={showsBottomCta}>
      <AsyncBoundary
        query={{
          ...session,
          // 믿을 수 없는 캐시는 보여 주지 않고 오류와 재시도를 준다.
          data: cacheUntrusted ? undefined : session.data,
          isPending: session.isPending || (unconfirmedFinished && !session.isError),
          refetch: () => void refreshSession(),
        }}
        loadingLabel={preparingLabel}
      >
        {(data) => {
          if (data == null) {
            // 추가 연습은 결과 화면·홈의 버튼으로만 시작한다. 이 화면이 회차를 만들지 않는다.
            return (
              <EmptyState
                title="진행 중인 추가 연습이 없어요"
                description="오늘의 5문제를 마치면 추가 연습을 시작할 수 있어요."
                action={<ActionButton onClick={() => void navigate('/')}>홈으로</ActionButton>}
              />
            );
          }

          if (data.session.completedAt != null && remaining === 0) {
            return (
              <EmptyState
                title={isPractice ? '추가 연습을 마쳤어요' : '오늘 학습을 마쳤어요'}
                description="복습은 오답노트에서 이어서 할 수 있어요."
                action={
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <ActionButton variant="secondary" onClick={() => void navigate('/wrong-notes')}>
                      오답노트
                    </ActionButton>
                    <ActionButton onClick={() => void navigate(resultPath)}>결과 보기</ActionButton>
                  </div>
                }
              />
            );
          }

          if (current == null) {
            return (
              <EmptyState
                title="홈에서 학습을 다시 시작할 수 있어요"
                action={<ActionButton onClick={() => void navigate('/')}>홈으로</ActionButton>}
              />
            );
          }

          const correctIndex = graded?.correctIndex ?? current.correctIndex;
          const explanation = graded?.explanation ?? current.explanation;
          const memoryKeyword = graded?.memoryKeyword ?? current.memoryKeyword;
          const choiceNote = graded?.choiceNote ?? current.choiceNote;
          const isCorrect = graded?.isCorrect ?? current.isCorrect;
          const chosen = current.answered ? (current.selectedIndex ?? selected) : selected;

          return (
            <>
              <Section>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    paddingTop: 20,
                  }}
                >
                  <span style={{ fontSize: 15, color: colors.textSecondary }}>
                    {isPractice && `추가 연습 ${data.session.practiceRound}회 · `}
                    {cursor + 1} / {items.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => setReportTarget(current.questionRevisionId)}
                    style={{
                      minHeight: MIN_TOUCH_SIZE,
                      padding: '0 12px',
                      borderRadius: 8,
                      border: `1px solid ${colors.border}`,
                      background: colors.surfaceMuted,
                      color: colors.textSecondary,
                      fontSize: 14,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    오류 제보
                  </button>
                </div>

                <div
                  role="progressbar"
                  aria-label="문제 진행"
                  aria-valuemin={0}
                  aria-valuemax={items.length}
                  aria-valuenow={cursor + 1}
                  aria-valuetext={`${items.length}문제 중 ${cursor + 1}번째`}
                  style={{ height: 4, background: colors.border, borderRadius: 2, marginTop: 8 }}
                >
                  <div
                    style={{
                      width: `${((cursor + 1) / items.length) * 100}%`,
                      height: '100%',
                      background: colors.primary,
                      borderRadius: 2,
                    }}
                  />
                </div>

                {current.voided ? (
                  <div style={{ marginTop: 24 }}>
                    <StatusTag tone="warning">확인 중인 문항</StatusTag>
                    <p
                      style={{
                        color: colors.textSecondary,
                        fontSize: 15,
                        lineHeight: 1.6,
                        marginTop: 12,
                      }}
                    >
                      이 문항에서 오류가 확인돼 오늘 채점에서 제외했어요. 학습 완료와 연속 학습일은
                      그대로 유지돼요.
                    </p>
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 20 }}>
                      <StatusTag tone="neutral">{ERA_LABELS[current.era] ?? current.era}</StatusTag>
                      <StatusTag tone="neutral">
                        {TOPIC_LABELS[current.topic] ?? current.topic}
                      </StatusTag>
                    </div>

                    <h1
                      ref={promptRef}
                      tabIndex={-1}
                      style={{
                        fontSize: 19,
                        fontWeight: 700,
                        lineHeight: 1.5,
                        margin: '12px 0 20px',
                        outline: 'none',
                      }}
                    >
                      {current.prompt}
                    </h1>

                    <fieldset
                      disabled={showExplanation || submitAnswer.isPending || needsSessionRefresh}
                      style={{ border: 'none', padding: 0, margin: 0 }}
                    >
                      <legend className="sr-only">선택지</legend>
                      {current.choices.map((choice, index) => {
                        const isChosen = chosen === index;
                        const isAnswer = showExplanation && correctIndex === index;
                        const isWrongPick = showExplanation && isChosen && correctIndex !== index;

                        return (
                          <label
                            key={`${current.questionRevisionId}-${index}`}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 10,
                              padding: '12px 16px',
                              boxSizing: 'border-box',
                              marginBottom: 8,
                              minHeight: MIN_TOUCH_SIZE,
                              borderRadius: 12,
                              border: `1px solid ${
                                isAnswer
                                  ? colors.primaryAccessible
                                  : isWrongPick
                                    ? colors.danger
                                    : isChosen
                                      ? colors.primary
                                      : colors.border
                              }`,
                              background: isAnswer
                                ? colors.surfaceAccent
                                : isWrongPick
                                  ? colors.surfaceDanger
                                  : colors.white,
                              cursor: showExplanation ? 'default' : 'pointer',
                            }}
                          >
                            <input
                              type="radio"
                              name={`choice-${current.questionRevisionId}`}
                              checked={isChosen}
                              onChange={() => setSelected(index)}
                              style={{ width: 20, height: 20, marginTop: 2, flexShrink: 0 }}
                            />
                            {/*
                              태그를 글 아래에 둔다. 같은 줄 오른쪽에 두면 채점 순간 글 폭이 줄어
                              이미 읽은 선택지가 다시 줄바꿈되고 아래 칸이 밀린다.
                            */}
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'flex-start',
                                gap: 6,
                              }}
                            >
                              <span style={{ fontSize: 15, lineHeight: 1.5 }}>
                                <span
                                  aria-hidden="true"
                                  style={{
                                    fontWeight: 600,
                                    color: colors.textSecondary,
                                    marginRight: 6,
                                  }}
                                >
                                  {choiceNumber(index)}
                                </span>
                                {choice}
                              </span>
                              {/* 색만으로 구분하지 않는다 */}
                              {isAnswer && <StatusTag tone="correct">정답</StatusTag>}
                              {isWrongPick && <StatusTag tone="wrong">내 선택</StatusTag>}
                            </span>
                          </label>
                        );
                      })}
                    </fieldset>
                  </>
                )}

                {showExplanation && !current.voided && (
                  <div
                    ref={explanationRef}
                    tabIndex={-1}
                    style={{
                      marginTop: 20,
                      padding: 16,
                      borderRadius: 12,
                      background: colors.surfaceSubtle,
                      outline: 'none',
                      // 하단 고정 버튼에 해설 끝이 가리지 않게 여유를 둔다.
                      scrollMarginBottom: 96,
                    }}
                  >
                    <StatusTag tone={isCorrect === true ? 'correct' : 'wrong'}>
                      {isCorrect === true ? '맞았어요' : '틀렸어요'}
                    </StatusTag>
                    <p
                      style={{
                        margin: '12px 0 0',
                        fontSize: 15,
                        lineHeight: 1.6,
                        color: colors.textStrong,
                        wordBreak: 'keep-all',
                      }}
                    >
                      {explanation}
                    </p>
                    {isCorrect === false && choiceNote != null && <ChoiceNote note={choiceNote} />}
                    {memoryKeyword != null && (
                      <p
                        style={{
                          margin: '12px 0 0',
                          fontSize: 15,
                          lineHeight: 1.5,
                          color: colors.textSecondary,
                        }}
                      >
                        기억 키워드 · {memoryKeyword}
                      </p>
                    )}
                  </div>
                )}

                {submitError != null && !current.answered && !current.voided && (
                  <ErrorState
                    error={submitError}
                    onRetry={() => {
                      if (needsSessionRefresh) {
                        void refreshSession();
                      } else {
                        submitAnswer.reset();
                      }
                    }}
                  />
                )}
              </Section>

              <div style={{ flex: 1 }} />

              <BottomCta>
                {current.voided ? (
                  <ActionButton onClick={goNext}>다음 문제</ActionButton>
                ) : showExplanation ? (
                  <ActionButton onClick={goNext}>
                    {remaining === 0 ? '결과 보기' : '다음 문제'}
                  </ActionButton>
                ) : (
                  <ActionButton
                    onClick={submit}
                    disabled={selected == null || needsSessionRefresh}
                    pending={submitAnswer.isPending || (needsSessionRefresh && session.isFetching)}
                    pendingLabel={needsSessionRefresh ? preparingLabel : '채점하고 있어요'}
                  >
                    답 제출하기
                  </ActionButton>
                )}
              </BottomCta>
            </>
          );
        }}
      </AsyncBoundary>

      {reportTarget != null && (
        <ReportDialog questionRevisionId={reportTarget} onClose={() => setReportTarget(null)} />
      )}
    </Screen>
  );
}
