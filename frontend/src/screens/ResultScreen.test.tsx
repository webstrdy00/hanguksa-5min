import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { queryKeys } from '../api/hooks.ts';
import type { CompleteResponse, SessionResponse } from '../api/types.ts';
import { ResultScreen } from './ResultScreen.tsx';

const { analytics, share, notification } = vi.hoisted(() => ({
  analytics: { log: vi.fn(), screen: vi.fn(), click: vi.fn() },
  share: { createLink: vi.fn(), sendMessage: vi.fn() },
  notification: { requestAgreement: Object.assign(vi.fn(), { isSupported: () => true }) },
}));
vi.mock('@apps-in-toss/web-framework', () => ({
  Analytics: analytics,
  Share: share,
  Notification: notification,
}));

function makeSession(completed = false): SessionResponse {
  return {
    session: {
      id: 'MOCK-session',
      studyDate: '2026-09-06',
      practiceRound: 0,
      completedAt: completed ? '2026-09-06T10:00:00Z' : null,
      score: completed ? 4 : null,
      validCount: 5,
      createdAt: '2026-09-06T09:00:00Z',
    },
    items: Array.from({ length: 5 }, (_, index) => ({
      slotIndex: index,
      slotSource: 'new',
      questionRevisionId: `MOCK-rev-${index}`,
      era: 'goryeo',
      topic: 'politics',
      difficulty: 2,
      prompt: `MOCK 문항 ${index}`,
      choices: ['가', '나', '다', '라', '마'],
      voided: false,
      answered: true,
      selectedIndex: index === 0 ? 1 : 0,
      correctIndex: 0,
      isCorrect: index !== 0,
      explanation: 'MOCK 해설',
    })),
  };
}

function makeComplete(alreadyCompleted = false): CompleteResponse {
  return {
    session: {
      id: 'MOCK-session',
      studyDate: '2026-09-06',
      practiceRound: 0,
      score: 4,
      completedAt: '2026-09-06T10:00:00Z',
    },
    streak: { days: 3, lastStreakDate: '2026-09-06' },
    validCount: 5,
    alreadyCompleted,
  };
}

function renderScreen(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const view = render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/result']}>
          <Routes>
            <Route path="/result" element={<ResultScreen />} />
            <Route path="/study" element={<p>MOCK 이어서 학습</p>} />
            <Route path="/wrong-notes" element={<WrongNotesProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
  return { ...view, client };
}

function WrongNotesProbe(): JSX.Element {
  const location = useLocation();
  return <p>MOCK 오답노트 {location.search}</p>;
}

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  // 로컬 .env 에 기대지 않는다. 알림 단추를 볼 테스트만 코드를 넣는다.
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', '');
  analytics.log.mockReset().mockResolvedValue(undefined);
  analytics.screen.mockReset().mockResolvedValue(undefined);
  analytics.click.mockReset().mockResolvedValue(undefined);
  share.createLink.mockReset().mockResolvedValue('https://toss.im/_m/MOCK');
  share.sendMessage.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('결과 진입 시 완료를 한 번 요청하고 서버 점수와 연속일을 표시한다', async () => {
  const state = makeSession();
  let requests = 0;
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    requests++;
    state.session = makeSession(true).session;
    return Promise.resolve(
      Response.json({
        session: state.session,
        streak: { days: 3, lastStreakDate: '2026-09-06' },
        validCount: 5,
        alreadyCompleted: false,
      }),
    );
  });
  const view = renderScreen();
  await screen.findByText('연속 학습 3일째');
  expect(screen.getByText('4')).toBeTruthy();
  expect(screen.getByText('/ 5')).toBeTruthy();
  expect(requests).toBe(1);
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(1));
  expect(analytics.log).toHaveBeenCalledWith({
    log_name: 'complete_daily_study',
    log_type: 'event',
    params: { score: '4', valid_count: '5', streak_days: '3' },
  });

  await act(async () => {
    await view.client.refetchQueries({ queryKey: queryKeys.session });
  });
  view.unmount();
  renderScreen(view.client);
  await screen.findByText('오늘의 결과');
  expect(requests).toBe(1);
  expect(analytics.log).toHaveBeenCalledTimes(1);
});

it('이미 완료한 결과에 재진입해도 완료를 다시 요청하지 않는다', async () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    calls.push(String(input));
    if (String(input).includes('/v1/progress')) {
      return Promise.resolve(
        Response.json({
          eras: [],
          summary: { totalSeen: 5, totalCorrect: 4, accuracyPercent: 80, weakEras: [] },
          streak: { days: 3, lastStreakDate: '2026-09-06' },
          recentDays: [],
        }),
      );
    }
    return Promise.resolve(Response.json(makeSession(true)));
  });
  renderScreen();
  await screen.findByText('오늘의 결과');
  expect(screen.getByText('4')).toBeTruthy();
  expect(await screen.findByText('연속 학습 3일째')).toBeTruthy();
  expect(calls.filter((url) => url.includes('/complete'))).toHaveLength(0);
  await waitFor(() =>
    expect(analytics.log).toHaveBeenCalledExactlyOnceWith({
      log_name: 'complete_daily_study',
      log_type: 'event',
      params: { score: '4', valid_count: '5' },
    }),
  );
});

it('오답이 복습 슬롯보다 많아도 모두 내일 출제된다고 약속하지 않는다', async () => {
  const state = makeSession(true);
  state.session.score = 0;
  state.items = state.items.map((item) => ({ ...item, selectedIndex: 1, isCorrect: false }));
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(state)));
  renderScreen();
  await screen.findByText(/5개를 틀렸어요/);
  expect(screen.getByText(/복습 일정에 따라 일부씩 다시 나와요/)).toBeTruthy();
  expect(screen.queryByText(/내일 복습 문제로 다시 만나요/)).toBeNull();
});

it('틀린 시대마다 그 시대 오답노트로 가는 선택지를 주고 제외 문항 시대는 빼다', async () => {
  const state = makeSession(true);
  state.session.score = 2;
  state.session.validCount = 4;
  const eras = ['goryeo', 'modern', 'goryeo', 'ancient', 'joseon_early'];
  state.items = state.items.map((item, index) => ({
    ...item,
    era: eras[index] ?? 'goryeo',
    // 0·1번(고려·현대) 오답, 3번(고대)은 오답이지만 제외, 나머지는 정답
    isCorrect: index >= 2 && index !== 3,
    voided: index === 3,
  }));
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(state)));
  renderScreen();

  const list = await screen.findByRole('list', { name: '시대별 오답 보기' });
  expect([...list.querySelectorAll('a')].map((link) => link.textContent)).toEqual([
    '고려 오답 보기',
    '현대 오답 보기',
  ]);
  await userEvent.click(screen.getByRole('link', { name: '현대 오답 보기' }));
  expect(await screen.findByText('MOCK 오답노트 ?era=modern')).toBeTruthy();
});

it('모두 맞혀도 다음 날 신규 문항만 출제된다고 약속하지 않는다', async () => {
  const state = makeSession(true);
  state.session.score = 5;
  state.items = state.items.map((item) => ({ ...item, selectedIndex: 0, isCorrect: true }));
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(state)));
  renderScreen();
  await screen.findByText(/오늘은 모두 맞혔어요/);
  expect(screen.getByText(/복습 일정과 학습 기록에 맞춰 5문제를 준비해요/)).toBeTruthy();
  expect(screen.queryByRole('list', { name: '시대별 오답 보기' })).toBeNull();
  expect(screen.queryByText(/내일은 새로운 문제로/)).toBeNull();
});

it('일부 문항이 제외되면 유효 문항에 한해서만 모두 정답이라고 안내한다', async () => {
  const state = makeSession(true);
  // 서버는 void 를 뺀 같은 기준으로 점수와 분모를 함께 내려준다.
  state.session.score = 4;
  state.session.validCount = 4;
  state.items = state.items.map((item, index) => ({
    ...item,
    voided: index === 0,
    selectedIndex: index === 0 ? 1 : 0,
    isCorrect: index !== 0,
  }));
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(state)));
  renderScreen();
  await screen.findByText(/채점에 포함된 문항은 모두 맞혔어요/);
  const score = screen.getByText('/ 4').parentElement;
  // 제외된 문항은 도표의 분모에도 포함하지 않는다.
  const arc = score?.querySelector('svg[aria-hidden="true"] circle[pathLength]');
  expect(arc?.getAttribute('pathLength')).toBe('4');
  expect(arc?.getAttribute('stroke-dasharray')).toBe('4 4');
  expect(screen.queryByText(/오늘은 모두 맞혔어요/)).toBeNull();
});

it('모든 문항이 제외되면 학습 완료를 유지하되 모두 정답이라고 안내하지 않는다', async () => {
  const state = makeSession(true);
  state.session.score = 0;
  state.session.validCount = 0;
  state.items = state.items.map((item) => ({ ...item, voided: true }));
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(state)));
  renderScreen();
  await screen.findByText(/오늘 학습을 마쳤어요/);
  // 0/0 같은 점수 대신 채점 대상이 없다고 알린다.
  expect(screen.getByText('채점 대상 없음')).toBeTruthy();
  expect(screen.queryByText('/ 0')).toBeNull();
  expect(document.querySelector('circle[pathLength]')).toBeNull();
  expect(screen.getByText(/학습 완료와 연속 학습일은 그대로예요/)).toBeTruthy();
  expect(screen.queryByText(/모두 맞혔어요/)).toBeNull();
});

it('완료 저장 실패를 표시하고 재시도하면 서버 결과로 회복한다', async () => {
  let requests = 0;
  const state = makeSession();
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    requests++;
    if (requests === 1) return Promise.reject(new Error('MOCK offline'));
    state.session = makeSession(true).session;
    return Promise.resolve(
      Response.json({
        session: state.session,
        streak: { days: 1, lastStreakDate: '2026-09-06' },
        validCount: 5,
        alreadyCompleted: false,
      }),
    );
  });
  renderScreen();
  await screen.findByRole('alert');
  expect(screen.queryByText('오늘의 결과')).toBeNull();
  expect(analytics.log).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByText('연속 학습 1일째');
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(requests).toBe(2);
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(1));
});

it('완료 저장 후 응답 유실은 권위 있는 재조회로 복구하며 완료 POST를 다시 보내지 않는다', async () => {
  const state = makeSession();
  let requests = 0;
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    requests++;
    state.session = makeSession(true).session;
    return Promise.reject(new Error('MOCK response lost after commit'));
  });
  const view = renderScreen();
  await screen.findByRole('alert');
  expect(analytics.log).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByText('오늘의 결과');
  await waitFor(() =>
    expect(analytics.log).toHaveBeenCalledExactlyOnceWith({
      log_name: 'complete_daily_study',
      log_type: 'event',
      params: { score: '4', valid_count: '5' },
    }),
  );
  expect(requests).toBe(1);
  expect(screen.queryByRole('alert')).toBeNull();

  view.unmount();
  renderScreen(view.client);
  await screen.findByText('오늘의 결과');
  expect(analytics.log).toHaveBeenCalledTimes(1);
  expect(requests).toBe(1);
});

it('완료 POST의 alreadyCompleted 응답도 문서에서 미전달한 전환을 복구한다', async () => {
  const state = makeSession();
  let requests = 0;
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    requests++;
    state.session = makeSession(true).session;
    return Promise.resolve(Response.json(makeComplete(true)));
  });
  renderScreen();
  await screen.findByText('연속 학습 3일째');
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(1));
  expect(requests).toBe(1);
});

it('SDK reject가 학습 결과를 막지 않고 같은 완료를 재조회하면 재시도한다', async () => {
  const state = makeSession();
  let rejectSdk!: (reason: Error) => void;
  analytics.log.mockReturnValueOnce(
    new Promise<void>((_, reject) => {
      rejectSdk = reject;
    }),
  );
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    state.session = makeSession(true).session;
    return Promise.resolve(Response.json(makeComplete()));
  });
  const view = renderScreen();
  await screen.findByText('연속 학습 3일째');
  await waitFor(() =>
    expect(
      view.client.getQueryData<SessionResponse>(queryKeys.session)?.session.completedAt,
    ).not.toBeNull(),
  );
  expect(analytics.log).toHaveBeenCalledTimes(1);
  await act(async () => {
    rejectSdk(new Error('MOCK SDK rejected'));
  });
  expect(screen.getByText('오늘의 결과')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(analytics.log).toHaveBeenCalledTimes(1);

  await act(async () => {
    await view.client.refetchQueries({ queryKey: queryKeys.session });
  });
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(2));
  view.unmount();
  renderScreen(view.client);
  await screen.findByText('오늘의 결과');
  expect(analytics.log).toHaveBeenCalledTimes(2);
});

it('SDK reject 후 화면 재방문에서도 전환을 복구한다', async () => {
  const state = makeSession(true);
  analytics.log.mockRejectedValueOnce(new Error('MOCK SDK rejected'));
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(state)));
  const view = renderScreen();
  await screen.findByText('오늘의 결과');
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(1));
  view.unmount();
  renderScreen(view.client);
  await screen.findByText('오늘의 결과');
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(2));
});

it('완료 응답 전에 이탈해도 mutateAsync 전달은 살아 있고 재방문에서 중복하지 않는다', async () => {
  const state = makeSession();
  let requests = 0;
  let deliver!: (response: Response) => void;
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    requests++;
    state.session = makeSession(true).session;
    return new Promise<Response>((resolve) => {
      deliver = resolve;
    });
  });
  const view = renderScreen();
  await waitFor(() => expect(requests).toBe(1));
  view.unmount();
  await act(async () => {
    deliver(Response.json(makeComplete()));
  });
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(1));
  expect(view.client.getQueryData<SessionResponse>(queryKeys.session)?.session).toEqual({
    ...makeSession().session,
    ...makeComplete().session,
  });

  renderScreen(view.client);
  await screen.findByText('오늘의 결과');
  expect(requests).toBe(1);
  expect(analytics.log).toHaveBeenCalledTimes(1);
});

it('다른 계정 세션으로 교체된 QueryClient에는 늦은 완료 응답을 전달하지 않는다', async () => {
  let state = makeSession();
  let requests = 0;
  let deliver!: (response: Response) => void;
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    requests++;
    return new Promise<Response>((resolve) => {
      deliver = resolve;
    });
  });
  const view = renderScreen();
  await waitFor(() => expect(requests).toBe(1));
  view.unmount();
  state = makeSession(true);
  state.session.id = 'MOCK-new-account-session';
  view.client.setQueryData(queryKeys.session, state);
  await act(async () => {
    deliver(Response.json(makeComplete()));
  });
  await waitFor(() =>
    expect(view.client.getMutationCache().getAll()[0]?.state.status).toBe('success'),
  );
  expect(view.client.getQueryData<SessionResponse>(queryKeys.session)).toEqual(state);
  expect(analytics.log).not.toHaveBeenCalled();

  renderScreen(view.client);
  await screen.findByText('오늘의 결과');
  await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(1));
  expect(requests).toBe(1);
});

it.each([0, 3])(
  '유효 문항 %i개에 답한 미완료 결과에서는 완료 대신 이어서 풀기를 제공한다',
  async (answeredCount) => {
    const state = makeSession();
    state.items = state.items.map((item, index) => ({
      ...item,
      voided: index === 0,
      answered: index > 0 && index <= answeredCount,
    }));
    const calls: string[] = [];
    vi.stubGlobal('fetch', (input: string) => {
      calls.push(String(input));
      return Promise.resolve(Response.json(state));
    });
    renderScreen();
    await screen.findByText(`남은 ${4 - answeredCount}문제를 풀면 오늘의 결과를 볼 수 있어요.`);
    expect(screen.queryByText('오늘의 결과')).toBeNull();
    expect(screen.queryByText('0')).toBeNull();
    expect(screen.queryByText(/학습을 마쳤어요|모두 맞혔어요|학습 완료와 연속 학습일/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '이어서 풀기' }));
    await screen.findByText('MOCK 이어서 학습');
    expect(calls.filter((url) => url.includes('/complete'))).toHaveLength(0);
    expect(analytics.log).not.toHaveBeenCalled();
  },
);

it('무효 미답 문항은 완료를 막지 않고 유효 문항 수만 전송한다', async () => {
  const state = makeSession();
  state.items[4] = { ...state.items[4]!, voided: true, answered: false };
  const response = { ...makeComplete(), validCount: 4 };
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    state.session = makeSession(true).session;
    return Promise.resolve(Response.json(response));
  });
  renderScreen();
  await screen.findByText('연속 학습 3일째');
  await waitFor(() =>
    expect(analytics.log).toHaveBeenCalledExactlyOnceWith({
      log_name: 'complete_daily_study',
      log_type: 'event',
      params: { score: '4', valid_count: '4', streak_days: '3' },
    }),
  );
});

it.each([null, 0])(
  '완료 응답을 기다리는 동안 기존 점수 %s로 결과나 완료를 표시하지 않는다',
  async (score) => {
    const state = makeSession();
    state.session.score = score;
    let deliver!: (response: Response) => void;
    const completeRequest = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    vi.stubGlobal('fetch', (input: string) => {
      if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
      return completeRequest();
    });
    renderScreen();
    await waitFor(() => expect(completeRequest).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status').textContent).toBe('오늘 학습을 마무리하고 있어요');
    expect(screen.queryByText('오늘의 결과')).toBeNull();
    expect(screen.queryByText('0')).toBeNull();
    expect(screen.queryByText(/학습을 마쳤어요|모두 맞혔어요|학습 완료와 연속 학습일/)).toBeNull();
    expect(analytics.log).not.toHaveBeenCalled();

    await act(async () => {
      state.session = makeSession(true).session;
      deliver(Response.json(makeComplete()));
    });
    await screen.findByText('연속 학습 3일째');
    expect(screen.getByText('4')).toBeTruthy();
    await waitFor(() => expect(analytics.log).toHaveBeenCalledTimes(1));
  },
);

it.each([false, true])(
  '모든 문항이 무효인 완료도 채점 대상이 없음을 안내하고 0개 전환을 유지한다 (기존 완료: %s)',
  async (alreadyCompleted) => {
    const state = makeSession(alreadyCompleted);
    state.session.score = alreadyCompleted ? 0 : null;
    state.session.validCount = 0;
    state.items = state.items.map((item) => ({ ...item, voided: true, answered: false }));
    const response = makeComplete();
    response.session.score = 0;
    response.validCount = 0;
    let requests = 0;
    vi.stubGlobal('fetch', (input: string) => {
      if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
      requests++;
      state.session = { ...state.session, ...response.session };
      return Promise.resolve(Response.json(response));
    });
    renderScreen();
    await screen.findByText('모든 문항이 제외되어 채점 대상 문항이 없어요.');
    expect(screen.getByText('채점 대상 없음')).toBeTruthy();
    expect(screen.queryByText('/ 0')).toBeNull();
    expect(screen.queryByText(/모두 맞혔어요/)).toBeNull();
    expect(screen.queryByRole('heading', { name: '내일은 이렇게 준비해요' })).toBeNull();
    expect(screen.queryByRole('button', { name: '이어서 풀기' })).toBeNull();
    expect(requests).toBe(alreadyCompleted ? 0 : 1);
    await waitFor(() =>
      expect(analytics.log).toHaveBeenCalledExactlyOnceWith({
        log_name: 'complete_daily_study',
        log_type: 'event',
        params: alreadyCompleted
          ? { score: '0', valid_count: '0' }
          : { score: '0', valid_count: '0', streak_days: '3' },
      }),
    );
  },
);

it('오늘 결과에서 공유하면 점수 없이 연속일과 링크만 공유 창에 넘긴다', async () => {
  const state = makeSession();
  vi.stubGlobal('fetch', (input: string) => {
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    state.session = makeSession(true).session;
    return Promise.resolve(Response.json(makeComplete()));
  });
  renderScreen();
  await screen.findByText('연속 학습 3일째');
  expect(share.sendMessage).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('button', { name: '친구에게 공유하기' }));
  await waitFor(() => expect(share.sendMessage).toHaveBeenCalledTimes(1));
  const { message } = share.sendMessage.mock.calls[0]![0] as { message: string };
  expect(message).toContain('3일째 이어서 공부하고 있어요.');
  expect(message).toContain('https://toss.im/_m/MOCK');
  expect(message).not.toMatch(/4|고려/);
  expect(analytics.click).toHaveBeenCalledExactlyOnceWith({ log_name: 'click_share_result' });
});

it('공유 창을 열 수 없어도 결과 화면을 유지하고 짧게 안내한다', async () => {
  share.sendMessage.mockRejectedValue(new Error('MOCK no bridge'));
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(makeSession(true))));
  renderScreen();
  await screen.findByText('오늘의 결과');
  await userEvent.click(screen.getByRole('button', { name: '친구에게 공유하기' }));
  expect(await screen.findByText(/지금은 공유 창을 열 수 없어요/)).toBeTruthy();
  expect(screen.getByText('오늘의 결과')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

const consentResponse = (functionalAgreed: boolean): Response =>
  Response.json({
    consent: {
      functionalAgreed,
      functionalAgreedAt: functionalAgreed ? '2026-09-06T10:00:00Z' : null,
      marketingAgreed: false,
      marketingAgreedAt: null,
      pushTargetStatus: functionalAgreed ? 'active' : 'unknown',
    },
  });

it('오늘 5문제를 마친 결과에 알림 받기를 두고, 완료하기 전에는 보여 주지 않는다', async () => {
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', 'hanguksa5min-MOCK-daily');
  const state = makeSession();
  let deliver!: (response: Response) => void;
  vi.stubGlobal('fetch', (input: string) => {
    if (String(input).includes('/notifications/consent')) {
      return Promise.resolve(consentResponse(false));
    }
    if (!String(input).includes('/complete')) return Promise.resolve(Response.json(state));
    return new Promise<Response>((resolve) => {
      deliver = resolve;
    });
  });
  renderScreen();
  expect(await screen.findByText('오늘 학습을 마무리하고 있어요')).toBeTruthy();
  await waitFor(() => expect(deliver).toBeTypeOf('function'));
  expect(screen.queryByRole('button', { name: '알림 받기' })).toBeNull();

  await act(async () => {
    state.session = makeSession(true).session;
    deliver(Response.json(makeComplete()));
  });
  expect(await screen.findByRole('button', { name: '알림 받기' })).toBeTruthy();
});

it('추가 연습 결과에는 알림 받기를 두지 않고 동의 상태도 묻지 않는다', async () => {
  vi.stubEnv('VITE_NOTIFICATION_TEMPLATE_CODE', 'hanguksa5min-MOCK-daily');
  const current = makeSession(true);
  current.session.practiceRound = 1;
  const calls: string[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    calls.push(String(input));
    if (String(input).includes('/notifications/consent')) {
      return Promise.resolve(consentResponse(false));
    }
    return Promise.resolve(
      Response.json({
        enabled: true,
        studyDate: '2026-09-06',
        dailyCompleted: true,
        maxRounds: 2,
        startedRounds: 1,
        completedRounds: 1,
        current,
        daily: {
          started: true,
          carriedOver: false,
          completed: true,
          answeredCount: 5,
          validCount: 5,
          yesterdayClosed: false,
        },
      }),
    );
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <ResultScreen kind="practice" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText('추가 연습 1회 결과')).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole('button', { name: '알림 받기' })).toBeNull();
  expect(calls.filter((url) => url.includes('/notifications/consent'))).toEqual([]);
});
