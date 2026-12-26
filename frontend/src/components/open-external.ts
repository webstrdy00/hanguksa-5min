import { Device } from '@apps-in-toss/web-framework';

/**
 * 공식 사이트·법률 고지 같은 외부 웹페이지를 토스 SDK의 openURL로 연다.
 * 도메인 멤버를 지원하지 않는 토스 앱 버전이면 일반 웹 링크로 연다.
 */
export async function openExternalUrl(url: string): Promise<void> {
  try {
    await Device.openURL(url);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
