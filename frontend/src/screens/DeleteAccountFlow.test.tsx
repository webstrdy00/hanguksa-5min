import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App.tsx';
import { request, setAccessToken } from '../api/client.ts';
import type { ExamsResponse } from '../api/types.ts';
import { AuthProvider } from '../auth/AuthProvider.tsx';

/**
 * 탈퇴 → 첫 화면 이동을 실제 라우터·인증·조회 캐시로 확인한다.
 * 탈퇴 후 유효한 이전 토큰은 403, 만료·누락된 토큰은 401이다. 재가입 시 목표는 비어 있다.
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
let refuseDeletion: boolean;
let lostResponse: 'network' | 'invalid' | 'delayed' | null;
let acceptLater: () => void;
let expired: boolean;
let goalResponse: Promise<void> | null;
let examsFailure: 'forbidden' | 'malformed' | null;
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
    if (account === 2 && headers.authorization === 'Bearer MOCK-1' && !expired) {
      requests.push(`${method} ${path} 403`);
      return Response.json(
        { code: 'USER_DELETED', message: 'MOCK', retryable: false },
        { status: 403 },
      );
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
      if (refuseDeletion) return new Response(null, { status: 503 });
      const accept = () => {
        account += 1;
        targetGrade = null;
      };
      if (lostResponse === 'delayed') {
        acceptLater = accept;
        throw new TypeError('MOCK disconnected before processing');
      }
      accept();
      if (lostResponse === 'network') throw new TypeError('MOCK response lost');
      if (lostResponse === 'invalid') return Response.json({}, { status: 202 });
      return Response.json({ jobId: 'MOCK-job' }, { status: 202 });
    }
    if (path === '/v1/profile/goal' && method === 'PATCH') {
      targetGrade = JSON.parse(String(init?.body)).targetGrade;
      const goal = { targetGrade, exam: null, needsReselection: false };
      if (goalResponse) await goalResponse;
      return Response.json({ goal });
    }
    if (path === '/v1/study/today') {
      return Response.json({
        session: { id: `MOCK-session-${account}`, completedAt: null },
        items: [
          {
            slotIndex: 0,
            prompt: `MOCK 계정 ${account}의 문제`,
            choices: ['가', '나', '다', '라', '마'],
            voided: false,
            answered: false,
          },
        ],
      });
    }
    if (path === '/v1/exams') {
      if (examsFailure === 'forbidden') return new Response(null, { status: 403 });
      if (examsFailure === 'malformed') return Response.json({});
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
  refuseDeletion = false;
  lostResponse = null;
  expired = false;
  goalResponse = null;
  examsFailure = null;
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
  expect(await screen.findByText('삭제 요청을 처리하고 있어요')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '오늘 5문제 풀기' })).toBeNull();
  finish();
  await expectOnboarding();
  expect(requests.filter((r) => r.startsWith('POST /v1/study/today'))).toEqual([]);
}, 40_000);

it('탈퇴 전에 보던 결과로 다시 뒤로 가도 새 목표를 저장하기 전에는 학습을 시작하지 않는다', async () => {
  window.history.pushState({}, '', '/result');
  await goFromHomeToSettings();
  await submitDeletion();
  await screen.findByText('삭제 요청을 접수했어요');
  await goBack();
  await expectOnboarding();
  await goBack();
  await expectOnboarding();
  expect(requests.filter((r) => r.startsWith('POST /v1/study/today'))).toEqual([]);

  await userEvent.click(screen.getByRole('radio', { name: /심화 3급/ }));
  await userEvent.click(screen.getByRole('button', { name: '바로 시작하기' }));
  await userEvent.click(await screen.findByRole('button', { name: '오늘 5문제 풀기' }));
  expect(await screen.findByText('MOCK 계정 2의 문제')).toBeTruthy();
  expect(requests.filter((r) => r.startsWith('POST /v1/study/today'))).toEqual([
    'POST /v1/study/today',
  ]);
}, 40_000);

it('뒤로 간 뒤 삭제가 거절되면 이전 계정과 목표를 유지하고 잠금을 푼다', async () => {
  let finish = (): void => undefined;
  deletionGate = new Promise((resolve) => {
    finish = resolve;
  });
  refuseDeletion = true;
  await goFromHomeToSettings();
  await submitDeletion();
  await goBack();
  await screen.findByText('삭제 요청을 처리하고 있어요');
  finish();
  expect((await screen.findByRole('alert')).textContent).toContain('삭제 요청');
  await userEvent.click(screen.getByRole('button', { name: '확인' }));
  await screen.findByRole('button', { name: '오늘 5문제 풀기' });
  expect(requests.filter((r) => r === 'POST /v1/auth/bootstrap')).toHaveLength(1);
  expect(requests.filter((r) => r === 'DELETE /v1/account')).toHaveLength(1);
  expect(document.body.textContent).toContain('목표 심화 2급');
}, 40_000);

it.each([
  ['network', true],
  ['network', false],
  ['invalid', true],
] as const)(
  '탈퇴 응답이 불명확하면(%s, 토큰 만료 %s) 예전 결과로 돌아가도 학습·삭제를 다시 보내지 않는다',
  async (lost, tokenExpired) => {
    lostResponse = lost;
    window.history.pushState({}, '', '/result');
    await goFromHomeToSettings();
    await submitDeletion();
    await screen.findByRole('alert');
    await goBack();
    expired = tokenExpired;
    await goBack();
    expect(screen.getByRole('alert').textContent).toContain('삭제 요청');
    expect(requests.filter((r) => r.startsWith('POST /v1/study/today'))).toEqual([]);
    expect(requests.filter((r) => r === 'POST /v1/auth/bootstrap')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: '확인' }));
    await expectOnboarding();
    await goBack();
    await expectOnboarding();
    expect(requests.filter((r) => r.startsWith('POST /v1/study/today'))).toEqual([]);
    expect(requests.filter((r) => r.startsWith('DELETE'))).toHaveLength(1);
    expect(requests.filter((r) => r.startsWith('PATCH'))).toEqual([]);
  },
  40_000,
);

it('탈퇴 전 목표 응답이 재가입 뒤 도착해도 옛 급수를 선택하거나 새 목표를 재조회하지 않는다', async () => {
  let finish!: () => void;
  goalResponse = new Promise<void>((resolve) => {
    finish = resolve;
  });
  open('/settings');
  await userEvent.click(await screen.findByRole('button', { name: '목표 변경하기' }));
  await userEvent.click(await screen.findByRole('radio', { name: /심화 3급/ }));
  await userEvent.click(screen.getByRole('button', { name: '목표 저장하기' }));
  await waitFor(() => expect(requests).toContain('PATCH /v1/profile/goal'));
  await goBack();
  await submitDeletion();
  await userEvent.click(await screen.findByRole('button', { name: '확인' }));
  await expectOnboarding();

  const grade = () => client.getQueryData<ExamsResponse>(['exams'])?.goal.targetGrade;
  const reads = () => requests.filter((r) => r === 'GET /v1/exams').length;
  const before = reads();
  expect(grade()).toBeNull();
  // 잘못된 캐시 덮어쓰기가 뒤이은 재조회 성공으로 가려지지 않게 한다.
  examsFailure = 'forbidden';
  await act(async () => {
    finish();
    await goalResponse;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(grade()).toBeNull();
  expect(reads()).toBe(before);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /심화 3급/ }).checked).toBe(false);
  expect(requests.filter((r) => r.startsWith('PATCH'))).toHaveLength(1);
}, 40_000);

it('탈퇴 응답보다 먼저 도착한 이전 학습의 401도 재인증하거나 재전송하지 않는다', async () => {
  let finishDelete!: () => void;
  deletionGate = new Promise<void>((resolve) => {
    finishDelete = resolve;
  });
  let finishStudy!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    finishStudy = resolve;
  });
  const server = globalThis.fetch;
  let attempts = 0;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if (input.endsWith('/v1/study/today') && ++attempts === 1) return delayed;
    return server(input, init);
  });
  open('/settings');
  await screen.findByText('심화 2급 목표');
  const previous = request('/v1/study/today', { method: 'POST' });
  await submitDeletion();
  await waitFor(() => expect(requests).toContain('DELETE /v1/account'));
  finishStudy(new Response(null, { status: 401 }));
  try {
    await expect(previous).rejects.toMatchObject({ status: 401 });
    expect(attempts).toBe(1);
    expect(requests.filter((r) => r === 'POST /v1/auth/bootstrap')).toHaveLength(1);
  } finally {
    finishDelete();
    await screen.findByText('삭제 요청을 접수했어요');
  }
}, 40_000);

it.each(['forbidden', 'malformed'] as const)(
  '탈퇴 확인 조회에 실패하면(%s) 이전 학습을 막고 조회 성공 후 기존 계정으로 돌아간다',
  async (failure) => {
    refuseDeletion = true;
    window.history.pushState({}, '', '/result');
    await goFromHomeToSettings();
    await submitDeletion();
    await screen.findByRole('alert');
    examsFailure = failure;
    await userEvent.click(screen.getByRole('button', { name: '확인' }));
    const retry = { name: /다시 시도|새로고침/ };
    await screen.findByRole('button', retry);
    await goBack();
    await goBack();
    expect(requests.some((r) => r.startsWith('POST /v1/study/today'))).toBe(false);
    examsFailure = null;
    await userEvent.click(await screen.findByRole('button', retry));
    await screen.findByRole('button', { name: '오늘 5문제 풀기' });
    expect(document.body.textContent).toContain('목표 심화 2급');
    expect(requests.filter((r) => r.startsWith('DELETE'))).toHaveLength(1);
    expect(requests.filter((r) => r === 'POST /v1/auth/bootstrap')).toHaveLength(1);
  },
  40_000,
);

it('계정 확인 뒤 탈퇴가 늦게 접수돼도 이전 결과 요청을 새 토큰으로 재전송하지 않는다', async () => {
  lostResponse = 'delayed';
  window.history.pushState({}, '', '/result');
  await goFromHomeToSettings();
  await submitDeletion();
  await screen.findByRole('alert');
  await userEvent.click(screen.getByRole('button', { name: '확인' }));
  await screen.findByRole('button', { name: '오늘 5문제 풀기' });
  expect(document.body.textContent).toContain('목표 심화 2급');

  // 첫 확인 GET까지는 원래 계정이 살아 있다. 그 뒤에야 매핑이 폐기된다.
  acceptLater();
  expired = true;
  await goBack();
  await goBack();
  await waitFor(() =>
    expect(requests.filter((r) => r === 'POST /v1/auth/bootstrap')).toHaveLength(2),
  );
  expect(requests.filter((r) => r.startsWith('POST /v1/study/today'))).toEqual([
    'POST /v1/study/today 401',
  ]);
  await expectOnboarding();
  expect(requests.filter((r) => r.startsWith('DELETE'))).toHaveLength(1);
}, 40_000);

it('탈퇴 확인 후 재시도한 삭제가 401이어도 재가입 계정으로 삭제 요청을 보내지 않는다', async () => {
  lostResponse = 'delayed';
  await goFromHomeToSettings();
  await submitDeletion();
  await screen.findByRole('alert');
  await userEvent.click(screen.getByRole('button', { name: '확인' }));
  await userEvent.click(await screen.findByRole('link', { name: '설정' }));
  await screen.findByText('심화 2급 목표');
  acceptLater();
  expired = true;
  lostResponse = null;
  await submitDeletion();
  await expectOnboarding();
  expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([
    'DELETE /v1/account',
    'DELETE /v1/account 401',
  ]);
  expect(requests.some((r) => r.startsWith('POST /v1/study/today'))).toBe(false);
}, 40_000);
