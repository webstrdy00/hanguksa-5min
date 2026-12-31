import { useState } from 'react';
import { canRequestAgreement, NOTIFICATION_OFF_GUIDE } from '../notifications/consent.ts';
import { useNotificationConsent } from '../notifications/useNotificationConsent.ts';
import { colors } from '../theme.ts';
import { ActionButton, ErrorState, StatusTag } from './common.tsx';

/**
 * 오늘 결과의 "알림 받기" (AGENTS §9 #23).
 *
 * - 5문제를 먼저 써 본 뒤, 사용자가 단추를 누를 때만 토스 동의 화면을 띄운다.
 * - 이미 동의한 사람, 동의 여부를 모르는 사람, 알림을 켤 수 없는 환경에는 보여 주지 않는다.
 *   자세한 상태와 조회 재시도는 설정 화면에 있다.
 * - 어떤 알림인지만 알린다. 다시 오라고 권하거나 불안을 자극하는 문구를 쓰지 않는다.
 */
export function ResultNotificationCta(): JSX.Element | null {
  return canRequestAgreement() ? <NotificationOptIn /> : null;
}

function NotificationOptIn(): JSX.Element | null {
  const { consent, pending, unsaved, error, enable, retry } = useNotificationConsent();
  // 이 화면에서 방금 동의한 사람에게는 끄는 방법을 알려 준다.
  const [asked, setAsked] = useState(false);

  if (consent == null || (consent.functionalAgreed && !asked)) return null;

  const onEnable = (): void => {
    setAsked(true);
    void enable();
  };
  const textStyle = {
    margin: 0,
    fontSize: 15,
    color: colors.textSecondary,
    lineHeight: 1.6,
  } as const;

  return (
    <div style={{ marginTop: 12, padding: 18, borderRadius: 14, background: colors.surfaceSubtle }}>
      {consent.functionalAgreed ? (
        <div role="status">
          <StatusTag tone="correct">동의했어요</StatusTag>
          <p style={{ ...textStyle, marginTop: 8 }}>알림은 {NOTIFICATION_OFF_GUIDE}</p>
        </div>
      ) : (
        <>
          <p style={{ ...textStyle, marginBottom: 12 }}>
            매일 한 번, 오늘의 5문제가 준비됐다고 알려드려요.
          </p>
          {unsaved != null && (
            <p role="status" style={textStyle}>
              {pending
                ? '동의 결과를 저장하고 있어요.'
                : '동의 결과를 저장하지 못했어요. 다시 시도하면 저장만 진행해요.'}
            </p>
          )}
          {error != null ? (
            <ErrorState error={error} onRetry={() => void retry()} />
          ) : (
            unsaved == null && (
              <ActionButton
                variant="secondary"
                onClick={onEnable}
                pending={pending}
                pendingLabel="동의 화면을 여는 중이에요"
              >
                알림 받기
              </ActionButton>
            )
          )}
        </>
      )}
    </div>
  );
}
