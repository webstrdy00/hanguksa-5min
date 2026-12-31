import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { trackScreen } from '../analytics/events.ts';
import { useExams, useUpdateGoal } from '../api/hooks.ts';
import {
  ActionButton,
  AsyncBoundary,
  BottomCta,
  EmptyState,
  ErrorState,
  MIN_TOUCH_SIZE,
  Screen,
  Section,
  UnofficialNotice,
} from '../components/common.tsx';
import { ExamsLoadError } from '../components/ExamsLoadError.tsx';
import { NOTIFICATION_OFF_GUIDE } from '../notifications/consent.ts';
import { enteredFromDailyPush } from '../notifications/entry-source.ts';
import { colors, formatDday } from '../theme.ts';

/**
 * 온보딩 (02 UX §3).
 *
 * 선택은 3단계 이내로 끝낸다: 목표 급수 → 시험 회차 → 바로 시작.
 * 첫 목표는 "나중에 고를게요"를 미리 골라 두어 급수만 고르면 D-day 없이 시작한다 (§9 #20).
 * 사전 실력 테스트는 V1 에서 생략한다.
 * 로그인/회원가입 화면은 없다. 식별은 bootstrap 이 이미 끝냈다.
 */

const GRADES = [
  { value: 1, label: '1급', description: '가장 높은 등급을 목표로 해요' },
  { value: 2, label: '2급', description: '무난하게 준비하고 있어요' },
  { value: 3, label: '3급', description: '국가직·지방직 9급 한국사 대체 기준이에요' },
] as const;

/** 회차 선택의 "나중에 고를게요". 회차 id(UUID)와 겹치지 않는다. */
const LATER = 'later';

export function OnboardingScreen({ onGoalSaved }: { onGoalSaved?: () => void }): JSX.Element {
  const navigate = useNavigate();
  const exams = useExams(true);
  const updateGoal = useUpdateGoal();

  useEffect(() => {
    trackScreen('onboarding');
  }, []);

  const [grade, setGrade] = useState<number | null>(null);
  // 회차 id 또는 LATER
  const [examChoice, setExamChoice] = useState<string | null>(null);

  // 설정의 "목표 변경하기"도 이 화면을 쓴다. 지금 목표를 미리 골라 두어 바꿀 것만 고르게 한다.
  const goal = exams.data?.goal;
  const hasGoal = goal != null && (goal.targetGrade != null || goal.exam != null);
  const examDeferred = hasGoal && goal.exam == null && !goal.needsReselection;
  const selectable = exams.data?.exams.filter((exam) => exam.selectable) ?? [];
  const currentExamChoice =
    goal?.exam != null && goal.exam.selectable && !goal.needsReselection
      ? goal.exam.id
      : // 첫 목표이거나 고를 회차가 없으면 나중에 고르기를 미리 골라 둔다. 만료 뒤에는 직접 고르게 한다.
        examDeferred || (exams.data != null && (!hasGoal || selectable.length === 0))
        ? LATER
        : null;
  const chosenGrade = grade ?? goal?.targetGrade ?? null;
  const chosenExam = examChoice ?? currentExamChoice;

  const submit = (): void => {
    if (chosenGrade == null || chosenExam == null) return;

    updateGoal.mutate(
      { targetGrade: chosenGrade, targetExamId: chosenExam === LATER ? null : chosenExam },
      {
        onSuccess: () => {
          onGoalSaved?.();
          void navigate('/', { replace: true });
        },
      },
    );
  };

  return (
    <Screen hasBottomCta={exams.data != null}>
      <Section>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: '20px 0 8px', lineHeight: 1.35 }}>
          {!hasGoal ? (
            <>
              시험일까지
              <br />
              하루 5분씩 이어가요
            </>
          ) : goal.needsReselection ? (
            '목표 회차를 다시 골라주세요'
          ) : (
            '목표를 바꿀 수 있어요'
          )}
        </h1>
        <p
          style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 1.5, margin: '0 0 8px' }}
        >
          {hasGoal
            ? '지금까지의 학습 기록은 그대로 남아요.'
            : '목표를 고르면 매일 5문제를 준비해 드려요.'}
        </p>
        {/* 알림으로 들어왔는데 목표가 없으면 데이터를 삭제한 뒤다. 끄는 경로를 알려 준다 (§9 #23). */}
        {exams.data != null && !hasGoal && enteredFromDailyPush() && (
          <p
            style={{
              margin: '0 0 8px',
              padding: 14,
              borderRadius: 12,
              background: colors.surfaceSubtle,
              color: colors.textSecondary,
              fontSize: 15,
              lineHeight: 1.6,
            }}
          >
            학습 알림을 그만 받고 싶다면 {NOTIFICATION_OFF_GUIDE}
          </p>
        )}
      </Section>
      <UnofficialNotice compact />

      {exams.isError && exams.data === undefined ? (
        // 일정 없음(아래 빈 목록 안내)과 조회 실패를 구분한다.
        <ExamsLoadError heading="h2" error={exams.error} onRetry={() => void exams.refetch()} />
      ) : (
        <AsyncBoundary query={exams} loadingLabel="시험 일정을 불러오고 있어요">
          {() => (
            <>
              <Section>
                <h2 style={{ fontSize: 17, fontWeight: 700, margin: '20px 0 8px' }}>
                  목표 급수를 골라주세요
                </h2>
                <fieldset className="goal-options">
                  <legend className="sr-only">목표 급수</legend>
                  {GRADES.map((item) => (
                    <label
                      key={item.value}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 12,
                        minHeight: 60,
                        padding: '8px 12px',
                        boxSizing: 'border-box',
                        marginBottom: 8,
                        borderRadius: 12,
                        border: `1px solid ${chosenGrade === item.value ? colors.primary : colors.border}`,
                        background:
                          chosenGrade === item.value ? colors.surfaceAccent : colors.white,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="radio"
                        name="grade"
                        checked={chosenGrade === item.value}
                        onChange={() => setGrade(item.value)}
                        style={{ width: 20, height: 20, flexShrink: 0, margin: 0 }}
                      />
                      <span>
                        <strong style={{ display: 'block', fontSize: 16 }}>
                          심화 {item.label}
                        </strong>
                        <span
                          style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 1.45 }}
                        >
                          {item.description}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              </Section>

              <Section>
                <h2 style={{ fontSize: 17, fontWeight: 700, margin: '20px 0 8px' }}>
                  목표 회차를 골라주세요
                </h2>

                {selectable.length === 0 && (
                  <EmptyState
                    title="다음 시험 일정이 올라오면 고를 수 있어요"
                    // 알림은 보류 중이다. 약속할 수 없는 알림 대신 먼저 시작할 수 있음을 알려 준다.
                    description="공식 일정이 올라오면 이 화면에서 고를 수 있어요."
                  />
                )}
                <fieldset className="goal-options">
                  <legend className="sr-only">목표 회차</legend>
                  {selectable.map((exam) => (
                    <ChoiceOption
                      key={exam.id}
                      checked={chosenExam === exam.id}
                      onSelect={() => setExamChoice(exam.id)}
                      title={`제${exam.round}회 심화`}
                      description={`${exam.examDate} · ${formatDday(exam.dday)}`}
                    />
                  ))}
                  <ChoiceOption
                    checked={chosenExam === LATER}
                    onSelect={() => setExamChoice(LATER)}
                    title="회차는 나중에 고를게요"
                    description="D-day 없이 먼저 시작하고, 홈이나 설정에서 고를 수 있어요"
                  />
                </fieldset>
              </Section>

              {updateGoal.isError && <ErrorState error={updateGoal.error} />}

              <div style={{ flex: 1 }} />
              <BottomCta>
                <ActionButton
                  onClick={submit}
                  disabled={chosenGrade == null || chosenExam == null}
                  pending={updateGoal.isPending}
                  pendingLabel="저장하고 있어요"
                >
                  {hasGoal ? '목표 저장하기' : '바로 시작하기'}
                </ActionButton>
              </BottomCta>
            </>
          )}
        </AsyncBoundary>
      )}
    </Screen>
  );
}

function ChoiceOption({
  checked,
  onSelect,
  title,
  description,
}: {
  checked: boolean;
  onSelect: () => void;
  title: string;
  description: string;
}): JSX.Element {
  return (
    <label
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        minHeight: MIN_TOUCH_SIZE + 16,
        padding: '8px 12px',
        boxSizing: 'border-box',
        marginBottom: 8,
        borderRadius: 12,
        border: `1px solid ${checked ? colors.primary : colors.border}`,
        background: checked ? colors.surfaceAccent : colors.white,
        cursor: 'pointer',
      }}
    >
      <input
        type="radio"
        name="exam"
        checked={checked}
        onChange={onSelect}
        style={{ width: 20, height: 20, flexShrink: 0, margin: 0 }}
      />
      <span>
        <strong style={{ display: 'block', fontSize: 16 }}>{title}</strong>
        <span style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 1.45 }}>
          {description}
        </span>
      </span>
    </label>
  );
}
