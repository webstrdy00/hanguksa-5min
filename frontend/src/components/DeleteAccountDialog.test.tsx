import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setAccessToken } from '../api/client.ts';
import { DeleteAccountDialog } from './DeleteAccountDialog.tsx';

const GUIDE_TITLE = '학습 알림은 따로 꺼 주세요';
const BEFORE_NOTE = /학습 알림은 탈퇴해도 꺼지지 않아요/;

function stubServer() {
  const fetchMock = vi.fn(async () => Response.json({ jobId: 'MOCK-job-1' }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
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

it('알림 제공 번들에서는 오래된 서버 기록에 의존하지 않고 탈퇴 전후에 해제 방법을 안내한다', async () => {
  const fetchMock = stubServer();
  render(<DeleteAccountDialog onClose={() => undefined} onDone={() => undefined} />);
  expect(screen.getByText(BEFORE_NOTE)).toBeTruthy();
  await deleteAccount();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining('/v1/account'),
    expect.objectContaining({ method: 'DELETE' }),
  );
  const guide = screen.getByRole('region', { name: GUIDE_TITLE });
  expect(guide.textContent).toContain('탈퇴해도 알림이 계속 와요');
  expect(guide.textContent).toContain('지금 화면 오른쪽 위 더보기(⋯) → 설정에서 끌 수 있어요.');
  expect(guide.textContent).toContain('토스 앱 → 전체 → 설정 → 알림 → 서비스별 알림');
});

it('알림을 제공하지 않는 번들에서는 알림 조회와 안내를 생략한다', async () => {
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', '');
  const fetchMock = stubServer();
  render(<DeleteAccountDialog onClose={() => undefined} onDone={() => undefined} />);
  expect(screen.queryByText(BEFORE_NOTE)).toBeNull();
  await deleteAccount();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('region', { name: GUIDE_TITLE })).toBeNull();
});
it('삭제를 처리하는 동안에는 닫을 수 없다', async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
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
