import { describe, expect, it } from 'vitest';
import { CHOICE_LABELS } from '../domain/questions.ts';
import { rebalance, type RebalanceQuestion } from './rebalance-choices.ts';

const CHOICES = ['가', '나', '다', '라', '마'];

function question(prompt: string, correctIndex: number, notes?: unknown): RebalanceQuestion {
  const base: RebalanceQuestion = { prompt, choices: [...CHOICES], correctIndex };
  if (notes !== undefined) base.wrongAnswerNotes = notes;
  return base;
}

/** 모든 오답 선택지에 "{번호} {선택지} 해설" 형태의 해설을 단다. */
function labelledNotes(correctIndex: number): string[] {
  return CHOICES.flatMap((choice, index) =>
    index === correctIndex ? [] : [`${CHOICE_LABELS[index]} ${choice} 해설`],
  );
}

/** 해설 번호가 가리키는 선택지가 해설 본문의 선택지와 같은지 */
function notesMatchChoices(q: RebalanceQuestion): boolean {
  const notes = q.wrongAnswerNotes as string[];
  return notes.every((note) => {
    const index = CHOICE_LABELS.findIndex((label) => note.startsWith(label));
    return index !== q.correctIndex && note === `${CHOICE_LABELS[index]} ${q.choices[index]} 해설`;
  });
}

describe('rebalance', () => {
  it('정답을 옮긴 모든 원래·목표 자리 조합에서 해설 번호가 같은 선택지를 따라간다', () => {
    // 해시 순서와 얽히지 않도록 원래 정답 위치를 고정 시드 수열로 섞는다.
    let seed = 7;
    const items = Array.from({ length: 250 }, (_, index) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const correct = Math.floor(seed / 65536) % 5;
      return question(`문항 ${index}`, correct, labelledNotes(correct));
    });

    const { items: fixed, moved, skipped } = rebalance(items);

    expect(skipped).toEqual([]);
    expect(moved).toBeGreaterThan(0);
    const pairs = new Set<string>();
    fixed.forEach((q, index) => {
      const original = items[index]!;
      pairs.add(`${original.correctIndex}->${q.correctIndex}`);
      expect(q.choices[q.correctIndex]).toBe(original.choices[original.correctIndex]);
      expect(notesMatchChoices(q)).toBe(true);
      // 해설은 번호 순서로 정렬된다.
      const labels = (q.wrongAnswerNotes as string[]).map((note) =>
        CHOICE_LABELS.findIndex((label) => note.startsWith(label)),
      );
      expect(labels).toEqual([...labels].sort((a, b) => a - b));
    });
    expect(pairs.size).toBe(25);
  });

  it('정답 위치를 0~4 에 고르게 배분한다', () => {
    const items = Array.from({ length: 50 }, (_, index) => question(`문항 ${index}`, 0));
    const counts = [0, 0, 0, 0, 0];
    for (const q of rebalance(items).items) counts[q.correctIndex]! += 1;
    expect(counts).toEqual([10, 10, 10, 10, 10]);
  });

  it('해설이 없는 문항은 그대로 옮긴다', () => {
    const items = Array.from({ length: 10 }, (_, index) => question(`문항 ${index}`, 0));
    const { items: fixed, skipped } = rebalance(items);
    expect(skipped).toEqual([]);
    expect(fixed.every((q) => !('wrongAnswerNotes' in q))).toBe(true);
  });

  it.each([
    ['번호가 없는 해설', ['번호 없는 해설']],
    ['번호가 겹치는 해설', ['② 하나', '② 둘']],
    ['정답 번호에 달린 해설', ['① 정답에 달린 해설']],
    ['문자열이 아닌 해설', [{ text: '② 객체' }]],
    ['배열이 아닌 해설', '② 문자열 하나'],
  ])('%s 는 추측해서 옮기지 않는다', (_, notes) => {
    // 정답이 0 이므로 10개 중 8개는 다른 자리로 옮겨야 한다.
    const items = Array.from({ length: 10 }, (_, index) => question(`문항 ${index}`, 0, notes));
    const { items: fixed, moved, skipped } = rebalance(items);

    expect(moved).toBe(0);
    expect(skipped.length).toBe(8);
    fixed.forEach((q, index) => {
      expect(q.correctIndex).toBe(0);
      expect(q.choices).toEqual(items[index]!.choices);
      expect(q.wrongAnswerNotes).toEqual(notes);
    });
  });

  it('같은 입력이면 같은 결과를 낸다', () => {
    const items = Array.from({ length: 20 }, (_, index) =>
      question(`문항 ${index}`, index % 5, labelledNotes(index % 5)),
    );
    expect(rebalance(items)).toEqual(rebalance(items));
  });
});
