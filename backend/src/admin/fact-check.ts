import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { extractClaims, htmlToText } from './source-text.ts';

/**
 * 출처 대조 사실 검증 (04 §3 ②③, 01 §8).
 *
 *   pnpm --filter @hanguksa/backend questions:factcheck -- <문항.json> [--cache=<디렉터리>]
 *
 * AI가 만든 문항의 가장 큰 위험은 사실 환각이다(01 §8 최상위 리스크).
 * 이 도구는 각 문항의 sourceRefs 원문을 받아, 정답과 해설의 **고유명사·연도**가
 * 실제로 그 출처에 나오는지 대조한다.
 *
 * ⚠ 이 검사는 "사실이다"를 증명하지 않는다.
 *    출처에 없는 주장을 골라내 사람이 볼 곳을 좁힐 뿐이다(04 §3 ③).
 *    통과했다고 발행해도 된다는 뜻이 아니다.
 */

interface Question {
  prompt: string;
  choices: string[];
  correctIndex: number;
  explanation: string;
  memoryKeyword?: string;
  sourceRefs?: { title: string; url: string }[];
  [key: string]: unknown;
}

/** 조사를 떼어 낸 어간 후보. "광종은" → "광종" */
function stems(token: string): string[] {
  const out = [token];
  for (const josa of ['은', '는', '이', '가', '을', '를', '의', '에', '과', '와', '으로', '로']) {
    if (token.endsWith(josa) && token.length - josa.length >= 2) {
      out.push(token.slice(0, token.length - josa.length));
    }
  }
  return out;
}

/** 이보다 짧으면 본문을 받지 못한 것으로 본다. */
const MIN_SOURCE_LENGTH = 200;

/** 위키백과는 REST 요약 대신 전체 본문이 필요하다. 위키백과가 아니면 null. */
function wikipediaExtractUrl(url: string): string | null {
  const { hostname, pathname } = new URL(url);
  if (!hostname.endsWith('.wikipedia.org') || !pathname.startsWith('/wiki/')) return null;
  const title = decodeURIComponent(pathname.slice('/wiki/'.length));
  return `https://${hostname}/w/api.php?action=query&prop=extracts&explaintext=1&format=json&redirects=1&titles=${encodeURIComponent(title)}`;
}

async function fetchSource(url: string, cacheDir: string): Promise<string> {
  const file = path.join(cacheDir, `${createHash('sha256').update(url).digest('hex')}.txt`);
  if (existsSync(file)) return readFileSync(file, 'utf8');

  const extractUrl = wikipediaExtractUrl(url);

  /*
   * 위키미디어 API 는 연속 호출을 막는다.
   * 식별 가능한 User-Agent 를 밝히고 간격을 둔다(공식 권장사항).
   * 429 가 나면 기다렸다 다시 보낸다.
   */
  let response: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    response = await fetch(extractUrl ?? url, {
      signal: AbortSignal.timeout(20000),
      headers: {
        'user-agent':
          'hanguksa5min-content-check/1.0 (educational miniapp; contact via app store listing)',
        'accept-encoding': 'gzip',
      },
    });
    if (response.ok) break;
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  if (response == null || !response.ok) throw new Error(`HTTP ${response?.status ?? 'none'}`);

  let text: string;
  if (extractUrl == null) {
    text = htmlToText(await response.text());
  } else {
    const body = (await response.json()) as {
      query?: { pages?: Record<string, { extract?: string }> };
    };
    text = Object.values(body.query?.pages ?? {})
      .map((p) => p.extract ?? '')
      .join('\n');
  }

  // 본문을 못 받은 결과를 저장하면 다음 실행도 계속 '본문 없음'이 된다.
  if (text.length >= MIN_SOURCE_LENGTH) writeFileSync(file, text, 'utf8');
  // 연속 조회 사이에 간격을 둔다. 대량 수집으로 보이면 차단된다.
  await new Promise((r) => setTimeout(r, 1200));
  return text;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const target = args.find((a) => !a.startsWith('--'));
  const cacheDir = (
    args.find((a) => a.startsWith('--cache='))?.split('=')[1] ?? '.factcache'
  ).trim();
  if (target == null) throw new Error('사용법: questions:factcheck -- <문항.json>');

  mkdirSync(cacheDir, { recursive: true });
  const items = JSON.parse(readFileSync(target, 'utf8')) as Question[];

  const report: { number: number; prompt: string; missing: string[]; source: string }[] = [];
  let fetched = 0;

  for (const [index, q] of items.entries()) {
    const ref = q.sourceRefs?.[0];
    if (ref == null) continue;

    let source = '';
    try {
      source = await fetchSource(ref.url, cacheDir);
      fetched += 1;
    } catch {
      report.push({
        number: index + 1,
        prompt: q.prompt.slice(0, 30),
        missing: ['(출처 조회 실패)'],
        source: ref.url,
      });
      continue;
    }

    if (source.length < MIN_SOURCE_LENGTH) {
      report.push({
        number: index + 1,
        prompt: q.prompt.slice(0, 30),
        missing: ['(출처 본문 없음)'],
        source: ref.url,
      });
      continue;
    }

    // 정답과 해설에서 뽑은 핵심어가 출처에 하나도 없으면 근거 없는 주장이다.
    const answer = q.choices[q.correctIndex] ?? '';
    const claims = extractClaims(`${answer} ${q.explanation}`);
    const missing = claims.filter((c) => !stems(c).some((s) => source.includes(s)));

    /*
     * 연도가 출처에 없는 것은 가장 위험한 신호다. 환각된 날짜일 수 있다.
     * 고유명사는 표기 차이가 있어 여러 개가 같이 빠졌을 때만 의심한다.
     */
    const missingYears = missing.filter((m) => /^\d{3,4}$/.test(m));
    const missingNouns = missing.filter((m) => !/^\d{3,4}$/.test(m));

    const suspicious =
      missingYears.length > 0 || (claims.length >= 6 && missingNouns.length / claims.length > 0.7);

    if (suspicious) {
      report.push({
        number: index + 1,
        prompt: q.prompt.slice(0, 30),
        missing: [...missingYears.map((y) => `⚠연도 ${y}`), ...missingNouns].slice(0, 8),
        source: ref.url,
      });
    }

    if (index % 25 === 0) console.log(`  ... ${index}/${items.length}`);
  }

  console.log(`\n[factcheck] ${items.length}문항 · 출처 조회 ${fetched}건`);
  console.log(`[factcheck] 사람 확인 필요: ${report.length}건\n`);
  for (const r of report) {
    console.log(`  #${r.number} ${r.prompt}`);
    console.log(`     출처에 없음: ${r.missing.join(', ')}`);
  }

  writeFileSync('factcheck-report.json', JSON.stringify(report, null, 2), 'utf8');
  console.log('\n상세: factcheck-report.json');
}

await main();
