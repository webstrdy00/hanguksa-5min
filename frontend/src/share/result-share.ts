import { Share } from '@apps-in-toss/web-framework';

/**
 * 오늘 결과 공유 (05 §1 사용자 확정 2026-12-19, AGENTS §9 #22).
 *
 * 이 어댑터가 사용하는 SDK 도메인 API (설치된 3.12.1 타입 정의 확인):
 *   Share.createLink({ path, ogImageUrl? }): Promise<string>
 *   Share.sendMessage({ message }): Promise<void>
 *
 * 규칙:
 * - 사용자가 버튼을 누를 때만 호출한다. 자동 공유·공유 리워드·받은 사람 추적은 없다.
 * - 문구에는 완료 사실과 연속 학습 일수만 담는다. 점수·틀린 시대·목표 급수·문항 내용은 넣지 않는다.
 * - 불안 자극이나 합격 보장 표현을 쓰지 않는다 (07 §7).
 */

export const SHARE_PATH = 'intoss://hanguksa5min';

/** 링크를 만들지 못했을 때도 찾아올 수 있게 검색어를 안내한다. */
const SEARCH_HINT = "토스에서 '한능검 5분'을 검색해 보세요.";

export function buildShareMessage(streakDays: number | undefined, link: string | null): string {
  const lines = ['한능검 5분으로 오늘의 한국사 5문제를 풀었어요.'];
  if (streakDays != null && Number.isInteger(streakDays) && streakDays > 1) {
    lines.push(`${streakDays}일째 이어서 공부하고 있어요.`);
  }
  lines.push(link != null ? `하루 5분, 같이 풀어 봐요.\n${link}` : SEARCH_HINT);
  return lines.join('\n');
}

/**
 * 공유 창을 연다. 링크 생성이 실패하면 검색 안내 문구로 대신 공유한다.
 * 공유 창 자체를 열 수 없으면 오류를 던진다(화면이 안내를 보여 준다).
 */
export async function shareDailyResult(streakDays: number | undefined): Promise<void> {
  let link: string | null = null;
  try {
    const created = await Share.createLink({ path: SHARE_PATH });
    link = created.length > 0 ? created : null;
  } catch {
    link = null;
  }
  await Share.sendMessage({ message: buildShareMessage(streakDays, link) });
}
