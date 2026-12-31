import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NotificationSetting } from './NotificationSetting.tsx';
import { ResultNotificationCta } from './ResultNotificationCta.tsx';

const { notification, analytics } = vi.hoisted(() => ({
  notification: { requestAgreement: Object.assign(vi.fn(), { isSupported: vi.fn() }) },
  analytics: { log: vi.fn() },
}));
vi.mock('@apps-in-toss/web-framework', () => ({
  Notification: notification,
  Analytics: analytics,
}));

const OFF_CONSENT = {
  functionalAgreed: false,
  functionalAgreedAt: null,
  marketingAgreed: false,
  marketingAgreedAt: null,
  pushTargetStatus: 'unknown',
};
const ON_CONSENT = {
  ...OFF_CONSENT,
  functionalAgreed: true,
  functionalAgreedAt: '2026-12-31T10:00:00Z',
  pushTargetStatus: 'active',
};

/** MOCK 서버: 조회는 initial, 저장은 결과에 맞는 동의 상태를 돌려준다. */
let gets: number;
let puts: unknown[];
let failPuts: number;
function startServer(initial: () => Response | Promise<Response>): void {
  vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') {
      gets++;
      return initial();
    }
    const body = JSON.parse(String(init.body)) as { result: string };
    puts.push(body);
    if (puts.length <= failPuts) throw new Error('MOCK offline');
    return Response.json({
      consent: body.result === 'agreementRejected' ? OFF_CONSENT : ON_CONSENT,
    });
  });
}

function answerAgreement(type: string): void {
  notification.requestAgreement.mockImplementation(
    ({ onEvent }: { onEvent: (event: { type: string }) => void }) => {
      queueMicrotask(() => onEvent({ type }));
      return () => undefined;
    },
  );
}

const optIn = { name: '알림 받기' };

beforeEach(() => {
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', 'hanguksa5min-MOCK-daily');
  notification.requestAgreement.mockReset();
  notification.requestAgreement.isSupported.mockReset().mockReturnValue(true);
  analytics.log.mockReset().mockResolvedValue(undefined);
  gets = 0;
  puts = [];
  failPuts = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('동의하지 않은 사람에게 어떤 알림인지와 함께 단추를 보여 주고, 누르기 전에는 동의 화면을 띄우지 않는다', async () => {
  startServer(() => Response.json({ consent: OFF_CONSENT }));
  render(<ResultNotificationCta />);

  expect(await screen.findByRole('button', optIn)).toBeTruthy();
  expect(screen.getByText('매일 한 번, 오늘의 5문제가 준비됐다고 알려드려요.')).toBeTruthy();
  expect(notification.requestAgreement).not.toHaveBeenCalled();
});

it.each(['newAgreement', 'alreadyAgreed'])(
  '%s 결과를 서버에 기록하고 단추 대신 끄는 방법을 안내한다',
  async (result) => {
    startServer(() => Response.json({ consent: OFF_CONSENT }));
    answerAgreement(result);
    render(<ResultNotificationCta />);
    await userEvent.click(await screen.findByRole('button', optIn));

    expect(await screen.findByText('동의했어요')).toBeTruthy();
    expect(screen.getByText(/화면 오른쪽 위 더보기\(⋯\) → 설정에서 끌 수 있어요/)).toBeTruthy();
    expect(screen.queryByRole('button', optIn)).toBeNull();
    expect(notification.requestAgreement.mock.calls[0]![0].options).toEqual({
      templateCode: 'hanguksa5min-MOCK-daily',
    });
    expect(puts).toEqual([{ result, channel: 'functional' }]);
    await waitFor(() =>
      expect(analytics.log).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ log_name: 'complete_notification_agreed' }),
      ),
    );
  },
);

it('이미 동의한 사람에게는 아무것도 보여 주지 않는다', async () => {
  startServer(() => Response.json({ consent: ON_CONSENT }));
  const { container } = render(<ResultNotificationCta />);

  await waitFor(() => expect(gets).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(container.textContent).toBe('');
});

it('동의 여부를 모르면 권하지도 오류를 띄우지도 않는다', async () => {
  startServer(() => new Response(null, { status: 503 }));
  const { container } = render(<ResultNotificationCta />);

  await waitFor(() => expect(gets).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(container.textContent).toBe('');
});

it.each([
  ['알림을 열지 않은 번들', '', true],
  ['동의 화면을 지원하지 않는 토스 앱', 'hanguksa5min-MOCK-daily', false],
])('%s에서는 동의 상태를 묻지도 단추를 보여 주지도 않는다', async (_label, code, supported) => {
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', code);
  notification.requestAgreement.isSupported.mockReturnValue(supported);
  startServer(() => Response.json({ consent: OFF_CONSENT }));
  const { container } = render(<ResultNotificationCta />);

  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(gets).toBe(0);
  expect(container.textContent).toBe('');
});

it('거절하면 기록만 하고 단추를 그대로 둔다', async () => {
  startServer(() => Response.json({ consent: OFF_CONSENT }));
  answerAgreement('agreementRejected');
  render(<ResultNotificationCta />);
  await userEvent.click(await screen.findByRole('button', optIn));

  await waitFor(() =>
    expect(puts).toEqual([{ result: 'agreementRejected', channel: 'functional' }]),
  );
  expect(await screen.findByRole('button', optIn)).toBeTruthy();
  expect(screen.queryByText('동의했어요')).toBeNull();
  expect(analytics.log).not.toHaveBeenCalled();
});

it('저장만 실패하면 동의 화면을 다시 띄우지 않고 같은 결과를 다시 보낸다', async () => {
  startServer(() => Response.json({ consent: OFF_CONSENT }));
  failPuts = 1;
  answerAgreement('newAgreement');
  render(<ResultNotificationCta />);
  await userEvent.click(await screen.findByRole('button', optIn));

  await userEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
  expect(await screen.findByText('동의했어요')).toBeTruthy();
  expect(puts).toEqual(Array(2).fill({ result: 'newAgreement', channel: 'functional' }));
  expect(notification.requestAgreement).toHaveBeenCalledTimes(1);
});

const consentViews = [
  ['결과', ResultNotificationCta],
  ['설정', NotificationSetting],
] as const;

it.each(consentViews)(
  '%s 화면에서 동의창을 열지 못하면 직접 다시 시도할 때만 연다',
  async (_, View) => {
    startServer(() => Response.json({ consent: OFF_CONSENT }));
    notification.requestAgreement.mockImplementationOnce(
      ({ onError }: { onError: (error: unknown) => void }) => {
        queueMicrotask(() => onError(new Error('MOCK bridge failure')));
        return () => undefined;
      },
    );
    render(<View />);
    await userEvent.click(await screen.findByRole('button', optIn));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(notification.requestAgreement).toHaveBeenCalledTimes(1);
    expect(puts).toEqual([]);

    answerAgreement('newAgreement');
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('동의했어요')).toBeTruthy();
    expect(notification.requestAgreement).toHaveBeenCalledTimes(2);
  },
);

it.each(consentViews)(
  '%s 화면에서 403 새로고침은 동의나 저장을 반복하지 않고 서버 상태만 확인한다',
  async (_, View) => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls.push(init.method!);
      if (init.method === 'PUT') {
        return Response.json(
          { code: 'USER_DELETED', message: '접근할 수 없어요.', retryable: false },
          { status: 403 },
        );
      }
      return Response.json({ consent: calls.length === 1 ? OFF_CONSENT : ON_CONSENT });
    });
    answerAgreement('newAgreement');
    render(<View />);
    await userEvent.click(await screen.findByRole('button', optIn));
    const refresh = await screen.findByRole('button', { name: '새로고침' });
    expect(screen.queryByRole('button', optIn)).toBeNull();
    expect(screen.queryByText(/다시 시도하면 저장만/)).toBeNull();
    await userEvent.click(refresh);
    expect(calls).toEqual(['GET', 'PUT', 'GET']);
    expect(notification.requestAgreement).toHaveBeenCalledTimes(1);
    expect(analytics.log).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', optIn)).toBeNull();
  },
);

it.each(consentViews)(
  '%s 화면에서 503 재시도는 토스 동의 없이 같은 결과만 다시 저장한다',
  async (_, View) => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (init.method !== 'PUT') return Response.json({ consent: OFF_CONSENT });
      bodies.push(JSON.parse(String(init.body)));
      if (bodies.length === 1) {
        return Response.json(
          { code: 'DEPENDENCY_UNAVAILABLE', message: '일시 오류', retryable: true },
          { status: 503 },
        );
      }
      return Response.json({ consent: ON_CONSENT });
    });
    answerAgreement('newAgreement');
    render(<View />);
    await userEvent.click(await screen.findByRole('button', optIn));
    await userEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('동의했어요')).toBeTruthy();
    expect(bodies).toEqual(Array(2).fill({ result: 'newAgreement', channel: 'functional' }));
    expect(notification.requestAgreement).toHaveBeenCalledTimes(1);
    expect(analytics.log).toHaveBeenCalledTimes(1);
  },
);

it('거절 기록 저장과 새로고침이 모두 403이면 동의창을 다시 열거나 기록하지 않는다', async () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    calls.push(init.method!);
    if (calls.length === 1) return Response.json({ consent: OFF_CONSENT });
    return Response.json(
      { code: 'FORBIDDEN', message: '권한이 없어요.', retryable: false },
      { status: 403 },
    );
  });
  answerAgreement('agreementRejected');
  render(<NotificationSetting />);
  await userEvent.click(await screen.findByRole('button', optIn));
  await userEvent.click(await screen.findByRole('button', { name: '새로고침' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', optIn)).toBeNull();
  expect(calls).toEqual(['GET', 'PUT', 'GET']);
  expect(notification.requestAgreement).toHaveBeenCalledTimes(1);
  expect(analytics.log).not.toHaveBeenCalled();
});
