import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { analytics, openURL } = vi.hoisted(() => ({
  analytics: { log: vi.fn(), screen: vi.fn(), click: vi.fn(), impression: vi.fn() },
  openURL: vi.fn(),
}));
vi.mock('@apps-in-toss/web-framework', () => ({ Analytics: analytics, Device: { openURL } }));

const { CivilServiceGuide, HISTORY_EXAM_SITE_URL } = await import('./CivilServiceGuide.tsx');

beforeEach(() => {
  for (const fn of Object.values(analytics)) fn.mockReset().mockResolvedValue(undefined);
  openURL.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('9급 공채 한국사 대체 기준과 인정 기준일 확인을 날짜 없이 안내한다', () => {
  render(<CivilServiceGuide />);

  expect(screen.getByRole('heading', { name: '9급 공채를 준비하고 있다면' })).toBeTruthy();
  const text = screen.getByText(/한능검 3급 이상으로 대체돼요/).textContent ?? '';
  // 군무원 9급은 기준이 달라 국가직·지방직이라고 범위를 밝힌다.
  expect(text).toMatch(/국가직·지방직 9급 공채 한국사/);
  expect(text).toMatch(/필기시험 전날까지 등급이 발표된 시험이 인정돼요/);
  expect(text).toMatch(/필기일은 시험마다 다르니 응시할 시험 공고를 확인/);
  // 기준일은 시험마다 공고로 정해진다. 번들에 날짜를 넣지 않는다 (09 §3).
  expect(text).not.toMatch(/\d+\s*[/월.]\s*\d+/);
  // 합격 보장·불안 자극 표현을 쓰지 않는다 (AGENTS §1).
  expect(text).not.toMatch(/합격|막차|놓치/);
});

it('공식 사이트를 토스 SDK로 열고 클릭만 지표로 남긴다', async () => {
  openURL.mockResolvedValue(undefined);
  const fallback = vi.spyOn(window, 'open').mockReturnValue(null);
  render(<CivilServiceGuide />);

  await userEvent.click(screen.getByRole('button', { name: '공식 사이트에서 접수 일정 보기' }));

  expect(HISTORY_EXAM_SITE_URL).toBe('https://www.historyexam.go.kr/');
  expect(openURL).toHaveBeenCalledExactlyOnceWith(HISTORY_EXAM_SITE_URL);
  expect(fallback).not.toHaveBeenCalled();
  expect(analytics.click).toHaveBeenCalledExactlyOnceWith({
    log_name: 'click_exam_official_site',
  });
});

it('토스 SDK로 열 수 없으면 일반 웹 링크로 연다', async () => {
  openURL.mockRejectedValue(
    Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_APP_VERSION' }),
  );
  const fallback = vi.spyOn(window, 'open').mockReturnValue(null);
  render(<CivilServiceGuide />);

  await userEvent.click(screen.getByRole('button', { name: '공식 사이트에서 접수 일정 보기' }));

  await vi.waitFor(() =>
    expect(fallback).toHaveBeenCalledWith(HISTORY_EXAM_SITE_URL, '_blank', 'noopener,noreferrer'),
  );
});
