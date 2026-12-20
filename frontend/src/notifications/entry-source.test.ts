import { afterEach, expect, it } from 'vitest';
import { captureEntrySource, enteredFromDailyPush } from './entry-source.ts';

afterEach(() => {
  captureEntrySource('');
});

it.each([
  ['?from=daily_push', true],
  ['?utm=x&from=daily_push', true],
  ['', false],
  ['?from=daily_push_old', false],
  ['?from=share', false],
  ['?From=daily_push', false],
])('진입 주소 %s 는 학습 알림 진입 %s 로 본다', (search, expected) => {
  captureEntrySource(search);
  expect(enteredFromDailyPush()).toBe(expected);
});

it('다시 읽으면 이전 값을 덮어쓴다', () => {
  captureEntrySource('?from=daily_push');
  captureEntrySource('');
  expect(enteredFromDailyPush()).toBe(false);
});
