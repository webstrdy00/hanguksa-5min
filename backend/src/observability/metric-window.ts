// 응답이 끝난 시각 기준 UTC 5분. 응답·요청 객체 자체는 보관하지 않는다.
export const WINDOW_MS = 5 * 60_000;
export const RETENTION_MS = 7 * 24 * 60 * 60_000;
export const windowStart = (ms: number): number => Math.floor(ms / WINDOW_MS) * WINDOW_MS;
export const metricFile = /^h5m-(\d{13})-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;

// method + 서버가 등록한 경로만 허용한다. 미등록 URL, path param과 query는 읽지 않는다.
export const endpoints: ReadonlySet<string> = new Set([
  'GET /v1/me',
  'GET /v1/account/deletion/:jobId',
  'DELETE /v1/account',
  'POST /v1/auth/bootstrap',
  'GET /v1/exams',
  'PATCH /v1/profile/goal',
  'GET /v1/notifications/consent',
  'PUT /v1/notifications/consent',
  'POST /v1/questions/:id/report',
  'GET /v1/corrections',
  'GET /v1/feature-flags',
  'GET /v1/progress',
  'POST /v1/study/today',
  'GET /v1/study/practice',
  'POST /v1/study/practice',
  'POST /v1/sessions/:id/answer',
  'POST /v1/sessions/:id/complete',
  'GET /v1/wrong-notes',
  'POST /v1/wrong-notes/:id/review',
]);

export function metricKey(method: string, route: string | undefined): string {
  if (method === 'OPTIONS') return 'preflight';
  if (route === '/health' || route === '/health/ready') return route;
  if (route?.startsWith('/admin/')) return 'admin';
  const key = method + ' ' + route;
  return endpoints.has(key) ? key : 'other';
}

export interface Counts {
  status: Record<number, number>;
  errors: Record<string, number>;
  latency: Record<number, number>;
  aborted: number;
}

export interface MetricWindow {
  version: 1;
  release: string;
  from: number;
  until: number;
  operations: Record<string, number>;
  startupOperations?: Record<string, number>;
  rows: Record<string, Counts>;
}

export function emptyCounts(): Counts {
  return { status: {}, errors: {}, latency: {}, aborted: 0 };
}

// 밀리초 단위 상한. 10ms 미만은 0.1ms, 100ms 미만은 1ms, 이후도 유효숫자 두 자리.
// 상한 바깥의 지연이 백분위에 걸리면 값을 축소하지 않고 초과로 보고한다.
export const OVERFLOW = 60_001;
export function latencyBucket(ms: number): number {
  if (ms > 60_000) return OVERFLOW;
  if (ms < 10) return Math.ceil(ms * 10) / 10;
  if (ms < 100) return Math.ceil(ms);
  if (ms < 1000) return Math.ceil(ms / 10) * 10;
  if (ms < 10_000) return Math.ceil(ms / 100) * 100;
  return Math.ceil(ms / 1000) * 1000;
}

export function addResponse(row: Counts, status: number, ms: number): void {
  row.status[status] = (row.status[status] ?? 0) + 1;
  if (!Number.isFinite(ms) || ms < 0) return;
  const bucket = latencyBucket(ms);
  row.latency[bucket] = (row.latency[bucket] ?? 0) + 1;
}
