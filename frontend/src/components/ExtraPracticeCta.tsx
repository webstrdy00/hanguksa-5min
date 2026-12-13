import { useNavigate } from 'react-router-dom';
import { trackClick } from '../analytics/events.ts';
import { usePracticeStatus, useStartPractice } from '../api/hooks.ts';
import type { PracticeStatus } from '../api/types.ts';
import { ActionButton, ErrorState } from './common.tsx';

type PracticeAction =
  | { type: 'resume'; round: number }
  | { type: 'start'; round: number; remaining: number }
  | { type: 'none' };

/**
 * 추가 연습 버튼 상태 (AGENTS.md §9 #19).
 *
 * 오늘 학습을 마쳤고 kill switch 가 켜져 있을 때만 보인다.
 * 진행 중인 회차가 있으면 새로 열지 않고 이어서 풀게 한다.
 */
export function practiceAction(status: PracticeStatus | undefined): PracticeAction {
  if (status == null || !status.enabled || !status.dailyCompleted) return { type: 'none' };

  const current = status.current;
  if (current != null && current.session.completedAt == null) {
    return { type: 'resume', round: current.session.practiceRound };
  }
  if (status.startedRounds >= status.maxRounds) return { type: 'none' };

  return {
    type: 'start',
    round: status.startedRounds + 1,
    remaining: status.maxRounds - status.startedRounds,
  };
}

/**
 * "5문제 더 풀기" 버튼.
 *
 * 회차는 이 버튼을 눌렀을 때만 서버가 만든다. 화면 진입·재조회로는 만들지 않는다.
 * 실패하면 토스트 대신 화면에 남는 오류와 재시도 경로를 준다 (공통 05 §3).
 */
export function ExtraPracticeCta({
  variant = 'primary',
}: {
  variant?: 'primary' | 'secondary';
}): JSX.Element | null {
  const navigate = useNavigate();
  const status = usePracticeStatus(true);
  const start = useStartPractice();
  const action = practiceAction(status.data);

  if (action.type === 'none') {
    return start.isError ? <ErrorState error={start.error} /> : null;
  }

  const open = (): void => {
    if (action.type === 'resume') {
      trackClick('resume_extra_practice', { round: action.round });
      void navigate('/practice');
      return;
    }
    trackClick('start_extra_practice', { round: action.round });
    // mutateAsync 의 이어지는 처리는 언마운트 후에도 남는다. 성공한 회차로만 이동한다.
    void start.mutateAsync().then(
      () => void navigate('/practice'),
      () => {
        // 오류는 mutation 상태가 화면에 남긴다.
      },
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <ActionButton
        variant={variant}
        onClick={open}
        pending={start.isPending}
        pendingLabel="추가 연습을 준비하고 있어요"
      >
        {action.type === 'resume'
          ? '추가 연습 이어서 풀기'
          : `5문제 더 풀기 (남은 ${action.remaining}회)`}
      </ActionButton>
      {start.isError && (
        <ErrorState
          error={start.error}
          onRetry={() => {
            start.reset();
          }}
        />
      )}
    </div>
  );
}
