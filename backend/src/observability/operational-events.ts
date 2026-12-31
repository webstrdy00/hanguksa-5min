import type { LoggerOptions } from 'pino';

// request_failed는 HTTP 완료 훅에서 집계한다. 작업 ID와 예외 객체를 읽지 않는다.
export const operationNames: ReadonlySet<string> = new Set([
  'deletion_alert_delivery_failed',
  'deletion_worker_failed',
  'deletion_job_failed',
  'deletion_reapplied',
  'mastery_recalc_worker_failed',
  'mastery_recalc_job_failed',
  'anon_key_fingerprint_rotation_failed',
  'identity_verify_transport_failed',
  'identity_verify_request_rejected',
  'identity_verify_unavailable',
]);

type Consumer = (name: string) => void;
const consumers = new Set<Consumer>();

export function listenToOperations(consume: Consumer): () => void {
  consumers.add(consume);
  return () => {
    consumers.delete(consume);
  };
}

export const operationalHooks: NonNullable<LoggerOptions['hooks']> = {
  logMethod(args, method, level) {
    method.apply(this, args);
    if (level < 40) return;
    const name = typeof args[0] === 'string' ? args[0] : args[1];
    if (typeof name === 'string' && operationNames.has(name)) {
      for (const consume of consumers) consume(name);
    }
  },
};
