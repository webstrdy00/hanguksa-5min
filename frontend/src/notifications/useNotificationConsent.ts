import { useCallback, useEffect, useState } from 'react';
import { trackComplete } from '../analytics/events.ts';
import { ApiError } from '../api/client.ts';
import {
  fetchConsent,
  requestNotificationAgreement,
  saveConsent,
  type ConsentResult,
  type ConsentState,
} from './consent.ts';

export interface NotificationConsent {
  /** 서버의 동의 기록. 아직 모르면 null 이다. */
  consent: ConsentState | null;
  loading: boolean;
  /** 동의 화면을 띄웠거나 결과를 저장하는 중 */
  pending: boolean;
  /** 토스에서는 답했지만 서버에 저장하지 못한 결과 */
  unsaved: ConsentResult | null;
  error: unknown;
  load: () => Promise<void>;
  enable: () => Promise<void>;
  retry: () => Promise<void>;
}

/** 알림 동의 조회·요청·저장. 설정과 오늘 결과 화면이 같은 흐름을 쓴다 (AGENTS §9 #23). */
export function useNotificationConsent(): NotificationConsent {
  const [consent, setConsent] = useState<ConsentState | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [unsaved, setUnsaved] = useState<ConsentResult | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setConsent(null);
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
      // 권한 거절은 같은 동의 기록을 다시 보내도 복구되지 않는다.
      if (caught instanceof ApiError && !caught.retryable) setUnsaved(null);
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  // 새로고침은 상태 조회만 한다. 일시 장애에서는 저장에 실패한 결과를 재사용한다.
  const retry = consent == null || (error instanceof ApiError && !error.retryable) ? load : enable;
  return { consent, loading, pending, unsaved, error, load, enable, retry };
}
