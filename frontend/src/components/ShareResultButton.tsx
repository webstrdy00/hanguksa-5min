import { useState } from 'react';
import { trackClick } from '../analytics/events.ts';
import { shareDailyResult } from '../share/result-share.ts';
import { colors } from '../theme.ts';
import { ActionButton } from './common.tsx';

/**
 * 오늘 결과 공유 버튼 (AGENTS §9 #22).
 *
 * 공유 창을 열 수 없는 환경(로컬 브라우저, 오래된 토스 앱)에서는 결과 화면을 막지 않고
 * 버튼 아래에 짧게 안내한다.
 */
export function ShareResultButton({ streakDays }: { streakDays: number | undefined }): JSX.Element {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const onShare = async (): Promise<void> => {
    if (pending) return;
    // 지표에는 공유했다는 사실만 남긴다. 점수·연속일 같은 값은 싣지 않는다.
    trackClick('share_result');
    setPending(true);
    setFailed(false);
    try {
      await shareDailyResult(streakDays);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <div>
      <ActionButton
        variant="secondary"
        onClick={() => void onShare()}
        pending={pending}
        pendingLabel="공유 창을 여는 중이에요"
      >
        친구에게 공유하기
      </ActionButton>
      {failed && (
        <p
          role="status"
          style={{ margin: '8px 0 0', fontSize: 14, lineHeight: 1.5, color: colors.textSecondary }}
        >
          지금은 공유 창을 열 수 없어요. 토스 앱에서 다시 시도해 주세요.
        </p>
      )}
    </div>
  );
}
