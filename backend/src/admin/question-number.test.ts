import { expect, it } from 'vitest';
import { questionByNumber } from './question-number.ts';

it('검수 시트에 찍힌 번호(1부터)로 문항을 찾는다', () => {
  expect(questionByNumber(['첫째', '둘째'], '1')).toBe('첫째');
  expect(questionByNumber(['첫째', '둘째'], '2')).toBe('둘째');
});

it.each(['0', '3', '-1', '1.5', 'x', ''])('없는 번호 "%s" 는 중단한다', (key) => {
  expect(() => questionByNumber(['첫째', '둘째'], key)).toThrow(/범위/);
});
