import type { PracticeStatus } from '../api/types.ts';

export type PracticeAction =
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
