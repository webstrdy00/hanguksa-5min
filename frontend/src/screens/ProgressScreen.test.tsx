import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { EraProgress, ProgressResponse } from '../api/types.ts';
import { ProgressScreen } from './ProgressScreen.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function era(code: string, status: EraProgress['status'], seenCount: number): EraProgress {
  return {
    era: code,
    seenCount,
    correctCount: status === 'weak' ? 2 : seenCount,
    accuracyPercent: status === 'insufficient_data' ? null : status === 'weak' ? 33 : 100,
    status,
    topics: [],
  };
}

function WrongNotesProbe(): JSX.Element {
  const location = useLocation();
  return <p>MOCK 오답노트 {location.search}</p>;
}

it('복습 필요 시대에서 그 시대 미복습 오답노트로 바로 간다', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const progress: ProgressResponse = {
    eras: [
      era('goryeo', 'weak', 6),
      era('modern', 'normal', 6),
      era('ancient', 'insufficient_data', 2),
    ],
    summary: { totalSeen: 14, totalCorrect: 10, accuracyPercent: 71, weakEras: ['goryeo'] },
    streak: { days: 1, lastStreakDate: '2026-12-19' },
    recentDays: [],
  };
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(progress)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/progress']}>
        <Routes>
          <Route path="/progress" element={<ProgressScreen />} />
          <Route path="/wrong-notes" element={<WrongNotesProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const link = await screen.findByRole(
    'link',
    { name: '고려 복습 필요, 오답노트에서 보기' },
    { timeout: 5_000 },
  );
  // 정답률이 없는 시대는 0%로 표시하거나 읽어 주지 않는다.
  expect(screen.getAllByRole('meter')).toHaveLength(2);
  expect(screen.getByRole('meter', { name: '고려 정답률' }).getAttribute('aria-valuenow')).toBe(
    '33',
  );
  expect(screen.queryByRole('meter', { name: '고대 정답률' })).toBeNull();

  // 복습 필요가 아닌 시대는 링크로 만들지 않는다.
  expect(screen.getAllByRole('link')).toHaveLength(1);
  await userEvent.click(link);
  expect(await screen.findByText('MOCK 오답노트 ?era=goryeo')).toBeTruthy();
  client.clear();
}, 15_000);
