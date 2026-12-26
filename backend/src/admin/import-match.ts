import { createHash } from 'node:crypto';

/** 투입 여부를 가리는 데 쓰는 문항 내용. 관리자 API 로 넣은 값과 그대로 비교한다. */
export interface QuestionContent {
  prompt: string;
  choices: string[];
  correctIndex: number;
  explanation: string;
}

export interface StoredRevision extends QuestionContent {
  questionId: string;
  revisionId: string;
  revision: number;
  status: string;
}

/** 파일에서 위치가 바뀌어도 같은 문항이면 같은 키다. */
export function importKey(item: unknown): string {
  return `import-${createHash('sha256').update(JSON.stringify(item)).digest('hex')}`;
}

export function identityOf(item: Pick<QuestionContent, 'prompt' | 'choices'>): string {
  return JSON.stringify([item.prompt, item.choices]);
}

export type ImportMatch =
  | { kind: 'new' }
  | { kind: 'existing'; revision: StoredRevision }
  /** 같은 발문·보기인데 정답이나 해설이 다르다. 새 문항이 아니라 기존 문항의 개정이다. */
  | { kind: 'conflict'; revision: StoredRevision };

/**
 * 이미 넣은 문항을 찾는다. 멱등 키는 24시간만 유효하므로 저장된 문항과 직접 비교한다.
 * 같은 내용의 revision 이 여럿이면 가장 최근 것을 고른다.
 */
export function matchStored(
  item: QuestionContent,
  stored: ReadonlyMap<string, readonly StoredRevision[]>,
): ImportMatch {
  const candidates = [...(stored.get(identityOf(item)) ?? [])].sort(
    (left, right) => right.revision - left.revision,
  );
  const same = candidates.find(
    (revision) =>
      revision.correctIndex === item.correctIndex && revision.explanation === item.explanation,
  );
  if (same != null) return { kind: 'existing', revision: same };
  const other = candidates[0];
  return other == null ? { kind: 'new' } : { kind: 'conflict', revision: other };
}

const PUBLISH_PATH = ['draft', 'review', 'approved', 'published'] as const;

/** 발행까지 남은 전이. retired·voided 처럼 이미 내려간 문항은 되살리지 않는다. */
export function remainingTransitions(status: string): readonly string[] {
  const from = PUBLISH_PATH.indexOf(status as (typeof PUBLISH_PATH)[number]);
  return from === -1 ? [] : PUBLISH_PATH.slice(from + 1);
}
