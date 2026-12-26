import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReportDialog } from './ReportDialog.tsx';

const { trackOperational } = vi.hoisted(() => ({ trackOperational: vi.fn() }));
vi.mock('../analytics/events.ts', () => ({ trackOperational }));

let respond: (response: Response) => void;
const onClose = vi.fn();

async function submitReport(): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReportDialog questionRevisionId="MOCK-rev" onClose={onClose} />
    </QueryClientProvider>,
  );
  await userEvent.click(screen.getAllByRole('radio')[0]!);
  await userEvent.type(screen.getByRole('textbox'), 'MOCK 보충 설명');
  await userEvent.click(screen.getByRole('button', { name: '제보하기' }));
}

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve;
      }),
  );
  trackOperational.mockReset();
  onClose.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('보내는 동안에는 닫을 수 없고, 실패하면 오류와 입력이 남는다', async () => {
  await submitReport();
  const close = screen.getByRole<HTMLButtonElement>('button', { name: '닫기' });
  expect(close.disabled).toBe(true);
  await userEvent.click(close);
  expect(onClose).not.toHaveBeenCalled();

  respond(new Response(null, { status: 503 }));

  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('MOCK 보충 설명');
  expect(trackOperational).not.toHaveBeenCalled();
});

it('새로 접수되면 사유만 운영 지표로 보내고 보충 설명은 보내지 않는다', async () => {
  await submitReport();
  respond(Response.json({ id: 'MOCK', merged: false }, { status: 201 }));

  await screen.findByText('제보를 받았어요');
  expect(trackOperational).toHaveBeenCalledExactlyOnceWith('question_report', {
    reason: 'wrong_answer',
  });
});

it('이미 접수된 제보에 합쳐지면 지표를 다시 세지 않는다', async () => {
  await submitReport();
  respond(Response.json({ id: 'MOCK', merged: true }));

  await screen.findByText('제보를 받았어요');
  expect(trackOperational).not.toHaveBeenCalled();
});
