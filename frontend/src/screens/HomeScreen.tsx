import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { trackClick, trackOperational, trackScreen } from '../analytics/events.ts';
import { useCorrections, useExams, usePracticeStatus, useProgress } from '../api/hooks.ts';
import { ERA_LABELS } from '../api/types.ts';
import { CivilServiceGuide } from '../components/CivilServiceGuide.tsx';
import { ExamsLoadError } from '../components/ExamsLoadError.tsx';
import { ExtraPracticeCta } from '../components/ExtraPracticeCta.tsx';
import { practiceAction } from '../components/practice-action.ts';
import {
  ActionButton,
  AsyncBoundary,
  BottomCta,
  MIN_TOUCH_SIZE,
  Screen,
  Section,
  StatusTag,
  UnofficialNotice,
} from '../components/common.tsx';
import { colors } from '../theme.ts';

/**
 * 홈 (02 UX §3).
 *
 * "오늘 5문제" CTA 를 가장 크게 두고 통계는 아래로 내린다.
 * D-day 는 서버 exam_schedules 값만 쓴다. 앱에 날짜를 하드코딩하지 않는다 (09 §3).
 * 목표 회차가 만료되면 다음 목표 선택으로 전환한다 (08 §4).
 * 회차를 나중에 고르기로 했으면 D-day 대신 목표 급수만 보여 주고 학습은 그대로 열어 둔다 (§9 #20).
 * 그래도 오답노트·학습현황·설정(데이터 삭제 포함)으로 가는 길은 막지 않는다.
 * 심화 3급 목표면 9급 공채 한국사 대체 안내와 공식 사이트 링크를 둔다.
 */
export function HomeScreen(): JSX.Element {
  const navigate = useNavigate();
  const exams = useExams(true);
  const progress = useProgress(true);
  const corrections = useCorrections(true);
  // 조회만 한다. 오늘 학습 진행·완료 여부와 추가 연습 버튼 상태를 여기서 얻는다.
  const practice = usePracticeStatus(true);
  const daily = practice.data?.daily;
  const carriedOver = daily?.carriedOver === true;
  // 유예창에 전날 추가 연습이 남아 있으면 practice.dailyCompleted 는 전날 기준이다.
  // 지금 풀 오늘 학습의 완료 여부는 daily 로만 판단한다.
  const dailyCompleted = daily?.completed === true;
  // 01:00 KST 유예창이 지나 어제 학습을 더 마칠 수 없게 됐다. 오늘 학습을 마칠 때까지만 알린다 (§9 #21).
  const yesterdayClosed = daily?.yesterdayClosed === true && !dailyCompleted;
  // 조회 실패·로딩 중에는 진행을 단정하지 않고 기본 시작 버튼을 둔다. /study 가 같은 세션을 이어 준다.
  const answeredCount = daily?.answeredCount ?? 0;
  const validCount = daily?.validCount ?? 0;
  const inProgress = daily?.started === true && !daily.completed && answeredCount > 0;
  const allAnswered = inProgress && answeredCount >= validCount;
  const remaining = validCount - answeredCount;
  const practiceType = practiceAction(practice.data).type;
  const practiceAvailable = practiceType !== 'none';

  useEffect(() => {
    trackScreen('home');
  }, []);

  // 08 §6: 목표 회차의 일정이 바뀌거나 취소된 것을 사용자가 본 사실을 운영 지표로 남긴다.
  const goalExamStatus = exams.data?.goal.exam?.status;
  useEffect(() => {
    if (goalExamStatus === 'changed' || goalExamStatus === 'cancelled') {
      trackOperational('schedule_changed', { status: goalExamStatus });
    }
  }, [goalExamStatus]);

  // 일정을 못 불러와도 지난 기록과 설정(데이터 삭제 포함)으로 가는 길은 남긴다.
  // 목표를 확인할 수 없으니 학습 시작 버튼은 두지 않는다.
  if (exams.isError && exams.data === undefined) {
    return (
      <Screen>
        <ExamsLoadError error={exams.error} onRetry={() => void exams.refetch()} />
        <HomeNav />
        <div style={{ flex: 1 }} />
        <UnofficialNotice compact />
      </Screen>
    );
  }

  return (
    <Screen hasBottomCta={exams.data != null}>
      <AsyncBoundary query={exams} loadingLabel="오늘 할 일을 불러오고 있어요">
        {(data) => {
          const goal = data.goal;
          const needsReselection = goal.needsReselection;
          const hasSelectable = data.exams.some((exam) => exam.selectable);
          const isExamDay = goal.exam != null && goal.exam.dday === 0;

          return (
            <>
              <Section>
                <div style={{ paddingTop: 28 }}>
                  {needsReselection ? (
                    <>
                      <StatusTag tone="warning">목표 회차를 다시 골라주세요</StatusTag>
                      <h1 style={{ fontSize: 22, fontWeight: 700, margin: '12px 0 4px' }}>
                        다음 시험을 선택해요
                      </h1>
                      <p
                        style={{
                          color: colors.textSecondary,
                          fontSize: 15,
                          lineHeight: 1.5,
                          margin: 0,
                        }}
                      >
                        {hasSelectable
                          ? '시험이 끝났거나 일정이 바뀌었어요.'
                          : '시험이 끝났거나 일정이 바뀌었어요. 다음 공식 일정은 아직 올라오지 않았어요.'}
                      </p>
                    </>
                  ) : goal.exam == null ? (
                    <>
                      <p style={{ color: colors.textSecondary, fontSize: 15, margin: '0 0 4px' }}>
                        목표 심화 {goal.targetGrade}급
                      </p>
                      <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, lineHeight: 1.35 }}>
                        시험 회차는 아직 안 정했어요
                      </h1>
                      <p
                        style={{
                          color: colors.textSecondary,
                          fontSize: 15,
                          lineHeight: 1.5,
                          margin: '4px 0 0',
                        }}
                      >
                        {hasSelectable
                          ? '지금 고를 수 있는 회차가 있어요.'
                          : '공식 일정이 올라오면 고를 수 있어요.'}
                      </p>
                      {hasSelectable && (
                        <Link
                          to="/onboarding"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            minHeight: MIN_TOUCH_SIZE,
                            color: colors.primaryAccessible,
                            fontSize: 15,
                            fontWeight: 600,
                          }}
                        >
                          목표 회차 고르기
                        </Link>
                      )}
                    </>
                  ) : isExamDay ? (
                    <>
                      <p style={{ color: colors.textSecondary, fontSize: 15, margin: '0 0 4px' }}>
                        제{goal.exam.round}회 심화 · {goal.exam.examDate}
                      </p>
                      <h1 style={{ fontSize: 28, fontWeight: 700, margin: 0, lineHeight: 1.25 }}>
                        오늘 시험이에요
                      </h1>
                      <p
                        style={{
                          color: colors.textSecondary,
                          fontSize: 15,
                          lineHeight: 1.5,
                          margin: '6px 0 0',
                        }}
                      >
                        오늘 시험 잘 보고 오세요.
                      </p>
                      {goal.targetGrade != null && (
                        <p style={{ color: colors.textSecondary, fontSize: 15, margin: '6px 0 0' }}>
                          목표 심화 {goal.targetGrade}급
                        </p>
                      )}
                      <Link
                        to="/onboarding"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          minHeight: MIN_TOUCH_SIZE,
                          color: colors.primaryAccessible,
                          fontSize: 15,
                          fontWeight: 600,
                        }}
                      >
                        다음 회차 고르기
                      </Link>
                    </>
                  ) : (
                    <>
                      <p style={{ color: colors.textSecondary, fontSize: 15, margin: '0 0 4px' }}>
                        제{goal.exam.round}회 심화 · {goal.exam.examDate}
                      </p>
                      <h1 style={{ fontSize: 32, fontWeight: 700, margin: 0, lineHeight: 1.2 }}>
                        D-{goal.exam.dday}
                      </h1>
                      {goal.targetGrade != null && (
                        <p style={{ color: colors.textSecondary, fontSize: 15, margin: '6px 0 0' }}>
                          목표 심화 {goal.targetGrade}급
                        </p>
                      )}
                    </>
                  )}
                </div>
              </Section>

              {!needsReselection && (
                <>
                  <Section>
                    <div
                      style={{
                        marginTop: 24,
                        padding: 20,
                        borderRadius: 16,
                        background: colors.surfaceAccent,
                      }}
                    >
                      <h2 style={{ fontSize: 18, fontWeight: 700, margin: '0 0 4px' }}>
                        {carriedOver ? '어제의 5문제' : '오늘의 5문제'}
                      </h2>
                      {yesterdayClosed && (
                        <p
                          style={{
                            color: colors.textSecondary,
                            fontSize: 15,
                            lineHeight: 1.5,
                            margin: '0 0 4px',
                          }}
                        >
                          어제 학습은 새벽 1시에 마감됐어요. 오늘 5문제로 다시 이어가요.
                        </p>
                      )}
                      {dailyCompleted ? (
                        <p style={{ margin: 0 }}>
                          <StatusTag tone="correct">오늘 학습 완료</StatusTag>
                        </p>
                      ) : inProgress ? (
                        <p
                          style={{
                            color: colors.textSecondary,
                            fontSize: 15,
                            lineHeight: 1.5,
                            margin: 0,
                          }}
                        >
                          {carriedOver && '새벽 1시 전에 마치면 어제 학습으로 기록돼요. '}
                          {validCount}문제 중 {answeredCount}문제를 풀었어요.
                        </p>
                      ) : (
                        <p
                          style={{
                            color: colors.textSecondary,
                            fontSize: 15,
                            lineHeight: 1.5,
                            margin: 0,
                          }}
                        >
                          틀린 시대는 자동으로 다시 나와요.
                        </p>
                      )}
                    </div>
                  </Section>

                  <AsyncBoundary query={progress} loadingLabel="학습 기록을 불러오고 있어요">
                    {(stats) => (
                      <Section>
                        <dl
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '1fr 1fr',
                            gap: 12,
                            margin: '20px 0 0',
                          }}
                        >
                          <div
                            style={{
                              padding: 16,
                              borderRadius: 12,
                              background: colors.surfaceSubtle,
                            }}
                          >
                            <dt style={{ color: colors.textSecondary, fontSize: 13 }}>연속 학습</dt>
                            <dd style={{ margin: '4px 0 0', fontSize: 20, fontWeight: 700 }}>
                              {stats.streak.days}일
                            </dd>
                          </div>
                          <div
                            style={{
                              padding: 16,
                              borderRadius: 12,
                              background: colors.surfaceSubtle,
                            }}
                          >
                            <dt style={{ color: colors.textSecondary, fontSize: 13 }}>취약 시대</dt>
                            <dd style={{ margin: '4px 0 0', fontSize: 15, fontWeight: 600 }}>
                              {stats.summary.weakEras.length === 0
                                ? '아직 없어요'
                                : stats.summary.weakEras
                                    .slice(0, 2)
                                    .map((era) => ERA_LABELS[era] ?? era)
                                    .join(', ')}
                            </dd>
                          </div>
                        </dl>
                      </Section>
                    )}
                  </AsyncBoundary>

                  {corrections.data != null && corrections.data.corrections.length > 0 && (
                    <Section>
                      <div
                        style={{
                          marginTop: 20,
                          padding: 14,
                          borderRadius: 12,
                          background: colors.surfaceWarning,
                        }}
                      >
                        <StatusTag tone="warning">정정 안내</StatusTag>
                        <p
                          style={{
                            margin: '8px 0 0',
                            fontSize: 15,
                            lineHeight: 1.5,
                            color: colors.warningText,
                          }}
                        >
                          {corrections.data.corrections[0]?.message}
                        </p>
                      </div>
                    </Section>
                  )}

                  {/* 9급 공채 한국사 대체 기준이 3급 이상이다. 3급 목표에만 보여 홈을 가볍게 둔다. */}
                  {goal.targetGrade === 3 && (
                    <Section>
                      <CivilServiceGuide />
                    </Section>
                  )}
                </>
              )}

              {/* 목표 회차를 다시 골라야 해도 지난 기록과 설정(데이터 삭제 포함)으로 갈 수 있다. */}
              <HomeNav />

              <div style={{ flex: 1 }} />
              <UnofficialNotice compact />
              <BottomCta>
                {needsReselection ? (
                  <ActionButton onClick={() => void navigate('/onboarding')}>
                    목표 다시 고르기
                  </ActionButton>
                ) : dailyCompleted ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <ExtraPracticeCta />
                    <ActionButton
                      variant={practiceAvailable ? 'secondary' : 'primary'}
                      onClick={() => void navigate('/result')}
                    >
                      오늘 결과 보기
                    </ActionButton>
                  </div>
                ) : allAnswered ? (
                  // 모두 답했지만 완료 요청이 끊긴 경우다. 결과 화면이 완료를 마무리한다.
                  <ActionButton onClick={() => void navigate('/result')}>
                    {carriedOver ? '어제 결과 확인하기' : '오늘 결과 확인하기'}
                  </ActionButton>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <ActionButton
                      onClick={() => {
                        trackClick('start_daily_study');
                        void navigate('/study');
                      }}
                    >
                      {inProgress
                        ? `${carriedOver ? '어제 남은' : '남은'} ${remaining}문제 이어서 풀기`
                        : carriedOver
                          ? '어제 5문제 마저 풀기'
                          : '오늘 5문제 풀기'}
                    </ActionButton>
                    {/* 전날 시작한 추가 연습은 01:00 까지 마칠 수 있다. 새 회차는 여기서 열지 않는다. */}
                    {practiceType === 'resume' && <ExtraPracticeCta variant="secondary" />}
                  </div>
                )}
              </BottomCta>
            </>
          );
        }}
      </AsyncBoundary>
    </Screen>
  );
}

function HomeNav(): JSX.Element {
  return (
    <Section>
      <nav style={{ display: 'flex', gap: 12, marginTop: 24 }}>
        <HomeLink to="/wrong-notes" label="오답노트" />
        <HomeLink to="/progress" label="학습현황" />
        <HomeLink to="/settings" label="설정" />
      </nav>
    </Section>
  );
}

function HomeLink({ to, label }: { to: string; label: string }): JSX.Element {
  return (
    <Link
      to={to}
      style={{
        flex: 1,
        minHeight: 48,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 12,
        border: `1px solid ${colors.border}`,
        color: colors.textSecondary,
        fontSize: 15,
        fontWeight: 600,
        textDecoration: 'none',
      }}
    >
      {label}
    </Link>
  );
}
