import { openExternalUrl } from '../components/open-external.ts';

/** 공개 개인정보처리방침. 운영 서버의 HTTPS 입구가 정적 페이지로 제공한다. */
export const PRIVACY_POLICY_URL = 'https://hanguksa-api.linkfilebox.com/privacy';

/** 법률 고지용 외부 링크라 토스 SDK의 openURL로 연다. */
export function openPrivacyPolicy(): Promise<void> {
  return openExternalUrl(PRIVACY_POLICY_URL);
}
