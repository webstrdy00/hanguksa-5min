import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App.tsx';
import type { SessionResponse } from './api/types.ts';

vi.mock('@apps-in-toss/web-framework', () => ({
  Analytics: {
    log: vi.fn(() => Promise.resolve()),
    screen: vi.fn(() => Promise.resolve()),
    click: vi.fn(() => Promise.resolve()),
    impression: vi.fn(() => Promise.resolve()),
  },
}));
vi.mock('./auth/context.ts', () => ({ useAuth: () => ({ status: 'authenticated' }) }));

function finished(round: number, score: number): SessionResponse {
  return {
    session: {
      id: `MOCK-session-${round}`,
      studyDate: '2026-12-25',
      practiceRound: round,
      completedAt: '2026-12-25T10:00:00Z',
      score,
      validCount: 5,
      createdAt: '2026-12-25T09:00:00Z',
    },
    items: Array.from({ length: 5 }, (_, index) => ({
      slotIndex: index,
      slotSource: 'new',
      questionRevisionId: `MOCK-rev-${round}-${index}`,
      era: round === 0 ? 'goryeo' : 'modern',
      topic: 'politics',
      difficulty: 2,
      prompt: `MOCK 문항 ${index}`,
      choices: ['가', '나', '다', '라', '마'],
      voided: false,
      answered: true,
      selectedIndex: index < score ? 0 : 1,
      correctIndex: 0,
      isCorrect: index < score,
    })),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('추가 연습 결과에서 뒤로 가 오늘 결과를 열면 오늘 점수를 보여준다', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const daily = finished(0, 5);
  const practice = finished(1, 1);
  vi.stubGlobal('fetch', (input: string) =>
    Promise.resolve(
      Response.json(
        String(input).endsWith('/v1/study/today')
          ? daily
          : String(input).endsWith('/v1/study/practice')
            ? {
                enabled: true,
                studyDate: '2026-12-25',
                dailyCompleted: true,
                maxRounds: 2,
                startedRounds: 1,
                completedRounds: 1,
                current: practice,
                daily: {
                  started: true,
                  carriedOver: false,
                  completed: true,
                  answeredCount: 5,
                  validCount: 5,
                  yesterdayClosed: false,
                },
              }
            : { streak: { days: 1 }, summary: { weakEras: [] }, eras: [], recentDays: [] },
      ),
    ),
  );
  const router = createMemoryRouter([{ path: '*', element: <App /> }], {
    initialEntries: ['/result', '/practice/result'],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByText('추가 연습 1회 결과', undefined, { timeout: 15_000 });
  expect(screen.getByText('1')).toBeTruthy();

  await act(async () => {
    await router.navigate(-1);
  });

  await screen.findByText('오늘의 결과');
  expect(await screen.findByText('5')).toBeTruthy();
  expect(screen.queryByText('1')).toBeNull();
}, 30_000);

it('진입 시 일정 조회가 계속 실패해도 홈에서 자동 재시도를 반복하지 않고 수동 복구한다', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  let attempts = 0;
  let recovering = false;
  vi.stubGlobal('fetch', (input: string) => {
    if (String(input).endsWith('/v1/exams')) {
      attempts += 1;
      return Promise.resolve(
        recovering
          ? Response.json({
              today: '2026-12-25',
              exams: [],
              goal: { targetGrade: 2, exam: null, needsReselection: false },
            })
          : Response.json(
              { code: 'DEPENDENCY_UNAVAILABLE', message: 'MOCK', requestId: 'r', retryable: true },
              { status: 503 },
            ),
      );
    }
    if (String(input).endsWith('/v1/study/practice')) {
      return Promise.resolve(
        Response.json({
          enabled: true,
          studyDate: '2026-12-25',
          dailyCompleted: false,
          maxRounds: 2,
          startedRounds: 0,
          completedRounds: 0,
          current: null,
          daily: {
            started: false,
            carriedOver: false,
            completed: false,
            answeredCount: 0,
            validCount: 0,
            yesterdayClosed: false,
          },
        }),
      );
    }
    if (String(input).endsWith('/v1/corrections'))
      return Promise.resolve(Response.json({ corrections: [] }));
    return Promise.resolve(
      Response.json({
        streak: { days: 0 },
        eras: [],
        summary: { weakEras: [] },
        recentDays: [],
      }),
    );
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0, staleTime: 10000 } },
  });
  const router = createMemoryRouter([{ path: '*', element: <App /> }]);
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: '시험 일정을 불러오지 못했어요' });
  expect(attempts).toBe(3);
  recovering = true;
  await userEvent.setup().click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByRole('button', { name: '오늘 5문제 풀기' });
  expect(attempts).toBe(4);
});
