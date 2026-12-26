/**
 * 출처 대조에 쓰는 글 처리 (04 §3 ②).
 */

/*
 * 검증 대상은 **고유명사와 연도**만이다.
 *
 * 서술어("받아들이고", "세워", "폈다")는 문서마다 표현이 달라
 * 출처에 없는 게 당연하다. 이걸 세면 전부 오탐이 된다.
 * 사실 환각은 연도·인물·제도 이름에서 나므로 거기에만 집중한다.
 */
const PREDICATE_ENDINGS =
  /(다|고|서|며|으며|기|음|함|였|았|되|하|는|는다|습니다|입니다|했다|됐다|이다|한다|진다|난다|난|된|한|된다)$/;

export function extractClaims(text: string): string[] {
  const years = [...text.matchAll(/\b(\d{3,4})년?\b/g)].map((m) => m[1]!);

  const words = text
    .replace(/[^가-힣0-9·]/g, ' ')
    .split(/\s+/)
    // 숫자가 섞인 제도명(6조, 12목, 22담로)과 2자 이상 명사만 남긴다.
    .filter((t) => t.length >= 2 && !PREDICATE_ENDINGS.test(t));

  return [...new Set([...years, ...words])];
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  middot: '·',
};

/** HTML 문서에서 본문 글만 남긴다. 메뉴·머리말의 낱말이 근거로 잡히지 않게 그 영역은 뺀다. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|header|footer|nav)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
    .replace(/\s+/g, ' ')
    .trim();
}
