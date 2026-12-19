import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { rebalance, type RebalanceQuestion } from './rebalance-choices.ts';

/**
 * 문항 정규화 (04 §5 품질 기준).
 *
 *   pnpm --filter @hanguksa/backend questions:normalize -- <파일...> [--write]
 *
 * 사람이 문항을 쓰면 정답 위치가 한쪽으로 쏠린다.
 * 쏠리면 사용자가 내용을 몰라도 위치로 찍어서 맞힐 수 있어 학습 도구로서 망가진다.
 *
 * 선택지 순서를 바꿔 정답 위치를 고르게 만들고, 오답 해설 번호도 같은 선택지를 따라 옮긴다.
 * 규칙은 rebalance-choices.ts 에 있다.
 */

function distribution(items: RebalanceQuestion[]): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const q of items) counts[q.correctIndex] = (counts[q.correctIndex] ?? 0) + 1;
  return counts;
}

function main(): void {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const write = args.includes('--write');
  const files = args.filter((a) => !a.startsWith('--'));

  if (files.length === 0) {
    throw new Error('사용법: questions:normalize -- <파일...> [--write]');
  }

  for (const file of files) {
    const items = JSON.parse(readFileSync(file, 'utf8')) as RebalanceQuestion[];
    const before = distribution(items);
    const { items: fixed, moved, skipped } = rebalance(items);
    const after = distribution(fixed);

    console.log(`\n${file}  (${items.length}문항)`);
    console.log(`  이전 ${JSON.stringify(before)}`);
    console.log(`  이후 ${JSON.stringify(after)}  · ${moved}개 위치 조정`);
    if (skipped.length > 0) {
      // 번호를 확인할 수 없는 해설을 추측으로 옮기지 않는다. 사람이 해설을 고친 뒤 다시 실행한다.
      console.log(
        `  오답 해설 번호를 확인할 수 없어 옮기지 않음 ${skipped.length}개: ${skipped
          .map((index) => `#${index + 1}`)
          .join(', ')}`,
      );
    }

    if (write) {
      writeFileSync(file, JSON.stringify(fixed, null, 2) + '\n', 'utf8');
      console.log('  저장함');
    }
  }

  if (!write) console.log('\n--write 를 붙이면 파일에 반영합니다.');
}

main();
