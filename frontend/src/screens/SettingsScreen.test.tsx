import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { queryKeys } from '../api/hooks.ts';
import type { ExamsResponse } from '../api/types.ts';
import { SettingsScreen } from './SettingsScreen.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function renderWithGoal(goal: ExamsResponse['goal']): QueryClient {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const exams: ExamsResponse = { today: '2026-12-19', exams: [], goal };
  vi.stubGlobal('fetch', (input: string) =>
    Promise.resolve(
      String(input).includes('/v1/exams')
        ? Response.json(exams)
        : // MOCK: 일정 외 조회는 이 테스트의 관심사가 아니다.
          new Response(null, { status: 503 }),
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SettingsScreen />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

it('회차를 나중에 고르기로 한 목표는 급수와 회차 미정을 보여준다 (§9 #20)', async () => {
  const client = renderWithGoal({ targetGrade: 3, exam: null, needsReselection: false });

  expect(await screen.findByText('심화 3급 목표', undefined, { timeout: 5_000 })).toBeTruthy();
  expect(screen.getByText('시험 회차는 아직 고르지 않았어요.')).toBeTruthy();
  expect(screen.queryByText('아직 목표를 고르지 않았어요.')).toBeNull();
  expect(screen.getByRole('button', { name: '목표 변경하기' })).toBeTruthy();
  client.clear();
}, 15_000);

it('목표를 고른 적이 없으면 아직 목표가 없다고 보여준다', async () => {
  const client = renderWithGoal({ targetGrade: null, exam: null, needsReselection: true });

  expect(
    await screen.findByText('아직 목표를 고르지 않았어요.', undefined, { timeout: 5_000 }),
  ).toBeTruthy();
  expect(screen.queryByText(/급 목표/)).toBeNull();
  client.clear();
}, 15_000);

it.each([
  ['', false],
  ['hanguksa5min-MOCK-daily', true],
])(
  '템플릿 코드 "%s"이면 알림 영역 표시 여부가 %s 다',
  async (code, shown) => {
    vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', code);
    const client = renderWithGoal({ targetGrade: 2, exam: null, needsReselection: false });

    expect(await screen.findByText('심화 2급 목표', undefined, { timeout: 5_000 })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '알림' }) != null).toBe(shown);
    // 알림을 열지 않은 번들에서 토스 안인데도 "토스 앱에서 열면"이라고 안내하지 않는다.
    expect(screen.queryByText(/토스 앱에서 열면/)).toBeNull();
    client.clear();
  },
  15_000,
);

it('시험 당일에는 D-0 대신 오늘 시험으로 표시한다', async () => {
  const client = renderWithGoal({
    targetGrade: 2,
    exam: {
      id: 'exam-today',
      type: 'advanced',
      round: 82,
      examDate: '2027-02-07',
      status: 'scheduled',
      dday: 0,
      selectable: true,
    },
    needsReselection: false,
  });

  expect(
    await screen.findByText('2027-02-07 · 오늘 시험', undefined, { timeout: 5_000 }),
  ).toBeTruthy();
  expect(screen.queryByText(/D-0/)).toBeNull();
  client.clear();
}, 15_000);

it('정정 안내 날짜를 한국 날짜로 보여준다', async () => {
  const client = renderWithGoal({ targetGrade: 2, exam: null, needsReselection: false });
  client.setQueryData(queryKeys.corrections, {
    corrections: [
      {
        id: 'MOCK-notice',
        noticeType: 'correction',
        message: 'MOCK 정정',
        // 한국 시각 2026-12-20 08:00
        publishedAt: '2026-12-19T23:00:00.000Z',
      },
    ],
  });

  expect(await screen.findByText('2026-12-20', undefined, { timeout: 5_000 })).toBeTruthy();
  expect(screen.queryByText('2026-12-19')).toBeNull();
  client.clear();
}, 15_000);

it('탈퇴를 마치면 삭제한 계정의 캐시를 비운다', async () => {
  const client = renderWithGoal({ targetGrade: 2, exam: null, needsReselection: false });
  await screen.findByText('심화 2급 목표', undefined, { timeout: 5_000 });
  client.setQueryData(queryKeys.progress, { streak: { days: 9 } });
  vi.stubGlobal('fetch', (_input: string, init?: RequestInit) =>
    init?.method === 'DELETE'
      ? Promise.resolve(Response.json({ jobId: 'MOCK-job' }))
      : // MOCK: 새 계정의 응답은 아직 오지 않았다.
        new Promise<Response>(() => undefined),
  );

  await userEvent.click(screen.getByRole('button', { name: '데이터 삭제 및 탈퇴' }));
  await userEvent.type(screen.getByRole('textbox'), '삭제');
  await userEvent.click(screen.getByRole('button', { name: '삭제하기' }));
  await userEvent.click(await screen.findByRole('button', { name: '확인' }));

  expect(client.getQueryData(queryKeys.progress)).toBeUndefined();
  expect(client.getQueryData(queryKeys.exams)).toBeUndefined();
  client.clear();
}, 15_000);
