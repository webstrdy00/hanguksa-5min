/**
 * 학습 알림으로 들어왔는지 (AGENTS §9 #23).
 *
 * 콘솔 정기 발송 캠페인의 이동 URL 을 `intoss://hanguksa5min?from=daily_push` 로 둔다.
 * 첫 화면 분기(`/` → `/onboarding`)가 주소를 바꾸기 전에 앱 시작 시 한 번만 읽어 둔다.
 *
 * 쓰임: 알림을 받는 사람은 목표를 고른 뒤 설정에서 동의한 사람뿐이다. 그런데 알림으로 들어와
 * 목표가 없는 첫 화면을 보면, 데이터를 삭제한 뒤에도 토스가 알림을 계속 보내고 있다는 뜻이다.
 * 앱은 그 동의를 철회할 수 없으므로 온보딩에서 끄는 경로를 알려 준다.
 * 지표나 서버로 보내지 않는다.
 */
export const DAILY_PUSH_ENTRY = 'daily_push';

let fromDailyPush = false;

export function captureEntrySource(search: string): void {
  fromDailyPush = new URLSearchParams(search).get('from') === DAILY_PUSH_ENTRY;
}

export function enteredFromDailyPush(): boolean {
  return fromDailyPush;
}
