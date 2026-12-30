import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { notification, analytics } = vi.hoisted(() => {
  const requestAgreement = Object.assign(vi.fn(), { isSupported: vi.fn() });
  return {
    notification: { requestAgreement },
    analytics: { log: vi.fn() },
  };
});
vi.mock('@apps-in-toss/web-framework', () => ({
  Notification: notification,
  Analytics: analytics,
}));

const OFF_CONSENT = {
  functionalAgreed: false,
  functionalAgreedAt: null,
  marketingAgreed: false,
  marketingAgreedAt: null,
  pushTargetStatus: 'revoked',
};
const ON_CONSENT = {
  ...OFF_CONSENT,
  functionalAgreed: true,
  pushTargetStatus: 'active',
  functionalAgreedAt: '2026-12-19T12:00:00Z',
};

async function renderSetting(templateCode: string): Promise<void> {
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', templateCode);
  // 템플릿 코드는 모듈을 불러올 때 읽는다.
  vi.resetModules();
  const { NotificationSetting } = await import('./NotificationSetting.tsx');
  render(<NotificationSetting />);
}

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  notification.requestAgreement.mockReset();
  notification.requestAgreement.isSupported.mockReset().mockReturnValue(true);
  analytics.log.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('동의 화면을 지원하지 않는 토스 앱이면 버튼 대신 업데이트를 안내한다', async () => {
  notification.requestAgreement.isSupported.mockReturnValue(false);
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ consent: OFF_CONSENT })));
  await renderSetting('hanguksa5min-MOCK-daily');
  expect(await screen.findByText(/지금 토스 앱 버전에서는 알림을 켤 수 없어요/)).toBeTruthy();
  expect(screen.queryByText(/토스 앱에서 열면/)).toBeNull();
  expect(screen.queryByRole('button', { name: '알림 받기' })).toBeNull();
});

it('동의한 사람은 지원하지 않는 환경에서도 끄는 경로만 보고 켤 수 없다는 안내는 없다', async () => {
  notification.requestAgreement.isSupported.mockReturnValue(false);
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ consent: ON_CONSENT })));
  await renderSetting('hanguksa5min-MOCK-daily');
  expect(await screen.findByText('동의했어요')).toBeTruthy();
  expect(screen.getByText(/알림은 화면 오른쪽 위 더보기/)).toBeTruthy();
  expect(screen.queryByText(/켤 수 없어요/)).toBeNull();
});

it('동의하면 서버에 기록하고, 앱에서 끄는 대신 토스 설정 경로를 안내한다', async () => {
  const puts: unknown[] = [];
  vi.stubGlobal('fetch', (_input: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      puts.push(JSON.parse(String(init.body)));
      return Promise.resolve(Response.json({ consent: ON_CONSENT }));
    }
    return Promise.resolve(Response.json({ consent: OFF_CONSENT }));
  });
  notification.requestAgreement.mockImplementation(
    ({ onEvent }: { onEvent: (event: { type: string }) => void }) => {
      queueMicrotask(() => onEvent({ type: 'newAgreement' }));
      return () => undefined;
    },
  );
  await renderSetting('hanguksa5min-MOCK-daily');

  expect(await screen.findByText('매일 한 번, 오늘의 5문제가 준비됐다고 알려드려요.')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: '알림 받기' }));

  expect(await screen.findByText('동의했어요')).toBeTruthy();
  expect(notification.requestAgreement).toHaveBeenCalledTimes(1);
  expect(notification.requestAgreement.mock.calls[0]![0].options).toEqual({
    templateCode: 'hanguksa5min-MOCK-daily',
  });
  expect(puts).toEqual([{ result: 'newAgreement', channel: 'functional' }]);
  // 미니앱 더보기 경로를 먼저, 토스 앱 설정 경로를 함께 안내한다.
  expect(
    screen.getByText(
      '알림은 화면 오른쪽 위 더보기(⋯) → 설정에서 끌 수 있어요. 토스 앱 → 전체 → 설정 → 알림 → 서비스별 알림에서도 돼요.',
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /끄기/ })).toBeNull();
  await waitFor(() =>
    expect(analytics.log).toHaveBeenCalledWith(
      expect.objectContaining({ log_name: 'complete_notification_agreed' }),
    ),
  );
});

it.each(['unknown', 'revoked'])(
  '기존 %s 기록만으로 꺼짐을 단정하지 않고 토스 설정 경로를 안내한다',
  async (pushTargetStatus) => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ consent: { ...OFF_CONSENT, pushTargetStatus } })),
    );
    await renderSetting('hanguksa5min-MOCK-daily');
    expect(await screen.findByRole('button', { name: '알림 받기' })).toBeTruthy();
    expect(screen.queryByText('꺼짐')).toBeNull();
    expect(screen.getByText(/서비스별 알림/)).toBeTruthy();
  },
);

it.each(['newAgreement', 'alreadyAgreed', 'agreementRejected'])(
  '%s 저장 실패 후 토스 동의를 다시 요청하지 않고 같은 결과만 재전송한다',
  async (result) => {
    const puts: unknown[] = [];
    const agreed = result !== 'agreementRejected';
    vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return Response.json({ consent: OFF_CONSENT });
      puts.push(JSON.parse(String(init.body)));
      if (puts.length === 1) throw new Error('network');
      return Response.json({ consent: agreed ? ON_CONSENT : OFF_CONSENT });
    });
    notification.requestAgreement.mockImplementation(
      ({ onEvent }: { onEvent: (event: { type: string }) => void }) => {
        queueMicrotask(() => onEvent({ type: result }));
        return () => undefined;
      },
    );
    await renderSetting('hanguksa5min-MOCK-daily');
    await userEvent.click(await screen.findByRole('button', { name: '알림 받기' }));
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(analytics.log).not.toHaveBeenCalled();
    if (agreed) {
      expect(screen.queryByText('꺼짐')).toBeNull();
      expect(screen.getByText(/서비스별 알림/)).toBeTruthy();
    }
    await userEvent.click(retry);
    if (agreed) expect(await screen.findByText('동의했어요')).toBeTruthy();
    else expect(await screen.findByRole('button', { name: '알림 받기' })).toBeTruthy();
    expect(puts).toEqual(Array(2).fill({ result, channel: 'functional' }));
    expect(notification.requestAgreement).toHaveBeenCalledTimes(1);
    expect(analytics.log).toHaveBeenCalledTimes(agreed ? 1 : 0);
  },
);

it('동의를 거절해도 기록만 하고 전환 지표는 남기지 않는다', async () => {
  vi.stubGlobal('fetch', (_input: string, init?: RequestInit) =>
    Promise.resolve(Response.json({ consent: OFF_CONSENT, method: init?.method })),
  );
  notification.requestAgreement.mockImplementation(
    ({ onEvent }: { onEvent: (event: { type: string }) => void }) => {
      queueMicrotask(() => onEvent({ type: 'agreementRejected' }));
      return () => undefined;
    },
  );
  await renderSetting('hanguksa5min-MOCK-daily');
  await userEvent.click(await screen.findByRole('button', { name: '알림 받기' }));
  await waitFor(() => expect(notification.requestAgreement).toHaveBeenCalledTimes(1));
  expect(await screen.findByRole('button', { name: '알림 받기' })).toBeTruthy();
  expect(screen.getByText('토스에서 확인')).toBeTruthy();
  expect(analytics.log).not.toHaveBeenCalled();
});

it('동의 상태를 불러오지 못하면 꺼짐으로 단정하지 않고 다시 시도하게 한다', async () => {
  let fail = true;
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      fail ? new Response(null, { status: 503 }) : Response.json({ consent: ON_CONSENT }),
    ),
  );
  await renderSetting('hanguksa5min-MOCK-daily');

  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('꺼짐')).toBeNull();
  expect(screen.queryByRole('button', { name: '알림 받기' })).toBeNull();

  fail = false;
  await userEvent.click(screen.getByRole('button', { name: /다시 시도|새로고침/ }));
  expect(await screen.findByText('동의했어요')).toBeTruthy();
});
