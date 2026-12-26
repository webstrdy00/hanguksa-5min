import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setAccessToken } from '../api/client.ts';
import { DeleteAccountDialog } from './DeleteAccountDialog.tsx';

const consent = (functionalAgreed: boolean) => ({
  consent: {
    functionalAgreed,
    functionalAgreedAt: functionalAgreed ? '2026-12-19T12:00:00Z' : null,
    marketingAgreed: false,
    marketingAgreedAt: null,
    pushTargetStatus: 'none',
  },
});

const GUIDE_TITLE = '학습 알림은 따로 꺼 주세요';
const BEFORE_NOTE = /학습 알림은 탈퇴해도 꺼지지 않아요/;

let deletes: number;

function stubServer(consentResponse: () => Response): void {
  deletes = 0;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if (String(input).includes('/v1/account') && init?.method === 'DELETE') {
      deletes++;
      return Promise.resolve(Response.json({ jobId: 'MOCK-job-1' }));
    }
    return Promise.resolve(consentResponse());
  });
}

async function deleteAccount(): Promise<void> {
  await userEvent.type(screen.getByRole('textbox'), '삭제');
  await userEvent.click(screen.getByRole('button', { name: '삭제하기' }));
  expect(await screen.findByRole('heading', { name: '삭제 요청을 접수했어요' })).toBeTruthy();
}

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', 'hanguksa5min-MOCK-daily');
  setAccessToken('MOCK-access-token');
});

afterEach(() => {
  cleanup();
  setAccessToken(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('알림에 동의했던 사람에게는 탈퇴 전과 접수 후에 알림 끄는 경로를 안내한다', async () => {
  stubServer(() => Response.json(consent(true)));
  render(<DeleteAccountDialog onClose={() => undefined} onDone={() => undefined} />);

  expect(await screen.findByText(BEFORE_NOTE)).toBeTruthy();
  await deleteAccount();

  expect(deletes).toBe(1);
  const guide = screen.getByRole('region', { name: GUIDE_TITLE });
  expect(guide.textContent).toContain('탈퇴해도 알림이 계속 와요');
  expect(guide.textContent).toContain('지금 화면 오른쪽 위 더보기(⋯) → 설정에서 끌 수 있어요.');
  expect(guide.textContent).toContain('토스 앱 → 전체 → 설정 → 알림 → 서비스별 알림');
});

it('알림에 동의한 적이 없으면 알림 안내를 띄우지 않는다', async () => {
  let consentCalls = 0;
  stubServer(() => {
    consentCalls++;
    return Response.json(consent(false));
  });
  render(<DeleteAccountDialog onClose={() => undefined} onDone={() => undefined} />);

  await vi.waitFor(() => expect(consentCalls).toBe(1));
  await vi.waitFor(() => expect(screen.queryByText(BEFORE_NOTE)).toBeNull());
  await deleteAccount();

  expect(screen.queryByRole('region', { name: GUIDE_TITLE })).toBeNull();
});

it('알림을 연 적 없는 번들이면 동의 기록을 묻지 않고 알림 안내도 띄우지 않는다', async () => {
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', '');
  let consentCalls = 0;
  stubServer(() => {
    consentCalls++;
    return Response.json(consent(true));
  });
  render(<DeleteAccountDialog onClose={() => undefined} onDone={() => undefined} />);

  expect(screen.queryByText(BEFORE_NOTE)).toBeNull();
  await deleteAccount();

  expect(consentCalls).toBe(0);
  expect(deletes).toBe(1);
  expect(screen.queryByRole('region', { name: GUIDE_TITLE })).toBeNull();
});

it('동의 기록을 확인하지 못해도 삭제는 막지 않고 안내를 남긴다', async () => {
  stubServer(
    () =>
      new Response(
        JSON.stringify({
          code: 'DEPENDENCY_UNAVAILABLE',
          message: 'MOCK 일시 장애',
          requestId: 'r',
          retryable: true,
        }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      ),
  );
  render(<DeleteAccountDialog onClose={() => undefined} onDone={() => undefined} />);

  expect(screen.getByText(BEFORE_NOTE)).toBeTruthy();
  await deleteAccount();

  expect(deletes).toBe(1);
  expect(screen.getByRole('region', { name: GUIDE_TITLE })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('삭제를 처리하는 동안에는 닫을 수 없다', async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal('fetch', (input: string) =>
    String(input).includes('/v1/account')
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(Response.json(consent(false))),
  );
  const onClose = vi.fn();
  render(<DeleteAccountDialog onClose={onClose} onDone={() => undefined} />);
  await userEvent.type(screen.getByRole('textbox'), '삭제');
  await userEvent.click(screen.getByRole('button', { name: '삭제하기' }));

  const close = screen.getByRole<HTMLButtonElement>('button', { name: '닫기' });
  expect(close.disabled).toBe(true);
  await userEvent.click(close);
  expect(onClose).not.toHaveBeenCalled();

  finish(Response.json({ jobId: 'MOCK-job-1' }));
  expect(await screen.findByRole('heading', { name: '삭제 요청을 접수했어요' })).toBeTruthy();
});
