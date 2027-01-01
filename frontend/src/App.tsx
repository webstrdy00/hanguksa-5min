import { useQueryClient } from '@tanstack/react-query';
import { Suspense, lazy, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ApiError, checkOnNextRenewal, ResponseFormatError, setAccessToken } from './api/client.ts';
import { useExams } from './api/hooks.ts';
import { useAuth } from './auth/context.ts';
import {
  ActionButton,
  ErrorState,
  LoadingState,
  Screen,
  Section,
  UnofficialNotice,
} from './components/common.tsx';
import type { DeletionPhase } from './components/DeleteAccountDialog.tsx';
import { HomeScreen } from './screens/HomeScreen.tsx';

/**
 * 화면 라우팅 (02 UX §1 정보 구조).
 *
 * 첫 진입 → 목표 설정 → 오늘 5문제 → 결과
 * 재방문 → 홈 → 오늘 5문제
 *
 * 로그인/회원가입 화면은 만들지 않는다. 식별은 bootstrap 이 이미 끝냈다.
 *
 * 성능 (공통 07 §2, 내부 목표 시작 2초):
 * 첫 화면(홈)만 초기 번들에 넣고 나머지는 lazy 로 분리한다.
 * TDS 가 번들의 대부분이라 라우트 분할만으로도 첫 로딩에서 빠지는 코드가 생긴다.
 */
const OnboardingScreen = lazy(() =>
  import('./screens/OnboardingScreen.tsx').then((m) => ({ default: m.OnboardingScreen })),
);
const StudyScreen = lazy(() =>
  import('./screens/StudyScreen.tsx').then((m) => ({ default: m.StudyScreen })),
);
const ResultScreen = lazy(() =>
  import('./screens/ResultScreen.tsx').then((m) => ({ default: m.ResultScreen })),
);
const WrongNotesScreen = lazy(() =>
  import('./screens/WrongNotesScreen.tsx').then((m) => ({ default: m.WrongNotesScreen })),
);
const ProgressScreen = lazy(() =>
  import('./screens/ProgressScreen.tsx').then((m) => ({ default: m.ProgressScreen })),
);
const SettingsScreen = lazy(() =>
  import('./screens/SettingsScreen.tsx').then((m) => ({ default: m.SettingsScreen })),
);

/** 화면 청크를 받아오는 동안 빈 화면을 보여주지 않는다 (공통 02 §6). */
function ScreenFallback(): JSX.Element {
  return (
    <Screen>
      <LoadingState label="화면을 불러오고 있어요" />
    </Screen>
  );
}

export default function App(): JSX.Element {
  const auth = useAuth();
  const client = useQueryClient();
  const location = useLocation();
  // 확인 직후 기존 계정이 살아 있어도 서버가 늦게 삭제를 확정할 수 있다.
  // 화면 이동이나 재삭제 시도와 독립적으로 다음 인증 경계까지 보호한다.
  const [watchRenewal, setWatchRenewal] = useState(false);
  const [deletion, setDeletion] = useState<{
    key: string | null;
    phase: DeletionPhase | 'checking' | 'rechecking';
  } | null>(null);

  useEffect(() => {
    // 뒤로 간 뒤 앞으로 와도 이미 닫힌 설정 창을 복원하지 않는다.
    if (deletion?.key != null && deletion.key !== location.key) {
      setDeletion((current) => current && { ...current, key: null });
    }
  }, [deletion, location.key]);

  useEffect(() => {
    if (!watchRenewal) return;
    return checkOnNextRenewal(() => {
      setWatchRenewal(false);
      client.clear();
      setDeletion({ key: null, phase: 'rechecking' });
    });
  }, [client, watchRenewal]);

  const handleDeletion = (phase: DeletionPhase): void => {
    if (phase === 'accepted' || phase === 'uncertain') setWatchRenewal(false);
    setDeletion((current) => {
      // 재삭제의 401이 갱신을 일으켰다면 그 오류로 계정 재확인을 해제하지 않는다.
      if (phase === 'failed' && current?.phase === 'rechecking') return current;
      if (phase === 'pending') return { key: location.key, phase };
      // 설정 창이 열려 있으면 기존 창에서 오류와 재시도를 처리한다.
      if (phase === 'failed' && current?.key != null) return null;
      return { key: current?.key ?? null, phase };
    });
  };

  if (auth.status === 'authenticating' || auth.status === 'idle') {
    return (
      <Screen>
        <LoadingState label="준비하고 있어요" />
      </Screen>
    );
  }

  if (auth.status === 'failed') {
    return (
      <Screen>
        <Section>
          <h1 style={{ fontSize: 20, fontWeight: 700, marginTop: 40 }}>지금은 시작할 수 없어요</h1>
        </Section>
        <ErrorState error={auth.error} />
        <Section>
          <ActionButton onClick={auth.retry}>다시 시도</ActionButton>
        </Section>
        <UnofficialNotice />
      </Screen>
    );
  }

  if (deletion?.phase === 'uncertain') {
    return (
      <Screen>
        <Section>
          <p role="alert">
            삭제 요청이 접수됐는지 확인하지 못했어요. 계정 상태를 다시 확인해 주세요.
          </p>
          <ActionButton onClick={() => setDeletion({ key: null, phase: 'checking' })}>
            확인
          </ActionButton>
        </Section>
      </Screen>
    );
  }
  if (deletion?.phase === 'checking' || deletion?.phase === 'rechecking') {
    // 확인 중 뒤로 가도 결과 화면의 학습 시작 요청을 실행하지 않는다.
    if (location.pathname !== '/') return <Navigate to="/" replace />;
    return (
      <CheckAccount
        onResolved={(hasGoal) => {
          setWatchRenewal(hasGoal && deletion.phase === 'checking');
          setDeletion(hasGoal ? null : { key: null, phase: 'accepted' });
        }}
      />
    );
  }

  // 토스 뒤로가기는 설정 창을 먼저 닫을 수 있다. 탈퇴 응답 전에는 이전 화면을
  // 마운트하지 않고, 접수 후에는 이전 화면의 요청을 새 계정으로 실행하지 않는다.
  if (deletion && (location.key !== deletion.key || location.pathname !== '/settings')) {
    if (deletion.phase === 'pending') {
      return (
        <Screen>
          <LoadingState label="삭제 요청을 처리하고 있어요" />
        </Screen>
      );
    }
    if (deletion.phase === 'failed') {
      return (
        <Screen>
          <Section>
            <p role="alert">
              삭제 요청이 접수됐는지 확인하지 못했어요. 설정에서 다시 확인해 주세요.
            </p>
            <ActionButton onClick={() => setDeletion(null)}>확인</ActionButton>
          </Section>
        </Screen>
      );
    }
    if (location.pathname !== '/onboarding') return <Navigate to="/onboarding" replace />;
  }

  return (
    <Suspense fallback={<ScreenFallback />}>
      <Routes>
        <Route path="/" element={<EntryRoute />} />
        <Route
          path="/onboarding"
          element={<OnboardingScreen onGoalSaved={() => setDeletion(null)} />}
        />
        {/* 오늘 학습과 추가 연습은 같은 화면을 쓴다. key 로 나눠야 앞 화면의 점수·풀이 상태가 남지 않는다. */}
        <Route path="/study" element={<StudyScreen key="daily" />} />
        <Route path="/result" element={<ResultScreen key="daily" />} />
        <Route path="/practice" element={<StudyScreen key="practice" kind="practice" />} />
        <Route path="/practice/result" element={<ResultScreen key="practice" kind="practice" />} />
        <Route path="/wrong-notes" element={<WrongNotesScreen />} />
        <Route path="/progress" element={<ProgressScreen />} />
        <Route path="/settings" element={<SettingsScreen onDeletionChange={handleDeletion} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

/** 탈퇴 응답 유실 후에는 목표 조회만 허용한다. 실패한 조회로는 잠금을 풀지 않는다. */
function CheckAccount({ onResolved }: { onResolved: (hasGoal: boolean) => void }): JSX.Element {
  const exams = useExams(true, { retryOnMount: false });
  const deleted =
    exams.error instanceof ApiError &&
    exams.error.status === 403 &&
    exams.error.code === 'USER_DELETED';
  const goal = exams.data?.goal;
  const valid =
    exams.isSuccess &&
    Array.isArray(exams.data?.exams) &&
    goal != null &&
    (goal.targetGrade === null || [1, 2, 3].includes(goal.targetGrade)) &&
    (goal.exam === null || typeof goal.exam?.id === 'string');
  const hasGoal = goal?.targetGrade != null || goal?.exam != null;
  useEffect(() => {
    if (deleted) {
      setAccessToken(null);
      onResolved(false);
    } else if (valid) {
      onResolved(hasGoal);
    }
  }, [deleted, valid, hasGoal, onResolved]);

  return (
    <Screen>
      {!exams.isPending && !valid && !deleted && !exams.isFetching ? (
        <ErrorState
          error={exams.error ?? new ResponseFormatError()}
          onRetry={() => void exams.refetch()}
        />
      ) : (
        <LoadingState label="계정 상태를 확인하고 있어요" />
      )}
    </Screen>
  );
}

/**
 * 첫 화면 분기.
 * 목표를 한 번도 고르지 않았으면 온보딩으로 보낸다.
 * 목표가 만료된 경우는 홈에서 "다시 고르기"로 안내한다 (08 §4).
 */
function EntryRoute(): JSX.Element {
  const exams = useExams(true);

  // 한 번 실패한 뒤에는 홈이 다시 시도·로딩을 직접 보여 준다. 재조회로 상태가 다시 pending 이 되어도
  // 여기서 홈을 내렸다 올리면 마운트 때마다 재조회가 돌아 끝없이 반복된다.
  const failedBefore = exams.isError || exams.errorUpdateCount > 0;
  if (failedBefore && exams.data === undefined) return <HomeScreen />;

  if (exams.isPending) {
    return (
      <Screen>
        <LoadingState label="오늘 할 일을 불러오고 있어요" />
      </Screen>
    );
  }

  const goal = exams.data?.goal;
  const neverChosen = goal?.targetGrade == null && goal?.exam == null;

  if (neverChosen) return <Navigate to="/onboarding" replace />;

  return <HomeScreen />;
}
