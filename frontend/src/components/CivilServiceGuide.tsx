import { trackClick } from '../analytics/events.ts';
import { colors } from '../theme.ts';
import { MIN_TOUCH_SIZE } from './common.tsx';
import { openExternalUrl } from './open-external.ts';

/** 한국사능력검정시험 공식 사이트. 접수·응시요강은 앱이 아니라 여기서 확인한다. */
export const HISTORY_EXAM_SITE_URL = 'https://www.historyexam.go.kr/';

/**
 * 심화 3급 목표 홈에 두는 9급 공채 안내.
 *
 * 2027년부터 국가직·지방직 9급 공채 한국사가 한능검 3급 이상으로 대체된다(인사혁신처·행정안전부 2025-07-02).
 * 군무원 9급은 기준이 4급 이상이라 범위를 국가직·지방직으로 밝힌다.
 * 인정 기준일은 시험마다 공고로 정해지므로 날짜를 번들에 넣지 않고 공고 확인만 안내한다 (09 §3).
 * 접수는 흉내 내지 않고 공식 사이트로만 보낸다 (AGENTS §1).
 */
export function CivilServiceGuide(): JSX.Element {
  return (
    <div
      style={{
        marginTop: 20,
        padding: 16,
        borderRadius: 12,
        background: colors.surfaceSubtle,
      }}
    >
      <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>9급 공채를 준비하고 있다면</h2>
      <p
        style={{
          margin: '6px 0 0',
          color: colors.textSecondary,
          fontSize: 15,
          lineHeight: 1.6,
        }}
      >
        국가직·지방직 9급 공채 한국사는 한능검 3급 이상으로 대체돼요. 필기시험 전날까지 등급이
        발표된 시험이 인정돼요. 필기일은 시험마다 다르니 응시할 시험 공고를 확인해 주세요.
      </p>
      <button
        type="button"
        onClick={() => {
          trackClick('exam_official_site');
          void openExternalUrl(HISTORY_EXAM_SITE_URL);
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          minHeight: MIN_TOUCH_SIZE,
          padding: 0,
          border: 'none',
          background: 'none',
          color: colors.primaryAccessible,
          fontSize: 15,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        공식 사이트에서 접수 일정 보기
      </button>
    </div>
  );
}
