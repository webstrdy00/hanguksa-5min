import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  useCompleteSession,
  usePracticeStatus,
  useProgress,
  useStudySession,
  type StudyKind,
} from '../api/hooks.ts';
import type { SessionResponse } from '../api/types.ts';
import {
  reportDailyStudyCompletion,
  reportExtraPracticeCompletion,
} from '../analytics/completion.ts';
import { trackScreen } from '../analytics/events.ts';
import { ERA_LABELS } from '../api/types.ts';
import { ExtraPracticeCta } from '../components/ExtraPracticeCta.tsx';
import { practiceAction } from '../components/practice-action.ts';
import { ResultNotificationCta } from '../components/ResultNotificationCta.tsx';
import { ShareResultButton } from '../components/ShareResultButton.tsx';
import {
  ActionButton,
  AsyncBoundary,
  BottomCta,
  EmptyState,
  ErrorState,
  LoadingState,
  Screen,
  Section,
  StatusTag,
} from '../components/common.tsx';
import { colors } from '../theme.ts';
import { wrongNotesPath } from './wrong-notes-path.ts';

/**
 * 오늘 결과 (02 UX §3).
 *
 * "합격 가능성 83%" 같은 근거 없는 숫자를 쓰지 않는다 (02 UX, 07 §3).
 * 대신 "오늘 4/5, 어느 시대 복습 필요"처럼 행동 가능한 피드백만 준다.
 *
 * 유효 문항에 모두 답했을 때만 완료를 요청한다. 재요청해도 서버가 같은 결과를 주지만
 * 클라이언트도 중복 호출을 만들지 않는다 (02 UX §5).
 *
 * 추가 연습(kind="practice") 결과도 같은 화면을 쓴다. streak 와 대표 전환은 오늘 학습에만 있다.
 */
export function ResultScreen({ kind = 'daily' }: { kind?: StudyKind }): JSX.Element {
  const navigate = useNavigate();
  const client = useQueryClient();
  const isPractice = kind === 'practice';
  const session = useStudySession(kind);
  const fresh = session.data;
  // 자정이 지나면 서버의 "오늘"이 바뀌어 같은 조회가 새 날 세션(또는 빈 추가 연습)을
  // 돌려줄 수 있다 (09 §1). 이미 마친 세션의 결과를 보고 있었다면 그 결과를 계속 보여 준다.
  // 재조회가 완료 직후 바로 돌아와도 놓치지 않게 효과가 아니라 렌더 중에 고정한다.
  const [shown, setShown] = useState<SessionResponse | null>(null);
  const complete = useCompleteSession((shown ?? fresh)?.session.id, kind);
  const showingPinned =
    shown != null &&
    fresh !== undefined &&
    fresh?.session.id !== shown.session.id &&
    (shown.session.completedAt != null || complete.data?.session.id === shown.session.id);
  if (fresh !== undefined && !showingPinned && fresh !== shown) setShown(fresh);
  const view = showingPinned ? shown : fresh;
  const sessionId = view?.session.id;
  const requested = useRef<string | null>(null);
  const completedInSession =
    view != null && complete.data?.session.id === view.session.id ? complete.data : undefined;
  // 추가 연습 결과는 useStudySession이 같은 캐시를 이미 갱신한다.
  // 날짜가 바뀌어 이전 결과가 고정되면 완료 응답으로도 버튼을 갱신한다.
  const practice = usePracticeStatus(
    !isPractice && (view?.session.completedAt != null || completedInSession != null),
  );
  const action = practiceAction(practice.data);
  const practiceAvailable = action.type !== 'none';
  // 이미 완료한 결과를 다시 열면 complete 응답이 없어 streak 가 빠진다. progress 로 보완한다.
  const progress = useProgress(
    !isPractice && view?.session.completedAt != null && completedInSession == null,
  );

  useEffect(() => {
    trackScreen(isPractice ? 'extra_practice_result' : 'result');
  }, [isPractice]);

  const alreadyCompleted = view?.session.completedAt != null;
  const allAnswered = view?.items.every((item) => item.voided || item.answered) === true;

  useEffect(() => {
    const data = session.data;
    if (data == null || data.session.completedAt == null || data.session.score == null) return;
    if (isPractice) {
      reportExtraPracticeCompletion(client, {
        sessionId: data.session.id,
        round: data.session.practiceRound,
        score: data.session.score,
        validCount: data.session.validCount,
      });
      return;
    }
    // Requery/revisit also recovers a lost completion response or rejected SDK call.
    // Today-session has no streak value; do not invent one for a recovered event.
    reportDailyStudyCompletion(client, {
      sessionId: data.session.id,
      score: data.session.score,
      validCount: data.session.validCount,
    });
  }, [client, isPractice, session.data, session.dataUpdatedAt]);

  useEffect(() => {
    if (sessionId == null || requested.current === sessionId || alreadyCompleted || !allAnswered) {
      return;
    }
    requested.current = sessionId;
    // mutateAsync's continuation survives unmount; per-call onSuccess does not.
    void complete.mutateAsync().then(
      (data) => {
        // useCompleteSession has already persisted the server's completion in the cache.
        if (data.session.practiceRound > 0) {
          reportExtraPracticeCompletion(client, {
            sessionId: data.session.id,
            round: data.session.practiceRound,
            score: data.session.score,
            validCount: data.validCount,
          });
          return;
        }
        reportDailyStudyCompletion(client, {
          sessionId: data.session.id,
          score: data.session.score,
          validCount: data.validCount,
          streakDays: data.streak.days,
        });
      },
      () => {
        // Mutation state owns the visible error and retry; analytics stays non-blocking.
      },
    );
  }, [client, sessionId, alreadyCompleted, allAnswered, complete]);

  const showsBottomCta =
    view != null &&
    (completedInSession != null ||
      view.session.completedAt != null ||
      view.items.some((item) => !item.voided && !item.answered));

  return (
    <Screen hasBottomCta={showsBottomCta}>
      <AsyncBoundary
        query={{
          data: view,
          isPending: session.isPending,
          // 고정해 둔 결과는 새 날 세션 조회가 실패해도 그대로 보여 준다.
          isError: session.isError && !showingPinned,
          error: session.error,
          refetch: () => void session.refetch(),
        }}
        loadingLabel="결과를 정리하고 있어요"
      >
        {(data) => {
          if (data == null) {
            return (
              <EmptyState
                title="진행 중인 추가 연습이 없어요"
                action={<ActionButton onClick={() => void navigate('/')}>홈으로</ActionButton>}
              />
            );
          }

          const answered = data.items.filter((item) => !item.voided && item.answered);
          const wrongItems = answered.filter((item) => item.isCorrect === false);
          const voidedCount = data.items.filter((item) => item.voided).length;

          const completed =
            complete.data?.session.id === data.session.id ? complete.data : undefined;
          const isCompleted = completed != null || data.session.completedAt != null;
          const remaining = data.items.filter((item) => !item.voided && !item.answered).length;
          // 점수와 분모는 서버가 같은 시점에 센 한 쌍만 쓴다. 서로 다른 응답에서 섞지 않는다.
          const scored =
            completed != null
              ? { score: completed.session.score, validCount: completed.validCount }
              : { score: data.session.score, validCount: data.session.validCount };
          const { score, validCount } = scored;
          // 추가 연습은 streak 를 바꾸지 않는다. 완료 응답에 든 값도 표시하지 않는다.
          const progressStreak = progress.data?.streak?.days;
          const streakDays = isPractice
            ? undefined
            : (completed?.streak.days ??
              (progressStreak != null && progressStreak > 0 ? progressStreak : undefined));

          if (!isCompleted && remaining > 0) {
            return (
              <>
                <EmptyState
                  title="아직 풀지 않은 문제가 있어요"
                  description={`남은 ${remaining}문제를 풀면 ${isPractice ? '추가 연습' : '오늘의'} 결과를 볼 수 있어요.`}
                />
                <div style={{ flex: 1 }} />
                <BottomCta>
                  <ActionButton onClick={() => void navigate(isPractice ? '/practice' : '/study')}>
                    이어서 풀기
                  </ActionButton>
                </BottomCta>
              </>
            );
          }

          if (complete.isError && !isCompleted) {
            return (
              <ErrorState
                error={complete.error}
                onRetry={() => {
                  // First recover committed state; only an unfinished session needs another POST.
                  void session.refetch().then((result) => {
                    if (result.isError) return;
                    requested.current = null;
                    complete.reset();
                  });
                }}
              />
            );
          }

          if (!isCompleted || score == null) {
            return (
              <LoadingState
                label={
                  isPractice ? '추가 연습을 마무리하고 있어요' : '오늘 학습을 마무리하고 있어요'
                }
              />
            );
          }

          const wrongEras = [...new Set(wrongItems.map((item) => item.era))];

          return (
            <>
              <Section>
                <div className="score-summary">
                  {/* 스크린리더가 화면 제목으로 찾을 수 있게 제목 요소로 둔다. */}
                  <h1
                    style={{
                      color: colors.textSecondary,
                      fontSize: 15,
                      fontWeight: 600,
                      margin: '0 0 16px',
                    }}
                  >
                    {isPractice ? `추가 연습 ${data.session.practiceRound}회 결과` : '오늘의 결과'}
                  </h1>
                  {validCount > 0 ? (
                    <p className="score-mark">
                      <svg viewBox="0 0 120 120" aria-hidden="true">
                        <circle cx="60" cy="60" r="54" stroke={colors.surfaceMuted} />
                        <circle
                          cx="60"
                          cy="60"
                          r="54"
                          transform="rotate(-90 60 60)"
                          pathLength={validCount}
                          strokeDasharray={`${score} ${validCount}`}
                          stroke={colors.primaryAccessible}
                        />
                      </svg>
                      {score}
                      <span style={{ fontSize: 22, color: colors.textSecondary }}>
                        {' '}
                        / {validCount}
                      </span>
                    </p>
                  ) : (
                    // 모두 제외된 경우 0/0 같은 점수를 보여 주지 않는다.
                    <>
                      <p style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>채점 대상 없음</p>
                      <p style={{ margin: '12px 0 0', fontSize: 15 }}>
                        {isPractice ? '추가 연습을 마쳤어요.' : '오늘 학습을 마쳤어요.'}
                      </p>
                      <p
                        style={{
                          marginTop: 12,
                          color: colors.textSecondary,
                          fontSize: 15,
                          lineHeight: 1.5,
                        }}
                      >
                        모든 문항이 제외되어 채점 대상 문항이 없어요.
                      </p>
                    </>
                  )}
                  {streakDays != null && (
                    <p style={{ margin: '16px 0 0' }}>
                      <StatusTag tone="correct">연속 학습 {streakDays}일째</StatusTag>
                    </p>
                  )}
                </div>
              </Section>

              {voidedCount > 0 && (
                <Section>
                  <div
                    style={{
                      marginTop: 24,
                      padding: 14,
                      borderRadius: 12,
                      background: colors.surfaceWarning,
                      color: colors.warningText,
                      fontSize: 15,
                      lineHeight: 1.5,
                    }}
                  >
                    오류가 확인된 문항 {voidedCount}개를 채점에서 제외했어요. 학습 완료와 연속
                    학습일은 그대로예요.
                  </div>
                </Section>
              )}

              {validCount > 0 && (
                <Section>
                  <div
                    style={{
                      marginTop: 24,
                      padding: 18,
                      borderRadius: 14,
                      background: colors.surfaceSubtle,
                    }}
                  >
                    <h2 style={{ fontSize: 16, fontWeight: 700, margin: '0 0 10px' }}>
                      내일은 이렇게 준비해요
                    </h2>
                    {wrongEras.length === 0 ? (
                      <p
                        style={{
                          margin: 0,
                          fontSize: 15,
                          color: colors.textSecondary,
                          lineHeight: 1.6,
                        }}
                      >
                        {voidedCount > 0
                          ? '채점에 포함된 문항은 모두 맞혔어요.'
                          : '오늘은 모두 맞혔어요.'}{' '}
                        내일도 복습 일정과 학습 기록에 맞춰 5문제를 준비해요.
                      </p>
                    ) : (
                      <p
                        style={{
                          margin: 0,
                          fontSize: 15,
                          color: colors.textSecondary,
                          lineHeight: 1.6,
                        }}
                      >
                        {wrongEras.map((era) => ERA_LABELS[era] ?? era).join(', ')} 문항{' '}
                        {wrongItems.length}개를 틀렸어요. 오답은 복습 일정에 따라 일부씩 다시
                        나와요.
                      </p>
                    )}
                    {wrongEras.length > 0 && (
                      // 틀린 시대를 골라 그 시대 오답만 바로 볼 수 있다 (IMPROVEMENTS #6).
                      <ul
                        aria-label="시대별 오답 보기"
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 8,
                          listStyle: 'none',
                          padding: 0,
                          margin: '12px 0 0',
                        }}
                      >
                        {wrongEras.map((era) => (
                          <li key={era}>
                            <Link
                              to={wrongNotesPath(era)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                minHeight: 44,
                                padding: '0 14px',
                                borderRadius: 12,
                                border: `1px solid ${colors.border}`,
                                background: colors.white,
                                color: colors.primaryAccessible,
                                fontSize: 15,
                                fontWeight: 600,
                                textDecoration: 'none',
                              }}
                            >
                              {ERA_LABELS[era] ?? era} 오답 보기
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </Section>
              )}

              {/* 알림과 공유는 오늘 학습 결과에만 둔다. 추가 연습 결과에는 없다 (AGENTS §9 #22·#23). */}
              {!isPractice && (
                <Section>
                  <ResultNotificationCta />
                  <div style={{ marginTop: 20 }}>
                    <ShareResultButton streakDays={streakDays} />
                  </div>
                </Section>
              )}

              <div style={{ flex: 1 }} />
              <BottomCta>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {isCompleted && <ExtraPracticeCta action={action} />}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <ActionButton variant="secondary" onClick={() => void navigate('/wrong-notes')}>
                      오답노트
                    </ActionButton>
                    <ActionButton
                      variant={practiceAvailable ? 'secondary' : 'primary'}
                      onClick={() => void navigate('/')}
                    >
                      홈으로
                    </ActionButton>
                  </div>
                </div>
              </BottomCta>
            </>
          );
        }}
      </AsyncBoundary>
    </Screen>
  );
}
