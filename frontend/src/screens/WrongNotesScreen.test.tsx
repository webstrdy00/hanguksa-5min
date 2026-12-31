import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { WrongNoteItem } from '../api/types.ts';
import { WrongNotesScreen } from './WrongNotesScreen.tsx';

const analytics = vi.hoisted(() => ({ screen: vi.fn(), log: vi.fn() }));
vi.mock('@apps-in-toss/web-framework', () => ({ Analytics: analytics }));

// 첫 렌더는 화면 모듈을 처음 불러와 느리다. 부하가 있는 전체 실행에서 기본 1초로는 모자란다.
const LOAD = { timeout: 5_000 };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([0, 4])(
  '서버가 알려준 선택지 %i를 정답·나머지 보기와 구분한다',
  async (selectedIndex) => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
    const item: WrongNoteItem = {
      canonicalQuestionId: 'MOCK-question',
      questionRevisionId: 'MOCK-revision',
      era: 'goryeo',
      topic: 'politics',
      difficulty: 2,
      prompt: 'MOCK 오답노트 문항',
      choices: ['보기 가', '보기 나', '보기 다', '보기 라', '보기 마'],
      correctIndex: 2,
      selectedIndex,
      choiceNote: selectedIndex === 0 ? '① 보기 가 해설' : null,
      explanation: 'MOCK 해설',
      memoryKeyword: '광종 과거제',
      wrongCount: 1,
      intervalStep: 1,
      reviewDueAt: '2026-09-07T00:00:00Z',
      lastSeenAt: '2026-09-06T00:00:00Z',
      lastReviewedAt: null,
      reviewed: false,
      retired: false,
    };
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ items: [item], page: 1, limit: 50, total: 1 })),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WrongNotesScreen />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: '해설 보기' }, LOAD));
    const selected = screen.getByText(`${item.choices[selectedIndex]} (내 선택)`).closest('li')!;
    const correct = screen.getByText('보기 다 (정답)').closest('li')!;
    const other = screen.getByText('보기 나').closest('li')!;
    expect(selected.style.backgroundColor).toBe('rgb(255, 245, 245)');
    expect(selected.style.borderColor).toBe('rgb(194, 57, 52)');
    expect(selected.style.color).toBe('rgb(194, 57, 52)');
    expect(correct.style.backgroundColor).toBe('rgb(240, 246, 255)');
    expect(correct.style.borderColor).toBe('rgb(27, 100, 218)');
    expect(other.style.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(other.style.fontWeight).toBe('400');
    expect(correct.textContent).toContain('③');
    expect(screen.getByText('기억 키워드 · 광종 과거제')).toBeTruthy();
    // 고른 보기의 해설이 있을 때만 "내가 고른 보기" 칸을 보여 준다.
    if (selectedIndex === 0) {
      expect(screen.getByText('내가 고른 보기')).toBeTruthy();
      expect(screen.getByText('① 보기 가 해설')).toBeTruthy();
    } else {
      expect(screen.queryByText('내가 고른 보기')).toBeNull();
    }
    expect(screen.queryAllByText(/\(내 선택\)/)).toHaveLength(1);
    // 접고 다시 열어도 과거 선택과 정답 표시를 유지한다.
    await userEvent.click(screen.getByRole('button', { name: '해설 접기' }));
    expect(screen.queryByText(/\(내 선택\)/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '해설 보기' }));
    expect(screen.getByText(`${item.choices[selectedIndex]} (내 선택)`)).toBeTruthy();
    expect(screen.getByText('보기 다 (정답)')).toBeTruthy();
    client.clear();
  },
  15_000,
);

it('시대 필터로 비었을 때는 그 시대 기준으로 안내하고 전체 시대로 되돌린다', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const requested: string[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    requested.push(String(input));
    return Promise.resolve(Response.json({ items: [], page: 1, limit: 50, total: 0 }));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WrongNotesScreen />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  // 미복습만 비었을 수 있으므로 오답이 없다고 단정하지 않는다.
  expect(await screen.findByText('미복습 오답이 없어요', {}, LOAD)).toBeTruthy();

  await userEvent.click(screen.getByRole('button', { name: '현대' }));
  expect(await screen.findByText('현대 시대에 미복습 오답이 없어요')).toBeTruthy();
  expect(requested[requested.length - 1]).toContain('era=modern');

  await userEvent.click(screen.getByRole('button', { name: '전체 시대 보기' }));
  expect(await screen.findByText('미복습 오답이 없어요')).toBeTruthy();
  expect(screen.getByRole('button', { name: '전체 시대' }).getAttribute('aria-pressed')).toBe(
    'true',
  );

  await userEvent.click(screen.getByRole('button', { name: '전체 오답 보기' }));
  expect(await screen.findByText('틀린 문항이 없어요')).toBeTruthy();
  expect(screen.getByRole('button', { name: '전체' }).getAttribute('aria-pressed')).toBe('true');
  expect(requested[requested.length - 1]).toContain('status=all');
  client.clear();
}, 15_000);

function renderAtPath(path: string): { requested: URL[]; client: QueryClient } {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const requested: URL[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    requested.push(new URL(String(input)));
    return Promise.resolve(Response.json({ items: [], page: 1, limit: 50, total: 0 }));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <WrongNotesScreen />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { requested, client };
}

it('주소의 시대·탭 필터로 바로 연다', async () => {
  const { requested, client } = renderAtPath('/wrong-notes?era=goryeo&tab=reviewed');

  expect(await screen.findByText('고려 시대에 복습한 문항이 없어요', {}, LOAD)).toBeTruthy();
  expect(screen.getByRole('button', { name: '고려' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: '복습완료' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
  expect(requested[0]?.searchParams.get('era')).toBe('goryeo');
  expect(requested[0]?.searchParams.get('status')).toBe('reviewed');
  client.clear();
}, 15_000);

it.each([
  ['모르는 값', '/wrong-notes?era=unknown&tab=bogus'],
  ['프로토타입 이름', '/wrong-notes?era=toString&tab=constructor'],
])(
  '주소의 %s은 무시하고 기본 필터로 연다',
  async (_, path) => {
    const { requested, client } = renderAtPath(path);

    expect(await screen.findByText('미복습 오답이 없어요', {}, LOAD)).toBeTruthy();
    expect(screen.getByRole('button', { name: '전체 시대' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(requested[0]?.searchParams.has('era')).toBe(false);
    expect(requested[0]?.searchParams.get('status')).toBe('unreviewed');
    client.clear();
  },
  15_000,
);

function makeNotes(count: number) {
  return Array.from({ length: count }, (_, index): WrongNoteItem => ({
    canonicalQuestionId: `MOCK-question-${index}`,
    questionRevisionId: `MOCK-revision-${index}`,
    era: 'goryeo',
    topic: 'politics',
    difficulty: 2,
    prompt: `MOCK 오답 문항 ${index}`,
    choices: ['보기 가', '보기 나', '보기 다', '보기 라', '보기 마'],
    correctIndex: 2,
    selectedIndex: 0,
    choiceNote: null,
    explanation: 'MOCK 해설',
    memoryKeyword: null,
    wrongCount: 1,
    intervalStep: 1,
    reviewDueAt: null,
    lastSeenAt: '2026-09-06T00:00:00Z',
    lastReviewedAt: null,
    reviewed: false,
    retired: false,
  }));
}

function reviewError(status: number) {
  return Response.json(
    { code: 'REVIEW_ERROR', message: '테스트 요청 실패', retryable: status === 503 },
    { status },
  );
}

function renderReview(
  list: () => Response | Promise<Response>,
  save: () => Response | Promise<Response>,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  const post = vi.fn(save);
  const get = vi.fn(list);
  vi.stubGlobal('fetch', async (_input: string, init: RequestInit) =>
    init.method === 'POST' ? post() : get(),
  );
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WrongNotesScreen />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const counts = () => ({
    posts: post.mock.calls.length,
    events: analytics.log.mock.calls.filter(([event]) => event.log_name === 'complete_review')
      .length,
  });
  return { client, get, counts };
}

function notePage(items: WrongNoteItem[]) {
  return Response.json({ items, total: items.length, page: 1, limit: 50 });
}

const reviewButton = () => screen.queryByRole('button', { name: '복습 완료로 표시' });
const savedReview = (lastReviewedAt = '2026-09-06T00:05:00Z') =>
  Response.json({ reviewed: true, lastReviewedAt });

it.each([403, 503])(
  '복습 저장 후 목록 갱신 실패(%i)에도 해설과 완료 표시를 유지하고 목록만 재시도한다',
  async (status) => {
    let saved = false;
    let recovered = false;
    const { client, get, counts } = renderReview(
      () => (!saved ? notePage(makeNotes(1)) : recovered ? notePage([]) : reviewError(status)),
      () => {
        saved = true;
        return savedReview();
      },
    );
    try {
      await userEvent.click(await screen.findByRole('button', { name: '해설 보기' }, LOAD));
      await userEvent.click(reviewButton()!);
      await screen.findByText(/이전 목록을 보여드리고 있어요/, {}, LOAD);
      expect(get).toHaveBeenCalledTimes(status === 403 ? 2 : 4);
      expect(screen.getByText('MOCK 해설')).toBeTruthy();
      // 이전 목록의 같은 버튼을 다시 누르더라도 저장과 이벤트가 늘지 않아야 한다.
      const again = reviewButton();
      if (again) await userEvent.click(again);
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(counts()).toEqual({ posts: 1, events: 1 });
      expect(reviewButton()).toBeNull();
      expect(screen.getByText('복습완료', { selector: 'span' })).toBeTruthy();
      recovered = true;
      await userEvent.click(screen.getByRole('button', { name: /다시 시도|새로고침/ }));
      await screen.findByText('미복습 오답이 없어요', {}, LOAD);
      expect(counts()).toEqual({ posts: 1, events: 1 });
    } finally {
      client.clear();
    }
  },
  15_000,
);

it.each([403, 503])(
  '복습 저장 실패(%i) 시 자동 재전송 없이 다시 누를 수 있다',
  async (status) => {
    let failed = true;
    let saved = false;
    const { client, counts } = renderReview(
      () => notePage(saved ? [] : makeNotes(1)),
      () => {
        if (failed) return reviewError(status);
        saved = true;
        return savedReview();
      },
    );
    try {
      await userEvent.click(await screen.findByRole('button', { name: '해설 보기' }, LOAD));
      await userEvent.click(reviewButton()!);
      await screen.findByRole('alert', {}, LOAD);
      expect(counts()).toEqual({ posts: 1, events: 0 });
      expect(screen.getByText('MOCK 해설')).toBeTruthy();
      failed = false;
      await userEvent.click(reviewButton()!);
      await screen.findByText('미복습 오답이 없어요', {}, LOAD);
      expect(counts()).toEqual({ posts: 2, events: 1 });
    } finally {
      client.clear();
    }
  },
  15_000,
);

it('렌더 전 연타와 저장 후 목록 응답을 기다리는 동안에도 한 번만 복습한다', async () => {
  let finish!: () => void;
  let refresh!: () => void;
  const saving = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const listing = new Promise<void>((resolve) => {
    refresh = resolve;
  });
  let saved = false;
  const { client, counts, get } = renderReview(
    async () => {
      if (!saved) return notePage(makeNotes(1));
      await listing;
      return notePage([]);
    },
    async () => {
      await saving;
      saved = true;
      return savedReview();
    },
  );
  try {
    await userEvent.click(await screen.findByRole('button', { name: '해설 보기' }, LOAD));
    const button = reviewButton()!;
    act(() => {
      button.click();
      button.click();
      button.click();
    });
    await waitFor(() => expect(counts().posts).toBeGreaterThan(0));
    const pending = counts();
    finish();
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    const again = reviewButton();
    if (again) await userEvent.click(again);
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect({ pending, after: counts() }).toEqual({
      pending: { posts: 1, events: 0 },
      after: { posts: 1, events: 1 },
    });
    expect(screen.getByText('MOCK 해설')).toBeTruthy();
    refresh();
    await screen.findByText('미복습 오답이 없어요', {}, LOAD);
  } finally {
    finish();
    refresh();
    client.clear();
  }
}, 15_000);

it('저장 중 필터를 옮겨도 완료 응답 직후와 이전 목록에서 중복 기록하지 않는다', async () => {
  let finish!: () => void;
  const saving = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let saved = false;
  const { client, counts } = renderReview(
    () => (saved ? reviewError(403) : notePage(makeNotes(1))),
    async () => {
      await saving;
      saved = true;
      return savedReview();
    },
  );
  try {
    await userEvent.click(await screen.findByRole('button', { name: '해설 보기' }, LOAD));
    await userEvent.click(reviewButton()!);
    await userEvent.click(screen.getByRole('button', { name: '전체' }));
    await userEvent.click(await screen.findByRole('button', { name: '해설 보기' }, LOAD));
    const other = reviewButton();
    if (other) await userEvent.click(other);
    expect(counts()).toEqual({ posts: 1, events: 0 });
    // 저장은 끝났지만 새 필터의 카드가 아직 다시 그려지지 않은 순간을 재현한다.
    const unsubscribe = client.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'success') {
        unsubscribe();
        other?.click();
      }
    });
    finish();
    await screen.findByText(/이전 목록을 보여드리고 있어요/, {}, LOAD);
    expect(counts()).toEqual({ posts: 1, events: 1 });
    expect(reviewButton()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '미복습' }));
    await screen.findByText(/이전 목록을 보여드리고 있어요/, {}, LOAD);
    // 캐시에서 같은 문항으로 돌아오면 해설이 열린 채로 유지된다.
    expect(screen.getByText('MOCK 해설')).toBeTruthy();
    expect(reviewButton()).toBeNull();
  } finally {
    finish();
    client.clear();
  }
}, 15_000);

it('같은 문항을 나중에 다시 틀리면 별도 복습으로 기록한다', async () => {
  const notes = makeNotes(1);
  let saves = 0;
  const { client, counts } = renderReview(
    () => notePage(saves === 2 ? [] : notes),
    () => {
      saves++;
      if (saves === 2) return savedReview('2026-09-07T01:05:00Z');
      notes[0] = { ...notes[0]!, lastSeenAt: '2026-09-07T01:00:00Z', prompt: '다시 틀린 문항' };
      return savedReview();
    },
  );
  try {
    await userEvent.click(await screen.findByRole('button', { name: '해설 보기' }, LOAD));
    await userEvent.click(reviewButton()!);
    await screen.findByText('다시 틀린 문항', {}, LOAD);
    await userEvent.click(reviewButton()!);
    await screen.findByText('미복습 오답이 없어요', {}, LOAD);
    expect(counts()).toEqual({ posts: 2, events: 2 });
  } finally {
    client.clear();
  }
}, 15_000);

it.each([false, true])(
  '복습 후 목록을 동기화하기 전에는 더 보기를 막는다 (첫 갱신 실패 %s)',
  async (failOnce) => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
    const notes = makeNotes(51);
    const pages: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/review')) {
        notes.splice(49, 1);
        return savedReview();
      }
      const page = Number(url.searchParams.get('page'));
      pages.push(page);
      if (page === 1 && notes.length === 50) {
        await gate;
        if (failOnce && pages.length === 2) {
          return Response.json(
            { code: 'FORBIDDEN', message: '갱신 실패', retryable: false },
            { status: 403 },
          );
        }
      }
      return Response.json({
        items: notes.slice((page - 1) * 50, page * 50),
        page,
        limit: 50,
        total: notes.length,
      });
    });
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WrongNotesScreen />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    try {
      await screen.findByText('MOCK 오답 문항 49', {}, LOAD);
      const more = screen.getByRole('button', { name: '더 보기 (50/51)' });
      await userEvent.click(screen.getAllByRole('button', { name: '해설 보기' })[49]!);
      await userEvent.click(screen.getByRole('button', { name: '복습 완료로 표시' }));
      await waitFor(() => expect(pages).toEqual([1, 1]));
      await userEvent.click(more);
      expect(pages).toEqual([1, 1]);
      release();
      if (failOnce) {
        await screen.findByText(/이전 목록을 보여드리고 있어요/, {}, LOAD);
        expect(screen.getByRole('button', { name: '해설 접기' })).toBeTruthy();
        await userEvent.click(more);
        expect(pages).toEqual([1, 1]);
        await userEvent.click(screen.getByRole('button', { name: '새로고침' }));
      }
      await screen.findByText('MOCK 오답 문항 50', {}, LOAD);
      expect(pages).toEqual(failOnce ? [1, 1, 1] : [1, 1]);
      expect(screen.queryByText('MOCK 오답 문항 49')).toBeNull();
      expect(screen.queryByRole('button', { name: /더 보기/ })).toBeNull();
    } finally {
      release();
      client.clear();
    }
  },
  20_000,
);

it.each([false, true])(
  '50개를 넘는 오답은 더 보기로 다음 페이지를 이어 붙인다 (2페이지 첫 요청 실패 %s)',
  async (failOnce) => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
    const all = makeNotes(51);
    const requested: URL[] = [];
    vi.stubGlobal('fetch', (input: string) => {
      const url = new URL(String(input));
      requested.push(url);
      const page = Number(url.searchParams.get('page'));
      const limit = Number(url.searchParams.get('limit'));
      if (failOnce && requested.length === 2) {
        return Promise.resolve(
          Response.json(
            { code: 'FORBIDDEN', message: '다음 페이지 실패', retryable: false },
            { status: 403 },
          ),
        );
      }
      return Promise.resolve(
        Response.json({
          items: all.slice((page - 1) * limit, page * limit),
          page,
          limit,
          total: all.length,
        }),
      );
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WrongNotesScreen />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('MOCK 오답 문항 49', {}, LOAD);
    expect(screen.getByText('51개 문항')).toBeTruthy();
    expect(screen.queryByText('MOCK 오답 문항 50')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '더 보기 (50/51)' }));
    if (failOnce) {
      await screen.findByText('다음 페이지 실패', {}, LOAD);
      expect(screen.queryByText(/이전 목록을 보여드리고 있어요/)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: '새로고침' }));
    }

    await screen.findByText('MOCK 오답 문항 50', {}, LOAD);
    expect(screen.getAllByRole('button', { name: '해설 보기' })).toHaveLength(51);
    expect(screen.queryByRole('button', { name: /더 보기/ })).toBeNull();
    expect(requested.map((url) => url.searchParams.get('page'))).toEqual(
      failOnce ? ['1', '2', '2'] : ['1', '2'],
    );
    expect(requested.every((url) => url.searchParams.get('limit') === '50')).toBe(true);
    client.clear();
    // 카드 51장을 두 번 그려서 기본 5초 제한에 걸릴 수 있다.
  },
  20_000,
);
