import process from 'node:process';
import { closeDb } from '../db/client.ts';
import {
  countFailedMasteryRecalcJobs,
  retryFailedMasteryRecalcJobs,
  runPendingMasteryRecalcJobs,
} from '../services/mastery-jobs.ts';

/**
 * 숙련도 재계산 배치 (07 §9, 09 §5).
 *
 *   pnpm --filter @hanguksa/backend jobs:mastery [--retry-failed]
 *
 * void 처리로 쌓인 재계산 작업을 처리한다.
 * 서버는 기동 시 및 이전 배치 종료 30초 후 자동 처리한다.
 * 이 CLI는 운영자가 같은 큐를 수동 처리할 때 사용한다.
 * 재실행해도 안전하다. 작업 처리는 멱등하다.
 * 실패한 작업은 자동으로 다시 돌지 않는다. 원인을 확인한 뒤 --retry-failed 로 다시 처리한다.
 */
async function main(): Promise<void> {
  if (process.argv.includes('--retry-failed')) {
    const retried = await retryFailedMasteryRecalcJobs();
    console.log(`[mastery-recalc] 실패한 작업 ${retried}건을 다시 대기시켰습니다.`);
  }

  const results = await runPendingMasteryRecalcJobs();
  const failedJobs = await countFailedMasteryRecalcJobs();
  if (failedJobs > 0) {
    console.error(`[mastery-recalc] 실패한 작업 ${failedJobs}건 — --retry-failed 로 재시도하세요.`);
    process.exitCode = 1;
  }

  if (results.length === 0) {
    console.log('[mastery-recalc] 처리할 작업이 없습니다.');
    return;
  }

  const failed = results.filter((result) => result.status === 'failed');

  for (const result of results) {
    console.log(
      `[mastery-recalc] job=${result.jobId} status=${result.status} users=${result.processedUsers}`,
    );
  }

  console.log(`[mastery-recalc] 완료 ${results.length - failed.length} / 실패 ${failed.length}`);
}

main()
  .catch((error: unknown) => {
    console.error('[mastery-recalc] 실패');
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    void closeDb();
  });
