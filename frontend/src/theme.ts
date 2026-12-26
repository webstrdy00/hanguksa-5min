/**
 * 프론트엔드 공통 색·글꼴·표기 토큰.
 *
 * TDS 런타임 없이(번들·시작시간 제약, main.tsx 참고) 일관된 색 대비와 타이포를 유지한다.
 * - primary(#3182f6): 큰 버튼(17px 굵게, 3:1 기준 충족)과 apps-in-toss.config.ts 브랜드색 유지.
 * - primaryAccessible(#1b64da): 13~15px 일반 텍스트·링크·7일 칸 배경(5.41:1, WCAG AA 4.5:1 충족).
 */
export const colors = {
  textPrimary: '#191f28',
  textStrong: '#333d4b',
  textSecondary: '#4e5968',
  surface: '#ffffff',
  surfaceSubtle: '#f9fafb',
  surfaceMuted: '#f2f4f6',
  surfaceAccent: '#f0f6ff',
  surfaceCorrect: '#e8f3ff',
  surfaceWarning: '#fff8e1',
  surfaceDanger: '#fff5f5',
  surfaceDangerTag: '#fff0f0',
  border: '#e5e8eb',
  borderStrong: '#d1d6db',
  borderDanger: '#f4c7c3',
  primary: '#3182f6',
  primaryAccessible: '#1b64da',
  danger: '#c23934',
  warningText: '#8a6100',
  disabledBg: '#e5e8eb',
  disabledText: '#4e5968',
  white: '#ffffff',
  backdrop: 'rgba(0, 0, 0, 0.4)',
} as const;

/** 선택지 원문자 번호 (02 UX §2). 장식으로 쓸 때 aria-hidden="true" 와 함께 사용한다. */
export const CHOICE_NUMBERS = ['①', '②', '③', '④', '⑤'] as const;

export function choiceNumber(index: number): string {
  return CHOICE_NUMBERS[index] ?? `${index + 1}.`;
}

const kstDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short' });

/** 서버의 UTC 시각을 한국 날짜(YYYY-MM-DD)로 보여 준다. */
export function formatKstDate(iso: string): string {
  return kstDate.format(new Date(iso));
}

/** 서버가 내려준 남은 일수(KST 기준)를 화면 문구로 바꾼다. 당일(0)에 "D-0"을 그대로 노출하지 않는다. */
export function formatDday(dday: number): string {
  if (dday === 0) return '오늘 시험';
  if (dday < 0) return '종료된 시험';
  return `D-${dday}`;
}
