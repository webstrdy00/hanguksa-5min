import { LogController, type FastifyReply, type FastifyRequest } from 'fastify';

function localProbe(request: FastifyRequest): boolean {
  if (request.method !== 'GET' || request.url !== '/health') return false;
  const peer = request.raw.socket.remoteAddress;
  return peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
}

/** Docker 생존 확인은 완료 한 줄로 추적한다. 외부 요청과 DB readiness는 기본 로그를 쓴다. */
export class HealthLogController extends LogController {
  override incomingRequest(request: FastifyRequest, reply: FastifyReply): void {
    if (!localProbe(request)) return super.incomingRequest(request, reply);
    request.log.debug({ req: request }, 'incoming request');
  }

  override requestCompleted(
    error: Error | null | undefined,
    request: FastifyRequest,
    reply: FastifyReply,
  ): void {
    if (!localProbe(request)) return super.requestCompleted(error, request, reply);
    if (error != null || reply.statusCode >= 400) {
      super.incomingRequest(request, reply);
      return super.requestCompleted(error, request, reply);
    }
    reply.log.info(
      { method: request.method, url: request.url, res: reply, responseTime: reply.elapsedTime },
      'request completed',
    );
  }
}
