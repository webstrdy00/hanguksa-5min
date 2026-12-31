import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import App from '../App.tsx';
import type { ExamsResponse } from '../api/types.ts';
import { captureEntrySource } from '../notifications/entry-source.ts';

vi.mock('../auth/context.ts', () => ({
  useAuth: () => ({ status: 'authenticated' }),
}));
vi.mock('./HomeScreen.tsx', async () => {
  const { useExams } = await import('../api/hooks.ts');
  return {
    // 실제 홈처럼 일정 조회를 구독해 마운트 재조회까지 재현한다.
    HomeScreen: () => {
      useExams(true);
      return <h1>테스트 홈</h1>;
    },
  };
});

beforeAll(async () => {
  // 실제 화면을 미리 로드해 개발용 모듈 변환 시간이 DOM 탐색 제한에 섞이지 않게 한다.
  // 검증 대상인 목표 저장·캐시·라우팅 흐름과 App의 lazy 경로는 그대로 사용한다.
  await import('./OnboardingScreen.tsx');
});

afterEach(() => {
  cleanup();
  captureEntrySource('');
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
  let current = goal;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if (String(input).includes('/profile/goal')) {
      const body = JSON.parse(String(init?.body)) as {
        targetGrade?: number;
        targetExamId?: string | null;
      };
      onPatch(body);
      // MOCK: 서버처럼 저장한 목표를 돌려주고 이후 재조회에도 같은 목표를 낸다.
      current = {
        targetGrade: body.targetGrade ?? current.targetGrade,
        exam:
          body.targetExamId === null
            ? null
            : body.targetExamId === undefined
              ? current.exam
              : goalExam,
        needsReselection: false,
      };
      return Promise.resolve(Response.json({ goal: current }));
    }
    return Promise.resolve(
      Response.json({ today: '2026-12-13', exams: [goalExam], goal: current }),
    );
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
  // 3급은 국가직·지방직 9급 한국사 대체 기준이라는 것을 고를 때 바로 알 수 있다.
  expect(
    screen.getByRole('radio', { name: /심화 3급\s*국가직·지방직 9급 한국사 대체 기준이에요/ }),
  ).toBeTruthy();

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
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /나중에 고를게요/ }).checked).toBe(
    false,
  );
});

const LATER_OPTION = { name: /회차는 나중에 고를게요/ };

it('첫 목표는 회차를 나중에 고르기로 미리 골라 두어 급수만 고르면 시작한다 (§9 #20)', async () => {
  const patches: unknown[] = [];
  renderGoalChange({ targetGrade: null, exam: null, needsReselection: true }, (body) =>
    patches.push(body),
  );

  expect((await screen.findByRole<HTMLInputElement>('radio', LATER_OPTION)).checked).toBe(true);
  // 급수는 필수라 미리 고르지 않는다.
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '바로 시작하기' }).disabled).toBe(
    true,
  );
  await userEvent.click(screen.getByRole('radio', { name: /심화 2급/ }));
  await userEvent.click(screen.getByRole('button', { name: '바로 시작하기' }));

  expect(await screen.findByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  expect(patches).toEqual([{ targetGrade: 2, targetExamId: null }]);
});

it('첫 목표에서도 회차를 고르면 미리 고른 나중에 고르기 대신 그 회차를 저장한다', async () => {
  const patches: unknown[] = [];
  renderGoalChange({ targetGrade: null, exam: null, needsReselection: true }, (body) =>
    patches.push(body),
  );

  await userEvent.click(await screen.findByRole('radio', { name: /제82회 심화/ }));
  expect(screen.getByRole<HTMLInputElement>('radio', LATER_OPTION).checked).toBe(false);
  await userEvent.click(screen.getByRole('radio', { name: /심화 2급/ }));
  await userEvent.click(screen.getByRole('button', { name: '바로 시작하기' }));

  expect(await screen.findByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  expect(patches).toEqual([{ targetGrade: 2, targetExamId: 'exam-2' }]);
});

it('만료된 목표도 회차를 비우고 급수만으로 이어 갈 수 있다', async () => {
  const patches: unknown[] = [];
  renderGoalChange(
    { targetGrade: 1, exam: { ...goalExam, id: 'old', selectable: false }, needsReselection: true },
    (body) => patches.push(body),
  );

  await userEvent.click(await screen.findByRole('radio', LATER_OPTION));
  await userEvent.click(screen.getByRole('button', { name: '목표 저장하기' }));

  expect(await screen.findByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  expect(patches).toEqual([{ targetGrade: 1, targetExamId: null }]);
});

it('회차를 나중에 고르기로 한 목표는 그 선택을 미리 골라 두고 회차를 고를 수 있다', async () => {
  const patches: unknown[] = [];
  renderGoalChange({ targetGrade: 2, exam: null, needsReselection: false }, (body) =>
    patches.push(body),
  );

  expect(await screen.findByRole('heading', { name: '목표를 바꿀 수 있어요' })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('radio', LATER_OPTION).checked).toBe(true);

  await userEvent.click(screen.getByRole('radio', { name: /제82회 심화/ }));
  await userEvent.click(screen.getByRole('button', { name: '목표 저장하기' }));
  expect(await screen.findByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  expect(patches).toEqual([{ targetGrade: 2, targetExamId: 'exam-2' }]);
});

function renderExamsResult(path: string, respond: () => Response): void {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  vi.stubGlobal('fetch', () => Promise.resolve(respond()));
  // 일정 조회는 503 을 자체 재시도한다. 재시도 횟수는 그대로 두고 간격만 없앤다.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const examsUnavailable = (): Response =>
  Response.json(
    { code: 'DEPENDENCY_UNAVAILABLE', message: 'MOCK 일시 장애', requestId: 'r', retryable: true },
    { status: 503 },
  );

it('일정 조회 실패는 회차 없음이 아니라 조회 실패로 안내한다', async () => {
  renderExamsResult('/onboarding', examsUnavailable);

  expect(
    await screen.findByRole('heading', { name: '시험 일정을 불러오지 못했어요', level: 2 }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  expect(screen.queryByText('다음 시험 일정이 올라오면 고를 수 있어요')).toBeNull();
  expect(screen.queryByRole('button', { name: '바로 시작하기' })).toBeNull();
});

it('고를 회차가 정말 없으면 알림을 약속하지 않고 이 화면에서 고르게 안내한다', async () => {
  renderExamsResult('/onboarding', () =>
    Response.json({
      today: '2026-12-13',
      exams: [],
      goal: { targetGrade: null, exam: null, needsReselection: false },
    }),
  );

  expect(await screen.findByText('다음 시험 일정이 올라오면 고를 수 있어요')).toBeTruthy();
  expect(screen.getByText('공식 일정이 올라오면 이 화면에서 고를 수 있어요.')).toBeTruthy();
  expect(screen.queryByText(/알려드릴게요/)).toBeNull();
  expect(screen.queryByText('시험 일정을 불러오지 못했어요')).toBeNull();
  // 남은 선택지는 나중에 고르기뿐이라 미리 골라 둔다. 급수만 고르면 시작할 수 있다.
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: /회차는 나중에 고를게요/ }).checked,
  ).toBe(true);
  await userEvent.click(screen.getByRole('radio', { name: /심화 3급/ }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '바로 시작하기' }).disabled).toBe(
    false,
  );
});

it('첫 화면에서 일정 조회가 실패하면 홈의 실패 안내로 보내고 재조회를 반복하지 않는다', async () => {
  let calls = 0;
  renderExamsResult('/', () => {
    calls++;
    return examsUnavailable();
  });

  expect(await screen.findByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  // 홈 마운트가 다시 조회해 pending 이 돼도 로딩으로 되돌아가 홈을 내리지 않는다.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const settled = calls;
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(calls).toBe(settled);
  expect(screen.getByRole('heading', { name: '테스트 홈' })).toBeTruthy();
  expect(screen.queryByText('오늘 할 일을 불러오고 있어요')).toBeNull();
});

it('시험 당일 회차는 D-0 대신 오늘 시험으로 표시하고 결과 보장 문구를 쓰지 않는다', async () => {
  renderExamsResult('/onboarding', () =>
    Response.json({
      today: '2027-02-07',
      exams: [{ ...goalExam, dday: 0 }],
      goal: { targetGrade: null, exam: null, needsReselection: false },
    }),
  );

  expect(await screen.findByText('2027-02-07 · 오늘 시험')).toBeTruthy();
  expect(screen.queryByText(/D-0/)).toBeNull();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('하루 5분씩 이어가요');
  expect(screen.queryByText(/충분해요/)).toBeNull();
});

it.each([
  ['알림으로 들어와 목표가 없으면', '?from=daily_push', true],
  ['알림이 아닌 진입이면', '', false],
  ['다른 출처 표시면', '?from=share', false],
])('%s 학습 알림 끄는 경로 안내 여부가 정해진다', async (_label, search, shown) => {
  captureEntrySource(search);
  renderExamsResult('/onboarding', () =>
    Response.json({
      today: '2026-12-20',
      exams: [goalExam],
      goal: { targetGrade: null, exam: null, needsReselection: false },
    }),
  );

  expect(await screen.findByRole('radio', { name: /심화 2급/ })).toBeTruthy();
  const guide = screen.queryByText(/학습 알림을 그만 받고 싶다면/);
  if (shown) {
    expect(guide?.textContent).toContain('화면 오른쪽 위 더보기(⋯) → 설정에서 끌 수 있어요.');
    expect(guide?.textContent).toContain('토스 앱 → 전체 → 설정 → 알림 → 서비스별 알림');
  } else {
    expect(guide).toBeNull();
  }
});

it('알림으로 들어왔어도 목표가 있는 목표 변경 화면에는 안내를 띄우지 않는다', async () => {
  captureEntrySource('?from=daily_push');
  renderGoalChange({ targetGrade: 2, exam: goalExam, needsReselection: false }, () => undefined);

  expect(await screen.findByRole('heading', { name: '목표를 바꿀 수 있어요' })).toBeTruthy();
  expect(screen.queryByText(/학습 알림을 그만 받고 싶다면/)).toBeNull();
});
