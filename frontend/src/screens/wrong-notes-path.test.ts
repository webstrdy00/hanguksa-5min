import { expect, it } from 'vitest';
import { parseWrongNotesFilter, wrongNotesPath } from './wrong-notes-path.ts';

it('알려진 시대만 주소에 담는다', () => {
  expect(wrongNotesPath('goryeo')).toBe('/wrong-notes?era=goryeo');
  expect(wrongNotesPath(undefined)).toBe('/wrong-notes');
  expect(wrongNotesPath('unknown')).toBe('/wrong-notes');
  expect(wrongNotesPath('toString')).toBe('/wrong-notes');
});

it.each([
  ['?era=modern&tab=all', { tab: 'all', era: 'modern' }],
  ['?tab=reviewed', { tab: 'reviewed', era: null }],
  ['', { tab: 'unreviewed', era: null }],
  ['?era=hasOwnProperty&tab=__proto__', { tab: 'unreviewed', era: null }],
  ['?era=MODERN&tab=ALL', { tab: 'unreviewed', era: null }],
])('주소 %s 를 안전한 필터로 읽는다', (search, expected) => {
  expect(parseWrongNotesFilter(new URLSearchParams(search))).toEqual(expected);
});
