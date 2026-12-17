import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import App from '../App.tsx';
import type { ExamsResponse } from '../api/types.ts';

vi.mock('../auth/context.ts', () => ({
  useAuth: () => ({ status: 'authenticated' }),
}));
vi.mock('./HomeScreen.tsx', () => ({
  HomeScreen: () => <h1>테스트 홈</h1>,
}));

beforeAll(async () => {
  // 실제 화면을 미리 로드해 개발용 모듈 변환 시간이 DOM 탐색 제한에 섞이지 않게 한다.
  // 검증 대상인 목표 저장·캐시·라우팅 흐름과 App의 lazy 경로는 그대로 사용한다.
  await import('./OnboardingScreen.tsx');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('목표 저장 후 일정 재조회가 지연돼도 한 번에 홈으로 이동한다', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const exam = {
    id: 'exam-1',
    type: 'advanced',
    round: 80,
    examDate: '2026-10-17',
    status: 'scheduled',
    dday: 41,
    selectable: true,
  };
  const initial: ExamsResponse = {
    today: '2026-09-06',
    exams: [exam],
    goal: { targetGrade: null, exam: null, needsReselection: false },
  };
  let saved = false;
  let writes = 0;
  vi.stubGlobal('fetch', (input: string) => {
    if (String(input).includes('/profile/goal')) {
      saved = true;
      writes++;
      return Promise.resolve(
        Response.json({ goal: { targetGrade: 2, exam, needsReselection: false } }),
      );
    }
    // MOCK: 저장 후 재조회 응답을 보류해 기존 목표 캐시와 라우팅 간 경쟁을 재현한다.
    if (saved) return new Promise<Response>(() => {});
    return Promise.resolve(Response.json(initial));
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('radio', { name: /심화 2급/ }));
  await userEvent.click(screen.getByRole('radio', { name: /제80회 심화/ }));
  await userEvent.click(screen.getByRole('button', { name: '바로 시작하기' }));
  expect(await screen.findByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  expect(writes).toBe(1);
  expect(screen.queryByRole('button', { name: '바로 시작하기' })).toBeNull();
  client.clear();
});

const goalExam = {
  id: 'exam-2',
  type: 'advanced',
  round: 82,
  examDate: '2027-02-07',
  status: 'scheduled',
  dday: 56,
  selectable: true,
};

function renderGoalChange(goal: ExamsResponse['goal'], onPatch: (body: unknown) => void): void {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const response: ExamsResponse = { today: '2026-12-13', exams: [goalExam], goal };
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if (String(input).includes('/profile/goal')) {
      onPatch(JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({ goal: { ...goal, targetGrade: 3 } }));
    }
    return Promise.resolve(Response.json(response));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/onboarding']}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('목표 변경은 지금 목표를 미리 골라 두고 바꾼 것만 저장한다', async () => {
  const patches: unknown[] = [];
  renderGoalChange({ targetGrade: 2, exam: goalExam, needsReselection: false }, (body) =>
    patches.push(body),
  );

  expect(await screen.findByRole('heading', { name: '목표를 바꿀 수 있어요' })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /심화 2급/ }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /제82회 심화/ }).checked).toBe(true);

  await userEvent.click(screen.getByRole('radio', { name: /심화 3급/ }));
  await userEvent.click(screen.getByRole('button', { name: '목표 저장하기' }));
  expect(await screen.findByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  expect(patches).toEqual([{ targetGrade: 3, targetExamId: 'exam-2' }]);
});

it('만료된 목표는 회차를 미리 고르지 않고 다시 고르게 한다', async () => {
  renderGoalChange(
    { targetGrade: 1, exam: { ...goalExam, id: 'old', selectable: false }, needsReselection: true },
    () => undefined,
  );

  expect(await screen.findByRole('heading', { name: '목표 회차를 다시 골라주세요' })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /심화 1급/ }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /제82회 심화/ }).checked).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '목표 저장하기' }).disabled).toBe(
    true,
  );
});
