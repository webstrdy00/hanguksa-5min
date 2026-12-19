import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { WrongNoteItem } from '../api/types.ts';
import { WrongNotesScreen } from './WrongNotesScreen.tsx';

// 첫 렌더는 화면 모듈을 처음 불러와 느리다. 부하가 있는 전체 실행에서 기본 1초로는 모자란다.
const LOAD = { timeout: 5_000 };

afterEach(() => {
  cleanup();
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

it('50개를 넘는 오답은 더 보기로 다음 페이지를 이어 붙인다', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');
  const all = Array.from({ length: 51 }, (_, index): WrongNoteItem => ({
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
  const requested: URL[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    const url = new URL(String(input));
    requested.push(url);
    const page = Number(url.searchParams.get('page'));
    const limit = Number(url.searchParams.get('limit'));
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

  await screen.findByText('MOCK 오답 문항 50', {}, LOAD);
  expect(screen.getAllByRole('button', { name: '해설 보기' })).toHaveLength(51);
  expect(screen.queryByRole('button', { name: /더 보기/ })).toBeNull();
  expect(requested.map((url) => url.searchParams.get('page'))).toEqual(['1', '2']);
  expect(requested.every((url) => url.searchParams.get('limit') === '50')).toBe(true);
  client.clear();
  // 카드 51장을 두 번 그려서 기본 5초 제한에 걸릴 수 있다.
}, 20_000);
