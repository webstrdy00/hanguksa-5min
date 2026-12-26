import { BlockList, isIP } from 'node:net';

/**
 * 프록시 신뢰 범위 (AGENTS.md §3, §7: 클라이언트가 보낸 식별·IP 정보를 신뢰하지 않는다).
 *
 * request.ip 는 bootstrap IP 레이트리밋 · 관리자 레이트리밋 fallback 키 · ADMIN_IP_ALLOWLIST 가 쓴다.
 * `trustProxy: true` 는 X-Forwarded-For 의 가장 왼쪽(클라이언트가 직접 쓸 수 있는) 값을 쓰므로 금지한다.
 *
 * Fastify 5.12.6 은 숫자 trustProxy(단수만 지정)를 안전 실패(헤더 전부 무시)로 처리한다.
 * 그러면 Render 뒤에서는 모든 사용자가 프록시 주소 하나로 묶이므로, 단수와 (선택) 프록시 대역을
 * 함께 검사하는 함수로 넘긴다. Fastify 는 소켓 주소를 hop 0 으로 시작해 오른쪽부터 한 칸씩 묻고,
 * 신뢰한 hop 의 바로 왼쪽 주소를 클라이언트로 본다.
 */

export interface ProxyTrustConfig {
  /** 앱 앞의 신뢰 프록시 단수. 0 이면 소켓 주소만 쓴다. */
  hops: number;
  /** 지정하면 신뢰 hop 의 주소가 이 대역 안이어야 한다. 비어 있으면 단수만 본다. */
  cidrs: readonly ProxyCidr[];
}

export interface ProxyCidr {
  address: string;
  prefix: number;
  family: 'ipv4' | 'ipv6';
}

export type ProxyTrustFn = (address: string, hop: number) => boolean;

/** 쉼표로 구분한 IP 또는 IP/prefix 목록. 형식이 틀리면 값 없이 키 이름만 담아 던진다. */
export function parseProxyCidrs(raw: string | undefined): ProxyCidr[] {
  if (raw == null) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map(parseProxyCidr);
}

function parseProxyCidr(entry: string): ProxyCidr {
  const [address = '', prefixText, extra] = entry.split('/');
  const version = isIP(address);
  if (version === 0 || extra != null) throw invalidCidr();
  const family = version === 4 ? 'ipv4' : 'ipv6';
  const maxPrefix = version === 4 ? 32 : 128;
  if (prefixText == null) return { address, prefix: maxPrefix, family };
  if (!/^\d{1,3}$/.test(prefixText)) throw invalidCidr();
  const prefix = Number(prefixText);
  if (prefix > maxPrefix) throw invalidCidr();
  return { address, prefix, family };
}

function invalidCidr(): Error {
  return new Error('TRUST_PROXY_CIDRS: IP 또는 IP/prefix 를 쉼표로 구분해 주세요.');
}

/** `::ffff:10.0.0.1` 같은 IPv4-mapped 주소를 IPv4 로 본다. */
function normalize(address: string): { address: string; family: 'ipv4' | 'ipv6' } | null {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  const candidate = mapped?.[1] ?? address;
  const version = isIP(candidate);
  if (version === 0) return null;
  return { address: candidate, family: version === 4 ? 'ipv4' : 'ipv6' };
}

/** Fastify `trustProxy` 에 그대로 넘길 값. 0단이면 false(프록시 헤더를 전혀 읽지 않음). */
export function createProxyTrust(config: ProxyTrustConfig): false | ProxyTrustFn {
  if (config.hops <= 0) return false;
  const { hops } = config;

  if (config.cidrs.length === 0) {
    return (_address, hop) => hop < hops;
  }

  const allowed = new BlockList();
  for (const cidr of config.cidrs) {
    allowed.addSubnet(cidr.address, cidr.prefix, cidr.family);
  }
  return (address, hop) => {
    if (hop >= hops) return false;
    const peer = normalize(address);
    return peer != null && allowed.check(peer.address, peer.family);
  };
}
