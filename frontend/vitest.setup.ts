/**
 * 프론트엔드 테스트 setup.
 *
 * jsdom 에 없는 브라우저 API 만 최소로 채운다.
 * 실제 동작을 흉내 내는 것이 목적이 아니라 렌더링이 깨지지 않게 하는 것이 목적이다.
 */
import { configure } from '@testing-library/react';

// 전체 검사(백엔드와 동시 실행)에서는 쿼리 응답 렌더가 기본 1초를 넘기도 한다.
// 기다리는 시간만 늘린다. 끝내 나타나지 않으면 그대로 실패한다.
configure({ asyncUtilTimeout: 5_000 });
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
