import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, ResponseFormatError } from '../api/client.ts';
import { AuthInitializationError } from '../auth/errors.ts';
import { AsyncBoundary, BottomSheetDialog, ErrorState } from './common.tsx';

afterEach(cleanup);

it('응답 해석 실패를 일반 오류와 구분하고 재시도 경로를 제공한다', () => {
  const retry = vi.fn();
  render(<ErrorState error={new ResponseFormatError()} onRetry={retry} />);
  expect(screen.getByRole('alert').textContent).toContain('서버 응답을 확인할 수 없어요.');
  expect(screen.getByRole('alert').textContent).not.toContain('알 수 없는 오류');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(retry).toHaveBeenCalledTimes(1);
});

it('알 수 없는 오류의 식별키와 토큰 원문은 화면에 표시하지 않는다', () => {
  const error = new Error('MOCK-private-anon-key MOCK-private-access-token');
  render(<ErrorState error={error} />);
  expect(screen.getByRole('alert').textContent).toContain('알 수 없는 오류가 발생했어요.');
  expect(document.body.textContent).not.toContain('MOCK-private-anon-key');
  expect(document.body.textContent).not.toContain('MOCK-private-access-token');
});

it('인증 단계 코드는 안전한 안내와 함께 표시한다', () => {
  render(<ErrorState error={new AuthInitializationError('AUTH_IDENTITY_FAILED')} />);
  expect(screen.getByRole('alert').textContent).toContain(
    '토스 사용자 식별 정보를 확인할 수 없어요.',
  );
  expect(screen.getByRole('alert').textContent).toContain('AUTH_IDENTITY_FAILED');
});

it('서버가 재시도 불가로 판정한 오류의 새로고침 동작을 유지한다', () => {
  const refresh = vi.fn();
  const error = new ApiError(422, {
    code: 'ANSWER_ALREADY_SUBMITTED',
    message: '이미 제출한 답안이에요.',
    requestId: 'MOCK-request-id',
    retryable: false,
  });
  render(<ErrorState error={error} onRetry={refresh} />);
  expect(screen.getByRole('alert').textContent).toContain('이미 제출한 답안이에요.');
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '새로고침' }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

function SheetHarness({ dismiss }: { dismiss: (() => void) | null }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        시트 열기
      </button>
      {open && (
        <BottomSheetDialog
          label="테스트 시트"
          onDismiss={
            dismiss === null
              ? null
              : () => {
                  dismiss();
                  setOpen(false);
                }
          }
        >
          <button type="button">첫 버튼</button>
          <button type="button">마지막 버튼</button>
        </BottomSheetDialog>
      )}
    </>
  );
}

it('시트가 열리면 포커스가 안으로 들어가고 Escape 로 닫으면 연 버튼으로 돌아간다', () => {
  const dismiss = vi.fn();
  render(<SheetHarness dismiss={dismiss} />);
  const opener = screen.getByRole('button', { name: '시트 열기' });
  opener.focus();
  fireEvent.click(opener);

  const dialog = screen.getByRole('dialog', { name: '테스트 시트' });
  expect(document.activeElement).toBe(dialog);
  expect(document.body.style.overflow).toBe('hidden');

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(document.body.style.overflow).toBe('');
});

it('Tab 은 시트 안에서만 돌고, 처리 중(onDismiss=null)에는 Escape 로 닫히지 않는다', () => {
  render(<SheetHarness dismiss={null} />);
  fireEvent.click(screen.getByRole('button', { name: '시트 열기' }));
  const first = screen.getByRole('button', { name: '첫 버튼' });
  const last = screen.getByRole('button', { name: '마지막 버튼' });

  last.focus();
  fireEvent.keyDown(document, { key: 'Tab' });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(last);

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByRole('dialog', { name: '테스트 시트' })).toBeTruthy();
});

it('딤 영역을 탭하면 닫히고, 처리 중(onDismiss=null)에는 닫히지 않는다', () => {
  const dismiss = vi.fn();
  render(<SheetHarness dismiss={dismiss} />);
  fireEvent.click(screen.getByRole('button', { name: '시트 열기' }));
  const dialog = screen.getByRole('dialog', { name: '테스트 시트' });
  const backdrop = dialog.parentElement!;

  // 시트 내부 클릭으로는 닫히지 않는다.
  fireEvent.click(dialog);
  expect(dismiss).not.toHaveBeenCalled();

  fireEvent.click(backdrop);
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();

  cleanup();
  render(<SheetHarness dismiss={null} />);
  fireEvent.click(screen.getByRole('button', { name: '시트 열기' }));
  fireEvent.click(screen.getByRole('dialog', { name: '테스트 시트' }).parentElement!);
  expect(screen.getByRole('dialog', { name: '테스트 시트' })).toBeTruthy();
});

it('이미 받은 내용은 자동 재조회가 실패해도 치우지 않고, 받은 적이 없을 때만 오류를 보여준다', () => {
  const failed = { isPending: false, isError: true, error: new Error('MOCK'), refetch: vi.fn() };
  const { rerender } = render(
    <AsyncBoundary query={{ ...failed, data: '보던 해설' }} loadingLabel="불러오는 중">
      {(data) => <p>{data}</p>}
    </AsyncBoundary>,
  );
  expect(screen.getByText('보던 해설')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();

  rerender(
    <AsyncBoundary query={{ ...failed, data: undefined }} loadingLabel="불러오는 중">
      {(data) => <p>{data}</p>}
    </AsyncBoundary>,
  );
  expect(screen.getByRole('alert')).toBeTruthy();
});
