import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type HTTPMethods } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildApp } from '../app.ts';
import { env } from '../config/env.ts';
import { operationalHooks } from './operational-events.ts';
import { registerApiMetrics } from './api-metrics.ts';
import { readReport, summarize } from './metric-report.ts';
import {
  addResponse,
  emptyCounts,
  endpoints,
  metricKey,
  RETENTION_MS,
  WINDOW_MS,
} from './metric-window.ts';

const start = Date.parse('2026-12-30T14:50:00+09:00');
const end = start + WINDOW_MS;
let dir: string;
let now: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'h5-aggregate-'));
  now = start;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

function server(release = 'a123456', path = dir) {
  const app = Fastify();
  registerApiMetrics(app, path, release);
  app.get('/health', () => ({}));
  app.get('/health/ready', (_, reply) => reply.code(503).send());
  app.options('/*', (_, reply) => reply.code(204).send());
  app.get('/admin/v1/reports', (_, reply) => reply.code(403).send());
  app.post('/v1/sessions/:id/answer', (_, reply) => reply.code(403).send());
  app.get('/v1/progress', () => ({}));
  app.get('/v1/exams', (_, reply) => reply.code(503).send());
  return app;
}

it('완료 응답만 한 번 세고 확인·관리·사전 요청·알 수 없는 경로를 분리한다', async () => {
  const app = server('sensitive-value');
  await app.ready();
  await app.inject({
    method: 'POST',
    url: '/v1/sessions/private-id/answer?q=secret-value',
    headers: { authorization: 'Bearer raw-value', 'x-request-id': 'private-request' },
    payload: { answer: 'private-input' },
    remoteAddress: '192.0.2.71',
  });
  await app.inject('/v1/exams');
  await app.inject('/v1/progress');
  await app.inject('/v1/private-unknown');
  await app.inject('/admin/v1/reports');
  await app.inject({ method: 'OPTIONS', url: '/v1/exams' });
  await app.inject('/health');
  await app.inject('/health/ready');
  expect(await readdir(dir)).toHaveLength(0);
  now = end;
  await app.close();
  const report = await readReport(dir, start, end);
  expect(report).toMatchObject({
    complete: true,
    missingMs: 0,
    files: 1,
    api: { requests: 3, samples: 3, status: { 200: 1, 403: 1, 503: 1 }, serverErrorRate: 1 / 3 },
    apiByRelease: { unknown: { requests: 3 } },
    routes: {
      '/health': { requests: 1 },
      '/health/ready': { serverErrors: 1 },
      admin: { clientErrors: 1 },
      preflight: { requests: 1 },
      other: { status: { 404: 1 } },
      'POST /v1/sessions/:id/answer': { requests: 1 },
    },
  });
  const raw = await readFile(join(dir, (await readdir(dir))[0]!), 'utf8');
  expect(raw).not.toMatch(
    /private|sensitive|secret-value|raw-value|192\.0\.2|requestId|query|Bearer/,
  );
});

it('응답이 끝나기 전에 연결이 끊기면 완료와 지연 표본에서 제외한다', async () => {
  const app = Fastify();
  registerApiMetrics(app, dir);
  app.get('/v1/exams', (_req, reply) => {
    reply.hijack();
    reply.raw.destroy();
  });
  try {
    await expect(app.inject('/v1/exams')).rejects.toThrow();
    now = end;
  } finally {
    await app.close();
  }
  expect((await readReport(dir, start, end)).api).toMatchObject({
    requests: 0,
    samples: 0,
    aborted: 1,
    serverErrorRate: null,
  });
});

it('실제 앱의 등록 경로와 오류 코드를 확인하고 운영 로그의 사건명만 보존한다', async () => {
  const old = env.API_METRICS_DIR;
  env.API_METRICS_DIR = dir;
  try {
    const app = await buildApp();
    try {
      const early = pino({ hooks: operationalHooks }, { write: () => undefined });
      early.warn({ jobId: 'private-id' }, 'deletion_reapplied');
      now += 500;
      await app.ready();
      for (const route of endpoints) {
        const [method, url] = route.split(' ');
        expect(app.hasRoute({ method: method as HTTPMethods, url: url! }), route).toBe(true);
      }
      expect((await app.inject('/v1/exams')).statusCode).toBe(401);
      expect((await app.inject('/no-such-route')).statusCode).toBe(404);
      const lines: string[] = [];
      const log = pino(
        { hooks: operationalHooks },
        {
          write(line: string) {
            lines.push(line);
          },
        },
      );
      log.error({ jobId: 'private-id' }, 'deletion_job_failed');
      log.warn('identity_verify_unavailable');
      log.error({ requestId: 'private-id' }, 'request_failed');
      log.error('unregistered_private_message');
      expect(lines).toHaveLength(4);
      expect(lines[0]).toContain('deletion_job_failed');
      now = end;
    } finally {
      await app.close();
    }
    expect(await readReport(dir, start, end)).toMatchObject({
      missingMs: 500,
      startupOperations: { deletion_reapplied: 1 },
      api: { requests: 1, errors: { AUTH_REQUIRED: 1 } },
      routes: { other: { errors: { NOT_FOUND: 1 } } },
      operations: { deletion_job_failed: 1, identity_verify_unavailable: 1 },
    });
    const raw = await readFile(join(dir, (await readdir(dir))[0]!), 'utf8');
    expect(raw).not.toMatch(/private|jobId|request_failed|requestId/);
  } finally {
    env.API_METRICS_DIR = old;
  }
});

it('같은 구간의 배포, 실패 버전과 롤백을 각각 한 번 집계하고 중단 시간을 표시한다', async () => {
  const visit = async (release: string, url: string, elapsed: number) => {
    const app = server(release);
    await app.inject(url);
    now += elapsed;
    await app.close();
  };
  await visit('a123456', '/v1/progress', 60_000);
  now += 4000;
  await visit('b123456', '/v1/exams', 16_000);
  await visit('a123456', '/v1/progress', 220_000);
  const report = await readReport(dir, start, end);
  expect(report).toMatchObject({
    files: 3,
    missingMs: 4000,
    complete: false,
    api: { requests: 3, serverErrors: 1 },
    apiByRelease: { a123456: { requests: 2 }, b123456: { requests: 1 } },
  });
  expect(await readReport(dir, start, end)).toEqual(report);
});

it('구간 끝과 다음 구간을 분리하고 빈 구간은 누락과 구별한다', async () => {
  const app = server();
  await app.inject('/v1/progress');
  now = end;
  await app.inject('/v1/exams');
  now += WINDOW_MS;
  await app.close();
  expect((await readReport(dir, start, end)).api?.status).toEqual({ 200: 1 });
  expect((await readReport(dir, end, now)).api?.status).toEqual({ 503: 1 });
  const empty = server();
  await empty.ready();
  now += WINDOW_MS;
  await empty.close();
  expect((await readReport(dir, start, now)).api?.requests).toBe(2);
  expect((await readReport(dir, now - WINDOW_MS, now)).api).toMatchObject({
    requests: 0,
    p95UpperMs: null,
    serverErrorRate: null,
  });
  expect((await readReport(dir, now, now + WINDOW_MS)).api).toBeNull();
});

it('보존 기한이 지난 자체 파일만 지운다. 잘못된 파일과 미완료 쓰기는 합산하지 않는다', async () => {
  const name = (time: number) => 'h5m-' + time + '-acf82135-f220-46de-89ac-db0c3fa4406e.json';
  const old = name(start - RETENTION_MS);
  const retained = name(end - RETENTION_MS);
  for (const file of [
    old,
    retained,
    old + '.tmp',
    'unrelated.json',
    name(start),
    name(start) + '.tmp',
  ]) {
    await writeFile(join(dir, file), '{');
  }
  const app = server();
  await app.inject('/health');
  now = end;
  await app.close();
  const files = await readdir(dir);
  expect(files).not.toContain(old);
  expect(files).not.toContain(old + '.tmp');
  expect(files).toContain(retained);
  expect(files).toContain('unrelated.json');
  expect(await readReport(dir, start, end)).toMatchObject({
    files: 1,
    invalidFiles: 1,
    complete: false,
  });
  await writeFile(
    join(dir, name(start)),
    JSON.stringify({
      version: 1,
      release: 'unknown',
      from: start,
      until: end,
      operations: {},
      rows: { 'GET /v1/exams': { ...emptyCounts(), status: { 200: 1 }, latency: { 1: 2 } } },
    }),
  );
  expect(await readReport(dir, start, end)).toMatchObject({
    invalidFiles: 1,
    api: { requests: 0 },
  });
});

it('저장소 쓰기 실패가 요청과 정상 종료를 막지 않는다', async () => {
  const file = join(dir, 'file');
  await writeFile(file, 'x');
  const app = server('a123456', file);
  expect((await app.inject('/v1/progress')).statusCode).toBe(200);
  await app.close();
  expect(await readFile(file, 'utf8')).toBe('x');
});

it('합쳐진 빈도표에서 상한을 계산하고 원시 URL·무효 시간은 넣지 않는다', async () => {
  const counts = emptyCounts();
  for (let i = 0; i < 19; i++) addResponse(counts, 200, 14.1);
  addResponse(counts, 503, 1000);
  addResponse(counts, 200, Number.NaN);
  expect(summarize(counts)).toMatchObject({
    requests: 21,
    samples: 20,
    p50UpperMs: 15,
    p95UpperMs: 15,
  });
  const pair = emptyCounts();
  addResponse(pair, 200, 1);
  addResponse(pair, 200, 100);
  expect(summarize(pair).p50UpperMs).toBe(50.5);
  addResponse(pair, 200, 60_001);
  expect(summarize(pair).p95UpperMs).toBe('overflow');
  expect(metricKey('GET', '/v1/progress?raw')).toBe('other');
  expect(metricKey('POST', '/v1/sessions/private/answer')).toBe('other');
  expect(metricKey('GET', '/v1/sessions/:id/answer')).toBe('other');
  await expect(readReport(dir, start + 1, end)).rejects.toThrow();
  await expect(readReport(dir, start, start + RETENTION_MS + WINDOW_MS)).rejects.toThrow();
});
