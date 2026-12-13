import { Device } from '@apps-in-toss/web-framework';

/** 공개 개인정보처리방침. 운영 서버의 HTTPS 입구가 정적 페이지로 제공한다. */
export const PRIVACY_POLICY_URL = 'https://hanguksa-api.linkfilebox.com/privacy';

/**
 * 법률 고지용 외부 링크라 토스 SDK의 openURL로 연다.
 * 도메인 멤버를 지원하지 않는 토스 앱 버전이면 일반 웹 링크로 연다.
 */
export async function openPrivacyPolicy(): Promise<void> {
  try {
    await Device.openURL(PRIVACY_POLICY_URL);
  } catch {
    window.open(PRIVACY_POLICY_URL, '_blank', 'noopener,noreferrer');
  }
}
