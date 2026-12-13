import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import { createProxyTrust, parseProxyCidrs } from './trust-proxy.ts';
import type { AppInstance } from './types.ts';

/**
 * 클라이언트 IP 판정 (AGENTS.md §3: 클라이언트가 보낸 식별·IP 정보를 신뢰하지 않는다).
 *
 * request.ip 는 bootstrap IP 레이트리밋, 관리자 레이트리밋 fallback 키, ADMIN_IP_ALLOWLIST 가 쓴다.
 * 클라이언트가 X-Forwarded-For 를 직접 넣어 이 값을 바꿀 수 있으면 세 장치가 모두 무력화된다.
 *
 * 테스트 IP 는 문서용 대역(RFC 5737 / RFC 3849)만 쓴다.
 */

const CLIENT_IP = '198.51.100.7';
const SPOOFED_IP = '203.0.113.99';
const PROXY_IP = '10.0.0.5';

let app: AppInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function appWithIpProbe(options: Parameters<typeof buildApp>[0] = {}): Promise<AppInstance> {
  const instance = await buildApp(options);
  instance.get('/__test/ip', (request) => Promise.resolve({ ip: request.ip }));
  await instance.ready();
  return instance;
}

async function observedIp(
  instance: AppInstance,
  remoteAddress: string,
  forwardedFor?: string,
): Promise<string> {
  const response = await instance.inject({
    method: 'GET',
    url: '/__test/ip',
    remoteAddress,
    headers: forwardedFor == null ? {} : { 'x-forwarded-for': forwardedFor },
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ ip: string }>().ip;
}

describe('기본 설정 (프록시 신뢰 없음)', () => {
  it('직접 접속한 클라이언트가 보낸 X-Forwarded-For 는 request.ip 를 바꾸지 못한다', async () => {
    app = await appWithIpProbe();

    expect(await observedIp(app, CLIENT_IP, SPOOFED_IP)).toBe(CLIENT_IP);
    expect(await observedIp(app, CLIENT_IP, `${SPOOFED_IP}, 192.0.2.1`)).toBe(CLIENT_IP);
  });

  it('X-Forwarded-For 를 바꿔 가며 보내도 bootstrap IP 레이트리밋을 피하지 못한다', async () => {
    app = await buildApp();
    await app.ready();

    // 잘못된 본문이라 DB/식별키 검증까지 가지 않고 400 으로 끝난다. 레이트리밋은 그보다 먼저 건다.
    const send = (n: number) =>
      app!.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        remoteAddress: CLIENT_IP,
        headers: { 'x-forwarded-for': `203.0.113.${n % 250}` },
        payload: {},
      });

    for (let n = 0; n < 60; n++) {
      expect((await send(n)).statusCode).toBe(400);
    }
    const limited = await send(60);
    expect(limited.statusCode).toBe(429);
    expect(limited.json<{ code: string }>().code).toBe('RATE_LIMITED');
  });
});

describe('신뢰 프록시 1단 (Render / cloudflared)', () => {
  it('프록시가 덧붙인 가장 오른쪽 주소를 쓰고, 클라이언트가 앞에 넣은 값은 무시한다', async () => {
    app = await appWithIpProbe({ proxyTrust: { hops: 1, cidrs: [] } });

    // 프록시는 클라이언트가 보낸 값 뒤에 실제 접속 주소를 덧붙인다.
    expect(await observedIp(app, PROXY_IP, `${SPOOFED_IP}, ${CLIENT_IP}`)).toBe(CLIENT_IP);
    expect(await observedIp(app, PROXY_IP, CLIENT_IP)).toBe(CLIENT_IP);
  });

  it('헤더가 없으면 프록시 주소로 남는다 (임의 값을 만들어 내지 않는다)', async () => {
    app = await appWithIpProbe({ proxyTrust: { hops: 1, cidrs: [] } });

    expect(await observedIp(app, PROXY_IP)).toBe(PROXY_IP);
  });

  it('프록시 대역을 지정하면 그 밖에서 직접 들어온 요청의 헤더는 무시한다', async () => {
    app = await appWithIpProbe({
      proxyTrust: { hops: 1, cidrs: parseProxyCidrs('127.0.0.1,::1') },
    });

    // cloudflared 는 같은 호스트(loopback)에서 붙는다.
    expect(await observedIp(app, '127.0.0.1', `${SPOOFED_IP}, ${CLIENT_IP}`)).toBe(CLIENT_IP);
    expect(await observedIp(app, '::ffff:127.0.0.1', CLIENT_IP)).toBe(CLIENT_IP);
    // 공개 포트로 직접 들어와 헤더를 위조한 경우.
    expect(await observedIp(app, CLIENT_IP, SPOOFED_IP)).toBe(CLIENT_IP);
  });

  it('레이트리밋 키는 위조 헤더가 아니라 프록시가 확인한 클라이언트 주소를 따른다', async () => {
    app = await buildApp({ proxyTrust: { hops: 1, cidrs: [] } });
    await app.ready();

    const send = (clientIp: string, n: number) =>
      app!.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        remoteAddress: PROXY_IP,
        headers: { 'x-forwarded-for': `203.0.113.${n % 250}, ${clientIp}` },
        payload: {},
      });

    for (let n = 0; n < 60; n++) {
      expect((await send(CLIENT_IP, n)).statusCode).toBe(400);
    }
    expect((await send(CLIENT_IP, 60)).statusCode).toBe(429);
    // 같은 프록시 뒤의 다른 클라이언트는 별도 버킷이다.
    expect((await send('198.51.100.8', 61)).statusCode).toBe(400);
  });
});

describe('createProxyTrust', () => {
  it('hops 0 은 프록시를 전혀 신뢰하지 않는다', () => {
    expect(createProxyTrust({ hops: 0, cidrs: [] })).toBe(false);
  });

  it('지정한 단수까지만 신뢰한다', () => {
    const trust = createProxyTrust({ hops: 2, cidrs: [] });
    if (trust === false) throw new Error('expected trust function');
    expect(trust(PROXY_IP, 0)).toBe(true);
    expect(trust(PROXY_IP, 1)).toBe(true);
    expect(trust(PROXY_IP, 2)).toBe(false);
  });

  it('대역이 있으면 hop 안이라도 대역 밖 주소는 신뢰하지 않는다', () => {
    const trust = createProxyTrust({ hops: 1, cidrs: parseProxyCidrs('10.0.0.0/8, fd00::/8') });
    if (trust === false) throw new Error('expected trust function');
    expect(trust('10.20.30.40', 0)).toBe(true);
    expect(trust('::ffff:10.20.30.40', 0)).toBe(true);
    expect(trust('fd12::1', 0)).toBe(true);
    expect(trust(CLIENT_IP, 0)).toBe(false);
    expect(trust('not-an-ip', 0)).toBe(false);
  });
});

describe('parseProxyCidrs', () => {
  it('비어 있으면 빈 목록이다', () => {
    expect(parseProxyCidrs(undefined)).toEqual([]);
    expect(parseProxyCidrs(' , ')).toEqual([]);
  });

  it.each(['10.0.0.0/33', 'fd00::/129', '10.0.0', 'example.com', '10.0.0.0/8/1', '10.0.0.0/'])(
    '잘못된 항목 %s 은 거부한다',
    (entry) => {
      expect(() => parseProxyCidrs(entry)).toThrow(/TRUST_PROXY_CIDRS/);
    },
  );
});
