/**
 * 교체맵의 문항 번호로 문항을 찾는다.
 * 검수 시트(review:sheet)에 #1 부터 찍히는 번호와 같다. 배열 순번을 쓰면 바로 다음 문항이 바뀐다.
 */
export function questionByNumber<T>(items: readonly T[], key: string): T {
  const number = Number(key);
  const question = Number.isInteger(number) ? items[number - 1] : undefined;
  if (question == null) {
    throw new Error(`문항 번호 #${key} 이 범위를 벗어났습니다 (1~${items.length}).`);
  }
  return question;
}
