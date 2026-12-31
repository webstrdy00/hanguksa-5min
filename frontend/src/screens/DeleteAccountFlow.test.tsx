import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App.tsx';
import { setAccessToken } from '../api/client.ts';
import { AuthProvider } from '../auth/AuthProvider.tsx';

/**
 * 탈퇴 → 첫 화면 이동을 실제 라우터·인증·조회 캐시로 확인한다.
 * 서버만 MOCK 이다. 탈퇴하면 기존 토큰은 401 이 되고, 다시 bootstrap 하면 목표가 없는 새 계정이 나온다.
 */

vi.mock('@apps-in-toss/web-framework', () => ({
  Analytics: {
    log: vi.fn(() => Promise.resolve()),
    screen: vi.fn(() => Promise.resolve()),
    click: vi.fn(() => Promise.resolve()),
    impression: vi.fn(() => Promise.resolve()),
  },
}));
vi.mock('../auth/identity.ts', () => ({
  createIdentityAdapter: () => ({
    name: 'MOCK',
    getAnonymousKey: () => Promise.resolve('MOCK-anonymous-key'),
  }),
}));

let requests: string[];
/** 탈퇴 응답을 붙잡아 두고 싶을 때만 넣는다. */
let deletionGate: Promise<void> | null;
let client: QueryClient;

function startServer(): void {
  let account = 1;
  let targetGrade: number | null = 2;

  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = String(input).replace('http://test.local', '');
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;

    if (path === '/v1/auth/bootstrap') {
      requests.push(`${method} ${path}`);
      return Response.json({ accessToken: `MOCK-${account}`, expiresIn: 1800 });
    }
    if (headers.authorization !== `Bearer MOCK-${account}`) {
      requests.push(`${method} ${path} 401`);
      return Response.json(
        { code: 'UNAUTHORIZED', message: 'MOCK', requestId: 'MOCK', retryable: false },
        { status: 401 },
      );
    }
    requests.push(`${method} ${path}`);

    if (method === 'DELETE') {
      if (deletionGate != null) await deletionGate;
      account += 1;
      targetGrade = null;
      return Response.json({ jobId: 'MOCK-job' }, { status: 202 });
    }
    if (path === '/v1/exams') {
      return Response.json({
        today: '2026-12-26',
        exams: [],
        goal: { targetGrade, exam: null, needsReselection: false },
      });
    }
    if (path === '/v1/corrections') return Response.json({ corrections: [] });
    if (path === '/v1/study/practice') {
      return Response.json({
        enabled: true,
        studyDate: '2026-12-26',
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
      });
    }
    return Response.json({
      streak: { days: 0 },
      eras: [],
      summary: { weakEras: [] },
      recentDays: [],
    });
  });
}

function open(path: string): void {
  window.history.pushState({}, '', path);
  // main.tsx 와 같은 설정
  client = new QueryClient({
    defaultOptions: {
      queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <AuthProvider>
            <App />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}

async function submitDeletion(): Promise<void> {
  await screen.findByText('심화 2급 목표', undefined, { timeout: 15_000 });
  await userEvent.click(screen.getByRole('button', { name: '데이터 삭제 및 탈퇴' }));
  await userEvent.type(screen.getByRole('textbox'), '삭제');
  await userEvent.click(screen.getByRole('button', { name: '삭제하기' }));
}

async function goFromHomeToSettings(): Promise<void> {
  open('/');
  await screen.findByRole('button', { name: '오늘 5문제 풀기' }, { timeout: 15_000 });
  await userEvent.click(screen.getByRole('link', { name: '설정' }));
}

async function goBack(): Promise<void> {
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

async function expectOnboarding(): Promise<void> {
  await waitFor(
    () => {
      const afterDeletion = requests.slice(
        requests.findIndex((entry) => entry.startsWith('DELETE')),
      );
      expect(
        {
          path: window.location.pathname,
          oldGoal: document.body.textContent?.includes('목표 심화 2급') ?? false,
        },
        `탈퇴 뒤 요청: ${afterDeletion.join(' → ')}`,
      ).toEqual({ path: '/onboarding', oldGoal: false });
    },
    { timeout: 4_000 },
  );
  await screen.findByText('목표 급수를 골라주세요', undefined, { timeout: 5_000 });
}

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', '');
  // 화면 쪽 시계를 멈춰 10초 캐시의 만료를 테스트가 정한다. 타이머는 실제로 돈다.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T04:00:00Z') });
  requests = [];
  deletionGate = null;
  startServer();
});

afterEach(() => {
  cleanup();
  client.clear();
  setAccessToken(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.pushState({}, '', '/');
});

it('설정에 들어온 지 10초 안에 탈퇴하고 확인을 눌러도 온보딩으로 간다', async () => {
  open('/settings');
  await submitDeletion();
  await userEvent.click(await screen.findByRole('button', { name: '확인' }));
  await expectOnboarding();
}, 40_000);

it('설정에 들어온 지 10초가 지난 뒤 탈퇴하고 확인을 누르면 온보딩으로 간다', async () => {
  open('/settings');
  await screen.findByText('심화 2급 목표', undefined, { timeout: 15_000 });
  // 앞 테스트와 다른 조건은 이것 하나다.
  vi.setSystemTime(Date.now() + 11_000);
  await submitDeletion();
  await userEvent.click(await screen.findByRole('button', { name: '확인' }));
  await expectOnboarding();
}, 40_000);

it('접수 안내에서 확인 대신 뒤로 가도 온보딩으로 간다', async () => {
  await goFromHomeToSettings();
  await submitDeletion();
  await screen.findByText('삭제 요청을 접수했어요');
  await goBack();
  await expectOnboarding();
}, 40_000);

it('탈퇴를 처리하는 동안 뒤로 가도 끝나면 온보딩으로 간다', async () => {
  let finish = (): void => undefined;
  deletionGate = new Promise((resolve) => {
    finish = resolve;
  });
  await goFromHomeToSettings();
  await submitDeletion();
  await goBack();
  await screen.findByRole('button', { name: '오늘 5문제 풀기' });
  finish();
  await expectOnboarding();
}, 40_000);
