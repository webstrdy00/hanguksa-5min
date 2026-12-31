import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ERROR_DEFINITIONS } from '../http/errors.ts';
import { operationNames } from './operational-events.ts';
import {
  type Counts,
  emptyCounts,
  endpoints,
  latencyBucket,
  metricFile,
  OVERFLOW,
  RETENTION_MS,
  WINDOW_MS,
  windowStart,
} from './metric-window.ts';

const counts = z.int().positive();
const sum = (values: Record<string, number>) => Object.values(values).reduce((a, b) => a + b, 0);
const row = z
  .object({
    aborted: z.int().nonnegative(),
    status: z.record(z.string().regex(/^[1-5]\d\d$/), counts),
    errors: z.record(
      z.string().refine((key) => Object.hasOwn(ERROR_DEFINITIONS, key)),
      counts,
    ),
    latency: z.record(
      z.string().refine((key) => +key >= 0 && String(latencyBucket(+key)) === key),
      counts,
    ),
  })
  .refine(
    (v) =>
      sum(v.latency) <= sum(v.status) &&
      sum(v.errors) <=
        sum(Object.fromEntries(Object.entries(v.status).filter(([code]) => +code >= 400))),
  );
const known = new Set([...endpoints, '/health', '/health/ready', 'preflight', 'admin', 'other']);
const operationCounts = z.record(
  z.string().refine((name) => operationNames.has(name)),
  counts,
);
const snapshot = z.object({
  version: z.literal(1),
  release: z.string().regex(/^(?:unknown|[0-9a-f]{7,40})$/),
  from: z.int(),
  until: z.int(),
  operations: operationCounts,
  startupOperations: operationCounts.optional(),
  rows: z.record(
    z.string().refine((name) => known.has(name)),
    row,
  ),
});

function merge(target: Counts, value: Counts): void {
  target.aborted += value.aborted;
  for (const [code, count] of Object.entries(value.errors)) {
    target.errors[code] = (target.errors[code] ?? 0) + count;
  }
  for (const kind of ['status', 'latency'] as const) {
    for (const [key, count] of Object.entries(value[kind])) {
      const group = target[kind];
      group[+key] = (group[+key] ?? 0) + count;
    }
  }
}

// 빈도표를 합친 뒤 중앙 두 순위의 평균과 nearest-rank p95를 계산한다.
export function summarize({ status, errors, latency, aborted }: Counts) {
  const requests = sum(status);
  const samples = sum(latency);
  const bounds = Object.keys(latency)
    .map(Number)
    .sort((a, b) => a - b);
  const at = (rank: number) => {
    if (!samples) return null;
    for (const bound of bounds) {
      rank -= latency[bound] ?? 0;
      if (rank <= 0) return bound;
    }
    return null;
  };
  const left = at(Math.ceil(samples / 2));
  const right = at(Math.floor(samples / 2) + 1);
  const p95 = at(Math.ceil(samples * 0.95));
  const group = (hundreds: number) =>
    Object.entries(status).reduce(
      (n, [code, count]) => n + (Math.floor(+code / 100) === hundreds ? count : 0),
      0,
    );
  return {
    requests,
    status,
    errors,
    aborted,
    clientErrors: group(4),
    serverErrors: group(5),
    serverErrorRate: requests ? group(5) / requests : null,
    samples,
    p50UpperMs:
      left == null || right == null ? null : right === OVERFLOW ? 'overflow' : (left + right) / 2,
    p95UpperMs: p95 === OVERFLOW ? 'overflow' : p95,
  };
}

export async function readReport(dir: string, start: number, end: number) {
  if (
    windowStart(start) !== start ||
    windowStart(end) !== end ||
    start >= end ||
    end - start > RETENTION_MS
  ) {
    throw new Error('Expected a range of up to seven days aligned to five-minute boundaries');
  }
  const routes = new Map<string, Counts>();
  const releases = new Map<string, Counts>();
  const api = emptyCounts();
  const operations: Record<string, number> = {};
  const startupOperations: Record<string, number> = {};
  const spans: [number, number][] = [];
  let invalidFiles = 0;
  const files = await readdir(dir, { withFileTypes: true });
  for (const file of files) {
    const match = metricFile.exec(file.name);
    if (!file.isFile() || !match) continue;
    const bucket = Number(match[1]);
    if (bucket < start || bucket >= end) continue;
    try {
      const data = snapshot.parse(JSON.parse(await readFile(join(dir, file.name), 'utf8')));
      if (
        windowStart(data.from) !== bucket ||
        data.until <= data.from ||
        data.until > bucket + WINDOW_MS
      ) {
        invalidFiles++;
        continue;
      }
      spans.push([data.from, data.until]);
      for (const [name, count] of Object.entries(data.operations)) {
        operations[name] = (operations[name] ?? 0) + count;
      }
      for (const [name, count] of Object.entries(data.startupOperations ?? {})) {
        startupOperations[name] = (startupOperations[name] ?? 0) + count;
      }
      const release = releases.get(data.release) ?? emptyCounts();
      releases.set(data.release, release);
      for (const [key, value] of Object.entries(data.rows)) {
        const total = routes.get(key) ?? emptyCounts();
        merge(total, value);
        routes.set(key, total);
        if (endpoints.has(key)) {
          merge(api, value);
          merge(release, value);
        }
      }
    } catch {
      invalidFiles++;
    }
  }
  let cursor = start;
  let missingMs = 0;
  for (const [from, until] of spans.sort((a, b) => a[0] - b[0])) {
    missingMs += Math.max(0, from - cursor);
    cursor = Math.max(cursor, until);
  }
  missingMs += end - cursor;
  const summaries = (groups: Map<string, Counts>) =>
    Object.fromEntries([...groups].map(([name, counts]) => [name, summarize(counts)]));
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    files: spans.length,
    invalidFiles,
    missingMs,
    complete: missingMs === 0 && invalidFiles === 0,
    api: spans.length ? summarize(api) : null,
    apiByRelease: summaries(releases),
    routes: summaries(routes),
    operations,
    startupOperations,
  };
}

if (import.meta.main) {
  const [dir, since, until] = process.argv.slice(2);
  const zoned = /(?:Z|[+-]\d\d:\d\d)$/;
  if (
    !dir ||
    !since ||
    !until ||
    !zoned.test(since) ||
    !zoned.test(until) ||
    process.argv.length !== 5
  ) {
    process.stderr.write(
      'Usage: metric-report.js DIRECTORY FROM_ISO8601 UNTIL_ISO8601 (include timezone)\n',
    );
    process.exitCode = 1;
  } else {
    try {
      const report = await readReport(dir, Date.parse(since), Date.parse(until));
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      if (!report.complete) process.exitCode = 2;
    } catch {
      process.stderr.write('Check directory and range (5-minute boundaries, up to 7 days).\n');
      process.exitCode = 1;
    }
  }
}
