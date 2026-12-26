import { beforeEach, expect, it, vi } from 'vitest';

const { withActiveSubject } = vi.hoisted(() => ({
  withActiveSubject:
    vi.fn<(userId: string, operation: () => Promise<unknown>) => Promise<unknown>>(),
}));
vi.mock('../config/env.ts', () => ({
  env: { DELETION_JOURNAL_DATABASE_URL: 'postgres://MOCK', DELETION_JOURNAL_ID: 'MOCK' },
}));
vi.mock('../db/client.ts', () => ({ db: {} }));
vi.mock('./store.ts', () => ({ createDeletionJournalStore: () => ({ withActiveSubject }) }));

const { withLiveJournalSubject } = await import('./runtime.ts');

beforeEach(() => {
  withActiveSubject.mockReset();
});

it('본 작업의 오류는 재시도 가능한 503 으로 바꾸지 않고 그대로 던진다', async () => {
  withActiveSubject.mockImplementation(async (_userId, operation) => await operation());
  const failure = new TypeError('MOCK 코드 오류');

  await expect(withLiveJournalSubject('MOCK', () => Promise.reject(failure))).rejects.toBe(failure);
});

it.each([
  ['DELETION_JOURNAL_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE'],
  ['DELETION_JOURNAL_SUBJECT_DELETED', 'USER_DELETED'],
])('원장 오류 %s 는 %s 로 알린다', async (message, code) => {
  withActiveSubject.mockRejectedValue(new Error(message));

  await expect(withLiveJournalSubject('MOCK', () => Promise.resolve())).rejects.toMatchObject({
    code,
  });
});
