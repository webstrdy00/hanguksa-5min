/**
 * 정답 위치 균형화 (04 §5 품질 기준). questions:normalize CLI 가 쓴다.
 *
 * 선택지 순서만 바꾼다. 문항·해설·출처는 건드리지 않으므로 사실 관계가 변하지 않는다.
 * 다만 오답 해설(wrongAnswerNotes)은 "② …"처럼 선택지 번호로 시작하므로, 선택지를 옮기면
 * 그 번호도 같은 선택지를 따라 옮겨야 한다. 번호를 확인할 수 없는 문항은 옮기지 않는다.
 *
 * 결정적으로 동작한다. 같은 입력이면 항상 같은 결과라 재실행해도 안전하다.
 */

export interface RebalanceQuestion {
  prompt: string;
  choices: string[];
  correctIndex: number;
  wrongAnswerNotes?: unknown;
  [key: string]: unknown;
}

export interface RebalanceResult<T extends RebalanceQuestion> {
  items: T[];
  moved: number;
  /** 오답 해설 번호를 확인할 수 없어 옮기지 않은 문항의 원래 위치 */
  skipped: number[];
}

/** 선택지 번호 라벨. 인덱스 0 이 ① 이다. */
export const CHOICE_LABELS = ['①', '②', '③', '④', '⑤'] as const;

/** 문항 내용으로 만든 안정적인 해시. 난수를 쓰면 재실행 결과가 달라진다. */
function stableHash(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

function labelIndex(note: string): number {
  return CHOICE_LABELS.findIndex((label) => note.startsWith(label));
}

/**
 * 오답 해설을 선택지 이동에 맞춰 다시 번호 붙인다.
 *
 * 해설이 없으면 그대로 둔다. 문자열 배열이 아니거나, 번호가 없거나, 번호가 겹치거나,
 * 정답 번호에 해설이 달려 있으면 대응을 확신할 수 없으므로 null 을 돌려준다.
 */
function remapNotes(
  notes: unknown,
  choiceCount: number,
  correctIndex: number,
  from: number,
  to: number,
): { ok: true; notes: unknown } | { ok: false } {
  if (notes == null) return { ok: true, notes };
  if (!Array.isArray(notes)) return { ok: false };

  const seen = new Set<number>();
  const parsed: { index: number; body: string }[] = [];
  for (const note of notes) {
    if (typeof note !== 'string') return { ok: false };
    const index = labelIndex(note);
    if (index < 0 || index >= choiceCount || index === correctIndex || seen.has(index)) {
      return { ok: false };
    }
    seen.add(index);
    parsed.push({ index, body: note.slice(CHOICE_LABELS[index]!.length) });
  }

  // from 자리의 선택지가 to 로, to 자리의 선택지가 from 으로 간다.
  const moved = parsed.map(({ index, body }) => {
    const next = index === from ? to : index === to ? from : index;
    return { index: next, note: `${CHOICE_LABELS[next]}${body}` };
  });
  moved.sort((a, b) => a.index - b.index);
  return { ok: true, notes: moved.map((entry) => entry.note) };
}

/**
 * 정답 위치를 0~4 에 고르게 배분한다.
 *
 * 목표 위치는 "전체에서 몇 번째 문항인가"로 정해 균등하게 돌리고,
 * 같은 목표가 겹칠 때의 순서는 해시로 흔들어 규칙성이 보이지 않게 한다.
 */
export function rebalance<T extends RebalanceQuestion>(items: T[]): RebalanceResult<T> {
  const order = items
    .map((q, index) => ({ index, key: stableHash(q.prompt) }))
    .sort((a, b) => a.key - b.key || a.index - b.index);

  let moved = 0;
  const skipped: number[] = [];
  const result = items.map((q) => ({ ...q, choices: [...q.choices] }));

  order.forEach((entry, rank) => {
    const target = rank % 5;
    const q = result[entry.index];
    if (q == null) return;
    if (q.correctIndex === target) return;

    const answer = q.choices[q.correctIndex];
    const occupant = q.choices[target];
    if (answer == null || occupant == null) return;

    // 정답(correctIndex)과 목표 자리(target)의 선택지를 맞바꾼다. 나머지 순서는 그대로 둔다.
    const notes = remapNotes(
      q.wrongAnswerNotes,
      q.choices.length,
      q.correctIndex,
      q.correctIndex,
      target,
    );
    if (!notes.ok) {
      skipped.push(entry.index);
      return;
    }

    q.choices[target] = answer;
    q.choices[q.correctIndex] = occupant;
    q.correctIndex = target;
    if (q.wrongAnswerNotes != null) q.wrongAnswerNotes = notes.notes;
    moved += 1;
  });

  return { items: result, moved, skipped: skipped.sort((a, b) => a - b) };
}
