/**
 * 프론트엔드 테스트 setup.
 *
 * jsdom 에 없는 브라우저 API 만 최소로 채운다.
 * 실제 동작을 흉내 내는 것이 목적이 아니라 렌더링이 깨지지 않게 하는 것이 목적이다.
 */
import { configure } from '@testing-library/react';
import { vi } from 'vitest';

// api/client.ts 는 모듈을 불러올 때 API 주소를 읽는다. 테스트 파일 안의 stubEnv 는 그보다 늦어
// 로컬 `.env`(운영 주소)나 CI 의 빈 값이 그대로 쓰이므로, 모든 모듈보다 먼저 고정한다.
vi.stubEnv('VITE_API_BASE_URL', 'http://test.local');

// 전체 검사(백엔드와 동시 실행)에서는 쿼리 응답 렌더가 기본 1초를 넘기도 한다.
// 기다리는 시간만 늘린다. 테스트 제한(5초)보다 짧게 둬서 실패하면 어떤 화면이었는지 남긴다.
configure({ asyncUtilTimeout: 3_000 });
if (typeof globalThis.matchMedia !== 'function') {
  Object.defineProperty(globalThis, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

if (typeof Element.prototype.scrollIntoView !== 'function') {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    writable: true,
    value: () => undefined,
  });
}

if (typeof globalThis.scrollTo !== 'function') {
  Object.defineProperty(globalThis, 'scrollTo', { writable: true, value: () => undefined });
}
