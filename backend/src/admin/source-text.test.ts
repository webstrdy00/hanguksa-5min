import { expect, it } from 'vitest';
import { extractClaims, htmlToText } from './source-text.ts';

it('화·효·흥으로 시작하는 고유명사도 온전히 뽑는다', () => {
  expect(extractClaims('흥선대원군 의화단 화폐 효종 신민회')).toEqual([
    '흥선대원군',
    '의화단',
    '화폐',
    '효종',
    '신민회',
  ]);
});

it('HTML 에서 본문만 남기고 문자 참조를 글자로 바꾼다', () => {
  const html = `
    <header>메뉴 고려</header>
    <script>var a = '조선';</script>
    <p>&#xC878;&#50629; <b>과거제</b>&nbsp;&amp;&nbsp;음서</p>
    <!-- 주석 -->
    <footer>바닥글</footer>`;
  expect(htmlToText(html)).toBe('졸업 과거제 & 음서');
});
