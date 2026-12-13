import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PracticeStatus, SessionResponse } from '../api/types.ts';
import { practiceAction } from '../components/ExtraPracticeCta.tsx';
import { HomeScreen } from './HomeScreen.tsx';
import { ResultScreen } from './ResultScreen.tsx';
import { StudyScreen } from './StudyScreen.tsx';

const { analytics } = vi.hoisted(() => ({
  analytics: { log: vi.fn(), screen: vi.fn(), click: vi.fn(), impression: vi.fn() },
}));
vi.mock('@apps-in-toss/web-framework', () => ({ Analytics: analytics }));

/**
 * 추가 연습 화면 흐름 (AGENTS.md §9 #19).
 *
 * - 회차는 버튼을 눌렀을 때만 POST 로 연다. 화면 진입·조회로는 만들지 않는다.
 * - 추가 연습 완료는 complete_extra_practice 만 보내고 대표 전환·streak 를 표시하지 않는다.
 * - 오늘 학습을 마친 홈은 "오늘 5문제 풀기" 대신 결과와 추가 연습을 보여준다.
 */

function makeSession(round: number, completed: boolean, answered = true): SessionResponse {
  return {
    session: {
      id: `MOCK-session-${round}`,
      studyDate: '2026-12-13',
      practiceRound: round,
      completedAt: completed ? '2026-12-13T10:00:00Z' : null,
      score: completed ? 3 : null,
      createdAt: '2026-12-13T09:00:00Z',
    },
    items: Array.from({ length: 5 }, (_, index) => ({
      slotIndex: index,
      slotSource: index === 0 ? 'weak' : 'new',
      questionRevisionId: `MOCK-rev-${round}-${index}`,
      era: 'goryeo',
      topic: 'politics',
      difficulty: 2,
      prompt: `MOCK 문항 ${round}-${index}`,
      choices: ['가', '나', '다', '라', '마'],
      voided: false,
      answered,
      ...(answered
        ? {
            selectedIndex: index < 2 ? 1 : 0,
            correctIndex: 0,
            isCorrect: index >= 2,
            explanation: 'MOCK 해설',
          }
        : {}),
    })),
  };
}

function status(overrides: Partial<PracticeStatus> = {}): PracticeStatus {
  return {
    enabled: true,
    studyDate: '2026-12-13',
    dailyCompleted: true,
    maxRounds: 2,
    startedRounds: 0,
    completedRounds: 0,
    current: null,
    ...overrides,
  };
}

interface Call {
  method: string;
  path: string;
}

/** 경로별 응답을 정하고 호출 기록을 남긴다. */
function routeFetch(routes: Record<string, () => Response | Promise<Response>>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    calls.push({ method, path: url.pathname });
    const handler = routes[`${method} ${url.pathname}`];
    if (handler == null) {
      return Promise.resolve(
        Response.json(
          { code: 'NOT_FOUND', message: 'MOCK 없음', requestId: 'r', retryable: false },
          { status: 404 },
        ),
      );
    }
    return Promise.resolve(handler());
  });
  return calls;
}

function renderAt(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<HomeScreen />} />
          <Route path="/result" element={<ResultScreen />} />
          <Route path="/study" element={<p>MOCK 오늘 학습</p>} />
          <Route path="/practice" element={<StudyScreen kind="practice" />} />
          <Route path="/practice/result" element={<ResultScreen kind="practice" />} />
          <Route path="/wrong-notes" element={<p>MOCK 오답노트</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  for (const fn of Object.values(analytics)) fn.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('practiceAction', () => {
  it('kill switch 가 꺼졌거나 오늘 학습 전이면 버튼을 숨긴다', () => {
    expect(practiceAction(undefined)).toEqual({ type: 'none' });
    expect(practiceAction(status({ enabled: false }))).toEqual({ type: 'none' });
    expect(practiceAction(status({ dailyCompleted: false }))).toEqual({ type: 'none' });
  });

  it('진행 중인 회차는 새로 열지 않고 이어서 풀게 한다', () => {
    expect(
      practiceAction(status({ startedRounds: 2, current: makeSession(2, false, false) })),
    ).toEqual({ type: 'resume', round: 2 });
  });

  it('남은 횟수를 세고, 다 쓰면 숨긴다', () => {
    expect(practiceAction(status())).toEqual({ type: 'start', round: 1, remaining: 2 });
    expect(
      practiceAction(
        status({ startedRounds: 1, completedRounds: 1, current: makeSession(1, true) }),
      ),
    ).toEqual({ type: 'start', round: 2, remaining: 1 });
    expect(
      practiceAction(
        status({ startedRounds: 2, completedRounds: 2, current: makeSession(2, true) }),
      ),
    ).toEqual({ type: 'none' });
  });
});

describe('오늘 결과에서 추가 연습 시작', () => {
  it('버튼을 눌렀을 때만 회차를 한 번 열고 추가 연습 화면으로 이동한다', async () => {
    let resolveStart!: (response: Response) => void;
    const calls = routeFetch({
      'POST /v1/study/today': () => Response.json(makeSession(0, true)),
      'GET /v1/study/practice': () => Response.json(status()),
      'POST /v1/study/practice': () =>
        new Promise<Response>((resolve) => {
          resolveStart = resolve;
        }),
    });
    renderAt('/result');

    const button = await screen.findByRole('button', { name: '5문제 더 풀기 (남은 2회)' });
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === '/v1/study/practice'),
    ).toHaveLength(0);
    // 추가 연습이 주 행동일 때 홈 버튼은 보조 버튼이다.
    expect(screen.getByRole('button', { name: '홈으로' })).toBeTruthy();

    const user = userEvent.setup();
    await user.click(button);
    const pending = await screen.findByRole('button', { name: '추가 연습을 준비하고 있어요' });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    await user.click(pending);

    resolveStart(
      Response.json(status({ startedRounds: 1, current: makeSession(1, false, false) })),
    );

    await screen.findByText('MOCK 문항 1-0');
    expect(screen.getByText(/추가 연습 1회/)).toBeTruthy();
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === '/v1/study/practice'),
    ).toHaveLength(1);
    expect(analytics.click).toHaveBeenCalledWith({
      log_name: 'click_start_extra_practice',
      round: '1',
    });
  });

  it('횟수 소진 409 를 받으면 화면에 남는 안내를 보여주고 버튼을 거둔다', async () => {
    let practice = status({ startedRounds: 1, completedRounds: 1, current: makeSession(1, true) });
    routeFetch({
      'POST /v1/study/today': () => Response.json(makeSession(0, true)),
      'GET /v1/study/practice': () => Response.json(practice),
      'POST /v1/study/practice': () => {
        practice = status({ startedRounds: 2, completedRounds: 2, current: makeSession(2, true) });
        return Response.json(
          {
            code: 'STATE_CONFLICT',
            message: '오늘 추가 연습을 모두 마쳤어요. 내일 다시 만나요.',
            requestId: 'r',
            retryable: false,
          },
          { status: 409 },
        );
      },
    });
    renderAt('/result');

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: '5문제 더 풀기 (남은 1회)' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      '오늘 추가 연습을 모두 마쳤어요',
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: /5문제 더 풀기/ })).toBeNull());
  });
});

describe('추가 연습 화면', () => {
  it('진행 중인 회차가 없으면 회차를 만들지 않고 안내만 한다', async () => {
    const calls = routeFetch({ 'GET /v1/study/practice': () => Response.json(status()) });
    renderAt('/practice');

    await screen.findByText('진행 중인 추가 연습이 없어요');
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('완료하면 추가 연습 지표만 보내고 streak 를 표시하지 않는다', async () => {
    let current = makeSession(1, false);
    routeFetch({
      'GET /v1/study/practice': () => Response.json(status({ startedRounds: 1, current })),
      'POST /v1/sessions/MOCK-session-1/complete': () => {
        current = makeSession(1, true);
        return Response.json({
          session: {
            id: current.session.id,
            studyDate: '2026-12-13',
            practiceRound: 1,
            score: 3,
            completedAt: '2026-12-13T10:00:00Z',
          },
          streak: { days: 4, lastStreakDate: '2026-12-13' },
          validCount: 5,
          alreadyCompleted: false,
        });
      },
    });
    renderAt('/practice/result');

    await screen.findByText('추가 연습 1회 결과');
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.queryByText(/연속 학습/)).toBeNull();
    await screen.findByRole('button', { name: '5문제 더 풀기 (남은 1회)' });
    await waitFor(() =>
      expect(analytics.log).toHaveBeenCalledWith({
        log_name: 'complete_extra_practice',
        log_type: 'event',
        params: { round: '1', score: '3', valid_count: '5' },
      }),
    );
    expect(analytics.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ log_name: 'complete_daily_study' }),
    );
  });
});

describe('홈', () => {
  const exams = {
    today: '2026-12-13',
    exams: [],
    goal: {
      targetGrade: 2,
      needsReselection: false,
      exam: {
        id: 'MOCK-exam',
        type: 'advanced',
        round: 82,
        examDate: '2027-02-07',
        status: 'scheduled',
        dday: 56,
        selectable: true,
      },
    },
  };
  const progress = {
    eras: [],
    summary: { totalSeen: 0, totalCorrect: 0, accuracyPercent: null, weakEras: [] },
    streak: { days: 1, lastStreakDate: '2026-12-13' },
    recentDays: [],
  };

  function homeRoutes(practice: PracticeStatus) {
    return routeFetch({
      'GET /v1/exams': () => Response.json(exams),
      'GET /v1/progress': () => Response.json(progress),
      'GET /v1/corrections': () => Response.json({ corrections: [] }),
      'GET /v1/study/practice': () => Response.json(practice),
    });
  }

  it('오늘 학습 전에는 오늘 5문제 풀기만 보여준다', async () => {
    homeRoutes(status({ dailyCompleted: false }));
    renderAt('/');

    await screen.findByRole('button', { name: '오늘 5문제 풀기' });
    expect(screen.queryByRole('button', { name: /5문제 더 풀기/ })).toBeNull();
  });

  it('오늘 학습을 마치면 완료 표시와 추가 연습·결과 보기를 보여준다', async () => {
    homeRoutes(status());
    renderAt('/');

    await screen.findByRole('button', { name: '5문제 더 풀기 (남은 2회)' });
    expect(screen.getByText('오늘 학습 완료')).toBeTruthy();
    expect(screen.getByRole('button', { name: '오늘 결과 보기' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '오늘 5문제 풀기' })).toBeNull();
  });

  it('진행 중인 추가 연습은 이어서 풀기로 안내한다', async () => {
    homeRoutes(status({ startedRounds: 1, current: makeSession(1, false, false) }));
    renderAt('/');

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: '추가 연습 이어서 풀기' }));

    await screen.findByText('MOCK 문항 1-0');
  });
});
