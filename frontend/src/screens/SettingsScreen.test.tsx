import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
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
