import { ERA_LABELS } from '../api/types.ts';

/**
 * 오답노트 필터를 주소로 주고받는다.
 * 학습현황·결과 화면이 특정 시대 오답노트로 바로 보낼 때 쓴다 (IMPROVEMENTS #6).
 * 화면 모듈을 직접 import 하면 지연 로딩 청크가 합쳐지므로 경로만 따로 둔다.
 */

export type WrongNotesTab = 'unreviewed' | 'reviewed' | 'all';

const TAB_VALUES: readonly WrongNotesTab[] = ['unreviewed', 'reviewed', 'all'];

// `in` 은 toString 같은 프로토타입 이름도 참으로 본다.
const isEra = (value: string): boolean => Object.prototype.hasOwnProperty.call(ERA_LABELS, value);

export function wrongNotesPath(era?: string): string {
  if (era == null || !isEra(era)) return '/wrong-notes';
  return `/wrong-notes?${new URLSearchParams({ era }).toString()}`;
}

/** 주소의 값은 사용자가 바꿀 수 있으므로 알려진 값만 받는다. */
export function parseWrongNotesFilter(params: URLSearchParams): {
  tab: WrongNotesTab;
  era: string | null;
} {
  const tab = params.get('tab');
  const era = params.get('era');
  return {
    tab: TAB_VALUES.find((value) => value === tab) ?? 'unreviewed',
    era: era != null && isEra(era) ? era : null,
  };
}
