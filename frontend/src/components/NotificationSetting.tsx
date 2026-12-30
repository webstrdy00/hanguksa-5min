import { useCallback, useEffect, useState } from 'react';
import { trackComplete } from '../analytics/events.ts';
import {
  canRequestAgreement,
  fetchConsent,
  NOTIFICATION_OFF_GUIDE,
  requestNotificationAgreement,
  saveConsent,
  type ConsentResult,
  type ConsentState,
} from '../notifications/consent.ts';
import { colors } from '../theme.ts';
import { ActionButton, ErrorState, StatusTag } from './common.tsx';

/**
 * 학습 알림 설정 (07 §7, AGENTS §9 #23).
 *
 * - 사용자가 "알림 받기"를 누르는 명확한 행동이 있을 때만 동의 화면을 띄운다.
 * - 알림은 토스가 매일 정해진 시각에 한 번 보낸다. 오늘 학습을 마쳤는지와 상관없이 같다.
 * - 끄기는 토스 쪽(미니앱 더보기 설정, 토스 앱 설정)에서만 된다. 앱에 "끄기" 버튼을 두면
 *   꺼진 것처럼 보이지만 계속 발송되므로 두지 않고 경로를 안내한다.
 * - 서버의 동의 기록은 화면 표시·지표용이다. 토스에서 끈 사실은 알 수 없어서
 *   "받는 중"이라고 단정하지 않고 "동의했어요"라고만 쓴다.
 * - 거절도 서버에 기록한다. 불안 자극 문구를 쓰지 않는다.
 */
export function NotificationSetting(): JSX.Element {
  const [consent, setConsent] = useState<ConsentState | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [unsaved, setUnsaved] = useState<ConsentResult | null>(null);
  const [error, setError] = useState<unknown>(null);

  const available = canRequestAgreement();

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setConsent(await fetchConsent());
    } catch (caught) {
      setError(caught);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const enable = async (): Promise<void> => {
    setPending(true);
    setError(null);

    try {
      // 토스 동의와 서버 기록은 별개다. 저장만 실패하면 같은 결과로 PUT만 재시도한다.
      const result = unsaved ?? (await requestNotificationAgreement());
      setUnsaved(result);
      const saved = await saveConsent(result);
      setUnsaved(null);
      setConsent(saved);

      if (result !== 'agreementRejected') {
        // 08 §6 보조 전환 지표
        trackComplete('notification_agreed');
      }
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  if (loading) {
    return (
      <p style={{ margin: 0, color: colors.textSecondary, fontSize: 15 }} role="status">
        알림 설정을 불러오고 있어요
      </p>
    );
  }

  // 동의 여부를 모르면 '꺼짐'이라고 하지 않는다.
  if (consent == null) {
    return <ErrorState error={error} onRetry={() => void load()} />;
  }

  const agreed = consent.functionalAgreed;
  const noteStyle = {
    margin: 0,
    padding: 14,
    borderRadius: 12,
    background: colors.surfaceSubtle,
    color: colors.textSecondary,
    fontSize: 15,
    lineHeight: 1.6,
  } as const;

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 10,
        }}
      >
        {agreed ? (
          <StatusTag tone="correct">동의했어요</StatusTag>
        ) : (
          <StatusTag tone="neutral">토스에서 확인</StatusTag>
        )}
        <span style={{ fontSize: 15, lineHeight: 1.5, color: colors.textSecondary }}>
          매일 한 번, 오늘의 5문제가 준비됐다고 알려드려요.
        </span>
      </div>

      {unsaved != null && (
        <p role="status" style={noteStyle}>
          {pending
            ? '동의 결과를 저장하고 있어요.'
            : '동의 결과를 저장하지 못했어요. 다시 시도하면 저장만 진행해요.'}
        </p>
      )}
      {error != null && (
        <ErrorState error={error} onRetry={() => void (unsaved == null ? load() : enable())} />
      )}

      <p style={noteStyle}>알림은 {NOTIFICATION_OFF_GUIDE}</p>
      {!agreed &&
        unsaved == null &&
        (!available ? (
          // 알림을 연 번들에서만 이 화면이 보이므로, 여기는 동의 화면을 지원하지 않는 토스 앱 버전이다.
          <p style={noteStyle}>
            지금 토스 앱 버전에서는 알림을 켤 수 없어요. 토스 앱을 최신 버전으로 업데이트하면 켤 수
            있어요.
          </p>
        ) : (
          <ActionButton
            onClick={() => void enable()}
            pending={pending}
            pendingLabel="동의 화면을 여는 중이에요"
          >
            알림 받기
          </ActionButton>
        ))}
    </div>
  );
}
