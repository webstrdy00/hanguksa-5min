export interface PepperVersion {
  version: number;
  secret: string;
}

/**
 * `버전:시크릿,버전:시크릿` 형식을 파싱한다.
 * 형식이 깨지면 조용히 무시하지 않고 즉시 실패시킨다. 회전 설정 오타는 계정 유실로 이어진다.
 */
export function parsePreviousPeppers(raw: string | undefined): PepperVersion[] {
  if (raw == null || raw.trim().length === 0) return [];

  return raw.split(',').map((entry) => {
    const separatorIndex = entry.indexOf(':');
    if (separatorIndex <= 0) {
      throw new Error(
        'SERVER_PEPPER_PREVIOUS 형식이 올바르지 않습니다. `버전:시크릿` 이어야 합니다.',
      );
    }

    const version = Number(entry.slice(0, separatorIndex).trim());
    const secret = entry.slice(separatorIndex + 1).trim();

    if (!Number.isInteger(version) || version < 1) {
      throw new Error('SERVER_PEPPER_PREVIOUS 의 버전은 1 이상의 정수여야 합니다.');
    }
    if (secret.length === 0) {
      throw new Error('SERVER_PEPPER_PREVIOUS 의 시크릿이 비어 있습니다.');
    }

    return { version, secret };
  });
}

/**
 * 같은 버전 번호에 서로 다른 시크릿이 있으면 true.
 * pepper 를 바꾸면서 SERVER_PEPPER_VERSION 을 올리지 않은 경우다. 그대로 뜨면 이전 pepper 를
 * 찾아보지 않아 기존 사용자가 새 계정으로 갈라진다.
 */
export function hasPepperVersionConflict(
  current: PepperVersion,
  previous: readonly PepperVersion[],
): boolean {
  const secretByVersion = new Map([[current.version, current.secret]]);
  for (const pepper of previous) {
    const known = secretByVersion.get(pepper.version);
    if (known != null && known !== pepper.secret) return true;
    secretByVersion.set(pepper.version, pepper.secret);
  }
  return false;
}
