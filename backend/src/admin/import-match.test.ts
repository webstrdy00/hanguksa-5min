import { describe, expect, it } from 'vitest';
import {
  identityOf,
  importKey,
  matchStored,
  remainingTransitions,
  type StoredRevision,
} from './import-match.ts';

const item = {
  prompt: 'MOCK 발문',
  choices: ['가', '나', '다', '라', '마'],
  correctIndex: 0,
  explanation: 'MOCK 해설',
};

function stored(...revisions: Partial<StoredRevision>[]): Map<string, StoredRevision[]> {
  const rows = revisions.map((row, index) => ({
    ...item,
    questionId: 'q-1',
    revisionId: `r-${index + 1}`,
    revision: index + 1,
    status: 'draft',
    ...row,
  }));
  return new Map([[identityOf(item), rows]]);
}

describe('importKey', () => {
  it('내용이 같으면 같고, 정답이나 해설만 달라도 다르다', () => {
    expect(importKey({ ...item })).toBe(importKey({ ...item }));
    expect(importKey({ ...item, correctIndex: 1 })).not.toBe(importKey(item));
    expect(importKey({ ...item, explanation: '다른 해설' })).not.toBe(importKey(item));
  });
});

describe('matchStored', () => {
  it('저장된 적이 없으면 새 문항이다', () => {
    expect(matchStored(item, new Map())).toEqual({ kind: 'new' });
  });

  it('같은 내용이 여러 revision 에 있으면 최신 것을 잇는다', () => {
    const match = matchStored(item, stored({ status: 'retired' }, { status: 'published' }));
    expect(match).toMatchObject({ kind: 'existing', revision: { revisionId: 'r-2' } });
  });

  it.each([{ correctIndex: 3 }, { explanation: '고친 해설' }])(
    '발문·보기가 같고 %j 가 다르면 새 문항으로 만들지 않는다',
    (changed) => {
      expect(matchStored(item, stored(changed)).kind).toBe('conflict');
    },
  );
});

describe('remainingTransitions', () => {
  it.each([
    ['draft', ['review', 'approved', 'published']],
    ['approved', ['published']],
    ['published', []],
    ['retired', []],
    ['voided', []],
  ])('%s 에서 남은 전이는 %j 다', (status, expected) => {
    expect(remainingTransitions(status)).toEqual(expected);
  });
});
