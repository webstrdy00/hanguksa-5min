import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve } from 'node:path';
import type { FastifyBaseLogger, FastifyInstance, RawServerDefault } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ERROR_DEFINITIONS, type ErrorCode } from '../http/errors.ts';
import { listenToOperations } from './operational-events.ts';
import {
  addResponse,
  emptyCounts,
  metricFile,
  metricKey,
  type MetricWindow,
  RETENTION_MS,
  WINDOW_MS,
  windowStart,
} from './metric-window.ts';

function dedicatedPath(dir: string): boolean {
  return isAbsolute(dir) && resolve(dir) !== parse(dir).root;
}

async function prune(dir: string, now: number): Promise<boolean> {
  let ok = true;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const match = metricFile.exec(entry.name.replace(/\.tmp$/, ''));
    if (entry.isFile() && match && Number(match[1]) + WINDOW_MS <= now - RETENTION_MS) {
      await unlink(join(dir, entry.name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') ok = false;
      });
    }
  }
  return ok;
}

// 같은 구간에 교체·롤백이 있어도 프로세스별 파일명은 다르다.
// 임시 파일을 완전히 쓴 뒤 같은 디렉터리 안에서 교체한다.
async function persist(dir: string, id: string, data: MetricWindow): Promise<void> {
  const path = join(dir, 'h5m-' + windowStart(data.from) + '-' + id + '.json');
  await writeFile(path + '.tmp', JSON.stringify(data), { mode: 0o600, flag: 'wx' });
  await rename(path + '.tmp', path);
}

export function registerApiMetrics<L extends FastifyBaseLogger>(
  app: FastifyInstance<RawServerDefault, IncomingMessage, ServerResponse, L>,
  dir: string,
  // 운영 git archive가 이미지별 SHA로 치환한다. 작업 사본은 unknown으로 남긴다.
  revision = '$Format:%H$',
): ((reply: object, code: ErrorCode) => void) | undefined {
  if (!dedicatedPath(dir)) {
    app.log.warn('api_metrics_invalid_directory');
    return;
  }
  const release = revision && /^[0-9a-f]{7,40}$/.test(revision) ? revision : 'unknown';
  const id = randomUUID();
  const failures = new WeakMap<object, ErrorCode>();
  let current: MetricWindow | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> | undefined;
  let degraded = false;
  let cleanupFailed = false;

  function warn(): void {
    if (!degraded) app.log.warn('api_metrics_window_unavailable');
    degraded = true;
  }

  // 파일 시스템 장애가 학습 요청에 전파되거나 무제한 대기열을 만들지 않도록 한다.
  function finish(until: number): void {
    const data = current;
    current = undefined;
    if (!data) return;
    data.until = Math.max(data.from + 1, Math.min(until, windowStart(data.from) + WINDOW_MS));
    if (writing) {
      warn();
      return;
    }
    writing = Promise.resolve()
      .then(async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await Promise.all([
          prune(dir, data.until)
            .catch(() => false)
            .then((ok) => {
              if (!ok && !cleanupFailed) app.log.warn('api_metrics_prune_failed');
              cleanupFailed = !ok;
            }),
          persist(dir, id, data)
            .then(() => {
              degraded = false;
            })
            .catch(warn),
        ]);
      })
      .catch(warn)
      .finally(() => {
        writing = undefined;
      });
  }

  function active(now: number): MetricWindow {
    if (current && now >= windowStart(current.from) + WINDOW_MS) {
      const boundary = windowStart(current.from) + WINDOW_MS;
      finish(boundary);
      // 긴 중단을 빈 정상 구간으로 채우지 않는다.
      if (now - boundary < WINDOW_MS) now = boundary;
    }
    current ??= { version: 1, release, from: now, until: now, operations: {}, rows: {} };
    return current;
  }

  function tick(): void {
    const now = Date.now();
    active(now);
    timer = setTimeout(tick, windowStart(now) + WINDOW_MS - now);
    timer.unref();
  }

  // 서버가 준비되기 전 원장 재처리도 별도 보존하되 가동 시간에는 넣지 않는다.
  let startup: Record<string, number> | undefined = {};
  const unsubscribe = listenToOperations((name) => {
    const operations = startup ?? active(Date.now()).operations;
    operations[name] = (operations[name] ?? 0) + 1;
  });
  app.addHook('onReady', (done) => {
    if (startup) active(Date.now()).startupOperations = startup;
    startup = undefined;
    tick();
    done();
  });
  app.addHook('onRequest', (request, reply, done) => {
    // 정상 응답도 finish 뒤에 close가 온다. 첫 이벤트만 처리한다.
    const complete = () => {
      reply.raw.off('close', abort);
      const key = metricKey(request.method, request.routeOptions.url);
      const row = (active(Date.now()).rows[key] ??= emptyCounts());
      addResponse(row, reply.statusCode, reply.elapsedTime);
      if (reply.statusCode >= 400) {
        const code = failures.get(reply);
        if (code && Object.hasOwn(ERROR_DEFINITIONS, code)) {
          row.errors[code] = (row.errors[code] ?? 0) + 1;
        }
      }
    };
    const abort = () => {
      reply.raw.off('finish', complete);
      const key = metricKey(request.method, request.routeOptions.url);
      const row = (active(Date.now()).rows[key] ??= emptyCounts());
      row.aborted++;
    };
    reply.raw.once('finish', complete);
    reply.raw.once('close', abort);
    done();
  });
  app.addHook('onClose', async () => {
    unsubscribe();
    clearTimeout(timer);
    const stopped = Date.now();
    const lastWrite = async () => {
      await writing;
      finish(stopped);
      await writing;
    };
    let deadline: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      lastWrite(),
      new Promise<void>((resolve) => {
        deadline = setTimeout(() => {
          warn();
          resolve();
        }, 1500);
      }),
    ]);
    clearTimeout(deadline);
  });
  return (reply, code) => {
    failures.set(reply, code);
  };
}

// 수집 중단·구버전 복귀 중에도 같은 만료 규칙으로 전용 볼륨을 정리할 수 있다.
if (import.meta.main) {
  const [action, dir] = process.argv.slice(2);
  if (action !== '--prune' || !dir || !dedicatedPath(dir) || process.argv.length !== 4) {
    process.stderr.write('Usage: api-metrics.js --prune ABSOLUTE_DIRECTORY\n');
    process.exitCode = 1;
  } else if (!(await prune(dir, Date.now()).catch(() => false))) {
    process.stderr.write('api_metrics_prune_failed\n');
    process.exitCode = 1;
  }
}
