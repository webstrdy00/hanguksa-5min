import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PracticeStatus, SessionResponse } from '../api/types.ts';
import { practiceAction } from '../components/practice-action.ts';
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
      validCount: 5,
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
    daily: {
      started: true,
      carriedOver: false,
      completed: true,
      answeredCount: 5,
      validCount: 5,
      yesterdayClosed: false,
    },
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
    // 훅이 정한 503 재시도 횟수는 그대로 두고 간격만 없앤다.
    defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } },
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

  it('실패한 뒤 다시 시도를 누르면 요청을 다시 보낸다', async () => {
    let attempts = 0;
    routeFetch({
      'POST /v1/study/today': () => Response.json(makeSession(0, true)),
      'GET /v1/study/practice': () => Response.json(status()),
      'POST /v1/study/practice': () => {
        attempts += 1;
        return attempts === 1
          ? Response.json(
              { code: 'DEPENDENCY_UNAVAILABLE', message: 'MOCK', requestId: 'r', retryable: true },
              { status: 503 },
            )
          : Response.json(status({ startedRounds: 1, current: makeSession(1, false, false) }));
      },
    });
    renderAt('/result');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '5문제 더 풀기 (남은 2회)' }));
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));

    await screen.findByText('MOCK 문항 1-0');
    expect(attempts).toBe(2);
  });

  it('응답을 기다리다 다른 화면으로 옮기면 추가 연습으로 끌고 오지 않는다', async () => {
    let resolveStart!: (response: Response) => void;
    routeFetch({
      'POST /v1/study/today': () => Response.json(makeSession(0, true)),
      'GET /v1/study/practice': () => Response.json(status()),
      'POST /v1/study/practice': () =>
        new Promise<Response>((resolve) => {
          resolveStart = resolve;
        }),
    });
    renderAt('/result');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '5문제 더 풀기 (남은 2회)' }));
    await user.click(screen.getByRole('button', { name: '오답노트' }));
    await screen.findByText('MOCK 오답노트');

    resolveStart(
      Response.json(status({ startedRounds: 1, current: makeSession(1, false, false) })),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('MOCK 오답노트')).toBeTruthy();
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
    const calls = routeFetch({
      // 완료 직후 캐시만으로는 버튼이 열리지 않는다. 재조회한 현황의 스위치를 반영해야 한다.
      'GET /v1/study/practice': () =>
        Response.json(
          status({
            startedRounds: 1,
            current,
            enabled: current.session.completedAt != null,
            completedRounds: current.session.completedAt != null ? 1 : 0,
          }),
        ),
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
    // 진입 조회 한 번과 완료 후 갱신 한 번만 필요하다.
    expect(
      calls.filter((call) => call.method === 'GET' && call.path === '/v1/study/practice'),
    ).toHaveLength(2);
    // 공유는 오늘 학습 결과에만 둔다 (AGENTS §9 #22).
    expect(screen.queryByRole('button', { name: '친구에게 공유하기' })).toBeNull();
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

  /** 서버가 오늘 학습을 시작하기 전에 주는 현황 */
  function notStarted(overrides: Partial<PracticeStatus> = {}): PracticeStatus {
    return status({
      dailyCompleted: false,
      daily: {
        started: false,
        carriedOver: false,
        completed: false,
        answeredCount: 0,
        validCount: 0,
        yesterdayClosed: false,
      },
      ...overrides,
    });
  }

  it.each([
    ['changed', true],
    ['cancelled', true],
    ['scheduled', false],
  ])('목표 회차가 %s 이면 일정 변경 노출 지표 전송은 %s 다', async (examStatus, sent) => {
    routeFetch({
      'GET /v1/exams': () =>
        Response.json({
          ...exams,
          goal: {
            ...exams.goal,
            needsReselection: sent,
            exam: { ...exams.goal.exam, status: examStatus },
          },
        }),
      'GET /v1/progress': () => Response.json(progress),
      'GET /v1/corrections': () => Response.json({ corrections: [] }),
      'GET /v1/study/practice': () => Response.json(notStarted()),
    });
    renderAt('/');

    await screen.findByRole('button', { name: sent ? '목표 다시 고르기' : '오늘 5문제 풀기' });
    const events = analytics.log.mock.calls.filter(
      ([event]) => (event as { log_name: string }).log_name === 'schedule_changed',
    );
    expect(events).toEqual(
      sent
        ? [[{ log_name: 'schedule_changed', log_type: 'event', params: { status: examStatus } }]]
        : [],
    );
  });

  it('오늘 학습 전에는 오늘 5문제 풀기만 보여준다', async () => {
    homeRoutes(notStarted());
    renderAt('/');

    await screen.findByRole('button', { name: '오늘 5문제 풀기' });
    expect(screen.queryByRole('button', { name: /5문제 더 풀기/ })).toBeNull();
  });

  it('시험 당일에는 D-0 대신 응원 문구와 다음 회차 안내를 보여준다', async () => {
    routeFetch({
      'GET /v1/exams': () =>
        Response.json({
          ...exams,
          today: '2027-02-07',
          goal: {
            ...exams.goal,
            exam: { ...exams.goal.exam, dday: 0 },
          },
        }),
      'GET /v1/progress': () => Response.json(progress),
      'GET /v1/corrections': () => Response.json({ corrections: [] }),
      'GET /v1/study/practice': () => Response.json(notStarted()),
    });
    renderAt('/');

    await screen.findByRole('heading', { name: '오늘 시험이에요' });
    expect(screen.getByText('오늘 시험 잘 보고 오세요.')).toBeTruthy();
    expect(screen.getByRole('link', { name: '다음 회차 고르기' })).toBeTruthy();
    expect(screen.queryByText(/D-0/)).toBeNull();
  });

  it('오늘 학습을 마치면 완료 표시와 추가 연습·결과 보기를 보여준다', async () => {
    const calls = homeRoutes(status());
    renderAt('/');

    await screen.findByRole('button', { name: '5문제 더 풀기 (남은 2회)' });
    expect(calls.filter((call) => call.path === '/v1/study/practice')).toHaveLength(1);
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

  it('자정 유예창에 어제 추가 연습이 남아 있어도 오늘 학습을 완료로 표시하지 않는다', async () => {
    // 현황의 기준 날짜는 어제라 dailyCompleted 가 true 지만, 새 날 학습은 시작 전이다.
    homeRoutes(
      notStarted({ dailyCompleted: true, startedRounds: 1, current: makeSession(1, false, false) }),
    );
    renderAt('/');

    // 기본 시작 버튼은 현황이 오기 전에도 보인다. 어제 회차가 표시된 시점에 두 행동을 함께 확인한다.
    const resume = await screen.findByRole('button', { name: '추가 연습 이어서 풀기' });
    expect(screen.getByRole('button', { name: '오늘 5문제 풀기' })).toBeTruthy();
    expect(screen.queryByText('오늘 학습 완료')).toBeNull();
    expect(screen.queryByRole('button', { name: '오늘 결과 보기' })).toBeNull();
    // 01:00 까지는 어제 회차도 마칠 수 있으니 이어 푸는 길을 남긴다 (09 §1).
    await userEvent.setup().click(resume);
    await screen.findByText('MOCK 문항 1-0');
  });

  function dailyStatus(daily: Partial<PracticeStatus['daily']>): PracticeStatus {
    return status({
      dailyCompleted: false,
      daily: {
        started: true,
        carriedOver: false,
        completed: false,
        answeredCount: 0,
        validCount: 5,
        yesterdayClosed: false,
        ...daily,
      },
    });
  }

  it('일부만 푼 오늘 학습은 남은 문제 수로 이어 풀기를 보여준다', async () => {
    homeRoutes(dailyStatus({ answeredCount: 3 }));
    renderAt('/');

    const resume = await screen.findByRole('button', { name: '남은 2문제 이어서 풀기' });
    expect(screen.getByText(/5문제 중 3문제를 풀었어요/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '오늘 5문제 풀기' })).toBeNull();
    await userEvent.setup().click(resume);
    await screen.findByText('MOCK 오늘 학습');
  });

  it('시작만 하고 답하지 않았으면 그대로 오늘 5문제 풀기다', async () => {
    homeRoutes(dailyStatus({ answeredCount: 0 }));
    renderAt('/');

    await screen.findByRole('button', { name: '오늘 5문제 풀기' });
  });

  it('모두 답했지만 완료가 끊긴 오늘 학습은 결과 확인으로 보낸다', async () => {
    homeRoutes(dailyStatus({ answeredCount: 4, validCount: 4 }));
    renderAt('/');

    await screen.findByRole('button', { name: '오늘 결과 확인하기' });
    expect(screen.queryByRole('button', { name: /이어서 풀기/ })).toBeNull();
  });

  it('자정 유예창의 전날 세션은 어제 학습으로 이어 풀게 한다', async () => {
    // 전날 추가 연습 기록이 있어도 어제 세션을 마치는 것이 먼저다.
    homeRoutes({
      ...dailyStatus({ carriedOver: true, answeredCount: 3 }),
      dailyCompleted: true,
    });
    renderAt('/');

    await screen.findByRole('button', { name: '어제 남은 2문제 이어서 풀기' });
    expect(screen.getByRole('heading', { name: '어제의 5문제' })).toBeTruthy();
    expect(screen.getByText(/새벽 1시 전에 마치면 어제 학습으로 기록돼요/)).toBeTruthy();
    expect(screen.queryByText('오늘 학습 완료')).toBeNull();
  });

  const YESTERDAY_CLOSED = '어제 학습은 새벽 1시에 마감됐어요. 오늘 5문제로 다시 이어가요.';

  it('01:00 이 지나 어제 학습을 못 마쳤으면 마감을 알리고 오늘 5문제로 이끜다 (§9 #21)', async () => {
    homeRoutes(dailyStatus({ started: false, validCount: 0, yesterdayClosed: true }));
    renderAt('/');

    await screen.findByText(YESTERDAY_CLOSED);
    expect(screen.getByRole('button', { name: '오늘 5문제 풀기' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '오늘의 5문제' })).toBeTruthy();
    expect(screen.queryByText(/새벽 1시 전에 마치면/)).toBeNull();
  });

  it('오늘 학습을 마치면 어제 마감 안내를 더 보여 주지 않는다', async () => {
    homeRoutes(
      status({
        daily: {
          started: true,
          carriedOver: false,
          completed: true,
          answeredCount: 5,
          validCount: 5,
          yesterdayClosed: true,
        },
      }),
    );
    renderAt('/');

    await screen.findByText('오늘 학습 완료');
    expect(screen.queryByText(YESTERDAY_CLOSED)).toBeNull();
  });

  it.each([
    ['있음', true, '지금 고를 수 있는 회차가 있어요.'],
    ['없음', false, '공식 일정이 올라오면 고를 수 있어요.'],
  ] as const)(
    '회차를 나중에 고르기로 했으면(고를 회차 %s) D-day 없이 오늘 5문제를 푼다 (§9 #20)',
    async (_, selectable, message) => {
      routeFetch({
        'GET /v1/exams': () =>
          Response.json({
            today: '2026-12-13',
            exams: [{ ...exams.goal.exam, selectable }],
            goal: { targetGrade: 3, needsReselection: false, exam: null },
          }),
        'GET /v1/progress': () => Response.json(progress),
        'GET /v1/corrections': () => Response.json({ corrections: [] }),
        'GET /v1/study/practice': () => Response.json(notStarted()),
      });
      renderAt('/');

      await screen.findByRole('heading', { name: '시험 회차는 아직 안 정했어요' });
      expect(screen.getByText('목표 심화 3급')).toBeTruthy();
      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByText(/^D-/)).toBeNull();
      expect(screen.queryByRole('button', { name: '목표 다시 고르기' })).toBeNull();
      expect(screen.queryByRole('link', { name: '목표 회차 고르기' }) != null).toBe(selectable);

      await userEvent.setup().click(screen.getByRole('button', { name: '오늘 5문제 풀기' }));
      await screen.findByText('MOCK 오늘 학습');
    },
  );

  it.each([
    ['있음', true, '시험이 끝났거나 일정이 바뀌었어요.'],
    ['없음', false, /다음 공식 일정은 아직 올라오지 않았어요/],
  ] as const)(
    '목표 회차를 다시 골라야 해도(고를 회차 %s) 오답노트·학습현황·설정으로 갈 수 있다',
    async (_, selectable, message) => {
      routeFetch({
        'GET /v1/exams': () =>
          Response.json({
            today: '2026-12-13',
            exams: [
              {
                id: 'MOCK-next',
                type: 'advanced',
                round: 83,
                examDate: '2027-05-01',
                status: 'scheduled',
                dday: 139,
                selectable,
              },
            ],
            goal: {
              targetGrade: 2,
              needsReselection: true,
              exam: {
                id: 'MOCK-old',
                type: 'advanced',
                round: 81,
                examDate: '2026-11-28',
                status: 'scheduled',
                dday: -15,
                selectable: false,
              },
            },
          }),
        'GET /v1/progress': () => Response.json(progress),
        'GET /v1/corrections': () => Response.json({ corrections: [] }),
        'GET /v1/study/practice': () => Response.json(notStarted()),
      });
      renderAt('/');

      await screen.findByRole('button', { name: '목표 다시 고르기' });
      expect(screen.getByText(message)).toBeTruthy();
      for (const name of ['오답노트', '학습현황', '설정']) {
        expect(screen.getByRole('link', { name })).toBeTruthy();
      }
      // 회차를 고르기 전에는 학습 시작 버튼을 두지 않는다(온보딩 P0 유지).
      expect(screen.queryByRole('button', { name: '오늘 5문제 풀기' })).toBeNull();
      await userEvent.setup().click(screen.getByRole('link', { name: '오답노트' }));
      await screen.findByText('MOCK 오답노트');
    },
  );

  it.each([
    [1, false],
    [2, false],
    [3, true],
  ] as const)(
    '목표 심화 %i급이면 9급 공채 안내 표시 여부는 %s 이다',
    async (targetGrade, shown) => {
      routeFetch({
        'GET /v1/exams': () => Response.json({ ...exams, goal: { ...exams.goal, targetGrade } }),
        'GET /v1/progress': () => Response.json(progress),
        'GET /v1/corrections': () => Response.json({ corrections: [] }),
        'GET /v1/study/practice': () => Response.json(notStarted()),
      });
      renderAt('/');

      await screen.findByRole('button', { name: '오늘 5문제 풀기' });
      expect(screen.queryByRole('heading', { name: '9급 공채를 준비하고 있다면' }) != null).toBe(
        shown,
      );
      expect(screen.queryByRole('button', { name: '공식 사이트에서 접수 일정 보기' }) != null).toBe(
        shown,
      );
    },
  );

  it('목표 회차를 다시 골라야 하면 3급 목표여도 9급 공채 안내를 보여 주지 않는다', async () => {
    const calls = routeFetch({
      'GET /v1/exams': () =>
        Response.json({
          ...exams,
          goal: {
            targetGrade: 3,
            needsReselection: true,
            exam: { ...exams.goal.exam, dday: -1, selectable: false },
          },
        }),
      'GET /v1/progress': () => Response.json(progress),
      'GET /v1/corrections': () => Response.json({ corrections: [] }),
      'GET /v1/study/practice': () => Response.json(notStarted()),
    });
    renderAt('/');

    await screen.findByRole('button', { name: '목표 다시 고르기' });
    expect(calls.map((call) => call.path)).toEqual(['/v1/exams']);
    expect(screen.queryByRole('heading', { name: '9급 공채를 준비하고 있다면' })).toBeNull();
  });

  it('일정 조회가 실패하면 일정 없음과 구분해 알리고 기록·설정 링크는 남긴다', async () => {
    let examsFail = true;
    const calls = routeFetch({
      'GET /v1/exams': () =>
        examsFail
          ? Response.json(
              {
                code: 'DEPENDENCY_UNAVAILABLE',
                message: 'MOCK 일시 장애',
                requestId: 'r',
                retryable: true,
              },
              { status: 503 },
            )
          : Response.json(exams),
      'GET /v1/progress': () => Response.json(progress),
      'GET /v1/corrections': () => Response.json({ corrections: [] }),
      'GET /v1/study/practice': () => Response.json(notStarted()),
    });
    renderAt('/');

    await screen.findByRole('heading', { name: '시험 일정을 불러오지 못했어요' });
    expect(screen.queryByText(/다음 공식 일정은 아직 올라오지 않았어요/)).toBeNull();
    for (const name of ['오답노트', '학습현황', '설정']) {
      expect(screen.getByRole('link', { name })).toBeTruthy();
    }
    // 목표를 확인하지 못했으니 학습 시작·목표 변경 버튼은 없다.
    expect(screen.queryByRole('button', { name: '오늘 5문제 풀기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '목표 다시 고르기' })).toBeNull();

    expect(calls.filter((call) => call.path !== '/v1/exams')).toHaveLength(0);
    examsFail = false;
    await userEvent.setup().click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('button', { name: '오늘 5문제 풀기' });
    expect(screen.queryByText('시험 일정을 불러오지 못했어요')).toBeNull();
    await waitFor(() =>
      expect(
        calls
          .filter((call) => call.path !== '/v1/exams')
          .map((call) => call.path)
          .sort(),
      ).toEqual(['/v1/corrections', '/v1/progress', '/v1/study/practice']),
    );
  });
});

describe('자정을 넘긴 결과 화면', () => {
  function completeResponse(session: SessionResponse, score: number) {
    return {
      session: {
        id: session.session.id,
        studyDate: session.session.studyDate,
        practiceRound: session.session.practiceRound,
        score,
        completedAt: '2026-12-13T15:30:00Z',
      },
      streak: { days: 4, lastStreakDate: '2026-12-13' },
      validCount: 5,
      alreadyCompleted: false,
    };
  }

  it('완료 후 오늘 세션 조회가 새 날 세션을 돌려줘도 마친 결과를 계속 보여준다', async () => {
    const yesterday = makeSession(0, false);
    let completed = false;
    routeFetch({
      // 완료 뒤에는 서버의 "오늘"이 바뀌어 아직 안 푼 새 세션이 온다.
      'POST /v1/study/today': () =>
        Response.json(
          completed
            ? {
                ...makeSession(0, false, false),
                session: {
                  ...makeSession(0, false).session,
                  id: 'MOCK-next-day',
                  studyDate: '2026-12-14',
                },
              }
            : yesterday,
        ),
      'GET /v1/study/practice': () =>
        Response.json(status({ studyDate: '2026-12-14', dailyCompleted: false })),
      [`POST /v1/sessions/${yesterday.session.id}/complete`]: () => {
        completed = true;
        return Response.json(completeResponse(yesterday, 3));
      },
    });
    renderAt('/result');

    await screen.findByText('연속 학습 4일째');
    // 완료 뒤 재조회가 끝나도 "아직 풀지 않은 문제" 화면으로 바뀌지 않는다.
    await waitFor(() => expect(completed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('오늘의 결과')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.queryByText('아직 풀지 않은 문제가 있어요')).toBeNull();
  });

  it('추가 연습 완료 후 현황이 새 날로 바뀌어도 회차 결과를 계속 보여준다', async () => {
    const round = makeSession(1, false);
    let completed = false;
    routeFetch({
      'GET /v1/study/practice': () =>
        Response.json(
          completed
            ? status({ studyDate: '2026-12-14', dailyCompleted: false })
            : status({ startedRounds: 1, current: round }),
        ),
      [`POST /v1/sessions/${round.session.id}/complete`]: () => {
        completed = true;
        return Response.json(completeResponse(round, 3));
      },
    });
    renderAt('/practice/result');

    await screen.findByText('추가 연습 1회 결과');
    await waitFor(() => expect(completed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('추가 연습 1회 결과')).toBeTruthy();
    expect(screen.queryByText('진행 중인 추가 연습이 없어요')).toBeNull();
  });
});
