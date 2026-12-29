import Fastify, { LogController } from 'fastify';
import { pino } from 'pino';
import { expect, it } from 'vitest';
import { HealthLogController } from './health-logs.ts';

async function probe(
  logController: LogController,
  url: string,
  remoteAddress: string,
  status = 200,
) {
  const lines: unknown[] = [];
  const loggerInstance = pino(
    { level: 'info' },
    {
      write(line: string) {
        lines.push(JSON.parse(line));
      },
    },
  );
  const app = Fastify({ loggerInstance, logController, genReqId: () => 'local-test' });
  app.get('/health', (_request, reply) => reply.code(status).send({}));
  app.get('/health/ready', () => ({}));
  try {
    await app.inject({
      method: 'GET',
      url,
      remoteAddress,
      headers: { 'x-forwarded-for': '127.0.0.1' },
    });
    return lines;
  } finally {
    await app.close();
  }
}

it('내부 생존 확인은 기본 두 줄을 한 줄로 합치고 요청 ID·상태·시간을 유지한다', async () => {
  expect(await probe(new LogController(), '/health', '127.0.0.1')).toHaveLength(2);
  const lines = await probe(new HealthLogController(), '/health', '127.0.0.1');
  expect(lines).toMatchObject([
    { reqId: 'local-test', method: 'GET', url: '/health', res: { statusCode: 200 } },
  ]);
  expect(lines[0]).toHaveProperty('responseTime', expect.any(Number));
});

it.each([
  ['/health', '192.0.2.1', 200],
  ['/health/ready', '127.0.0.1', 200],
  ['/health?debug=1', '127.0.0.1', 200],
  ['/health', '127.0.0.1', 503],
] as const)('%s, %s, %i는 요청과 응답을 모두 기록한다', async (url, peer, status) => {
  const lines = await probe(new HealthLogController(), url, peer, status);
  expect(lines).toMatchObject([
    { reqId: 'local-test', msg: 'incoming request' },
    { reqId: 'local-test', res: { statusCode: status }, msg: 'request completed' },
  ]);
});
