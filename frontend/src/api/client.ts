import type { ErrorEnvelope } from './types.ts';

/**
 * 백엔드 API 클라이언트.
 *
 * - 토큰은 **메모리에만** 둔다. 웹 스토리지에 저장하지 않는다 (공통 02 §2, 공통 06 §1).
 * - 401 을 받으면 refresh token 이 아니라 **bootstrap 을 다시** 수행한다 (공통 06 §1).
 * - 오류는 공통 envelope 로 파싱해 화면이 재시도 여부를 판단할 수 있게 한다 (공통 05 §2).
 * - anonKey 를 URL 에 넣지 않는다. bootstrap 본문으로만 보낸다.
 */

const BASE_URL = import.meta.env.VITE_API_BASE_URL;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly requestId: string;

  constructor(status: number, envelope: ErrorEnvelope) {
    super(envelope.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = envelope.code;
    this.retryable = envelope.retryable;
    this.requestId = envelope.requestId;
  }
}

export class ResponseFormatError extends Error {
  constructor() {
    super('서버 응답을 확인할 수 없어요. 잠시 후 다시 시도해주세요.');
    this.name = 'ResponseFormatError';
  }
}

/** 네트워크 자체가 실패한 경우. 사용자에게는 연결 문제로 안내한다. */
export class NetworkError extends Error {
  constructor() {
    super('네트워크에 연결할 수 없어요.');
    this.name = 'NetworkError';
  }
}

export class RequestTimeoutError extends NetworkError {
  constructor() {
    super();
    this.name = 'RequestTimeoutError';
    this.message = '서버 응답이 늦어지고 있어요. 잠시 후 다시 시도해주세요.';
  }
}

/** SDK 식별과 HTTP 응답(본문 수신 포함)이 무한 대기에 빠지지 않게 한다. */
export async function withNetworkTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new RequestTimeoutError());
      controller.abort();
    }, 30_000);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(controller.signal)),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

let accessToken: string | null = null;
// 토큰 갱신은 같은 세션이지만 탈퇴 등으로 토큰을 버린 뒤에는 이전 요청을 재전송하지 않는다.
let sessionGeneration = 0;
/** 401 을 만났을 때 토큰을 다시 받아오는 함수. AuthProvider 가 주입한다. */
let reauthorize: (() => Promise<string | null>) | null = null;

export function getSessionGeneration(): number {
  return sessionGeneration;
}

/** 탈퇴 결과를 확인할 때는 기존 토큰으로 조회하되 이전 요청은 재전송하지 않는다. */
export function invalidateSessionRequests(): void {
  sessionGeneration++;
}

// 탈퇴 확인 조회가 서버의 실제 처리보다 앞섰을 수 있다. 이 경우에만
// 다음 토큰으로 넘어갈 때 기존 요청을 멈추고 계정을 다시 확인한다.
let recheckOnRenewal: (() => void) | null = null;

export function checkOnNextRenewal(check: () => void): () => void {
  recheckOnRenewal = check;
  return () => {
    if (recheckOnRenewal === check) recheckOnRenewal = null;
  };
}

export function setAccessToken(token: string | null): void {
  if (token == null) invalidateSessionRequests();
  accessToken = token;
  if (token != null && recheckOnRenewal) {
    const check = recheckOnRenewal;
    recheckOnRenewal = null;
    invalidateSessionRequests();
    check();
  }
}

export function setReauthorizer(handler: (() => Promise<string | null>) | null): void {
  reauthorize = handler;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** 인증이 필요 없는 요청(bootstrap)만 false 로 둔다. */
  authorized?: boolean;
  /** 401 재시도 여부. 내부 재귀 방지용이다. */
  retryOnUnauthorized?: boolean;
}

async function parseError(response: Response): Promise<ApiError> {
  const requestId = response.headers.get('x-request-id');
  let envelope: ErrorEnvelope = {
    code: 'INVALID_ERROR_RESPONSE',
    message: '서버 오류가 발생했어요. 잠시 후 다시 시도해주세요.',
    requestId: typeof requestId === 'string' ? requestId : '',
    retryable: response.status >= 500,
  };

  try {
    const parsed: unknown = await response.json();
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const fields = parsed as Record<string, unknown>;
      if (typeof fields.code === 'string' && typeof fields.message === 'string') {
        envelope = {
          code: fields.code,
          message: fields.message,
          requestId: typeof fields.requestId === 'string' ? fields.requestId : envelope.requestId,
          retryable: typeof fields.retryable === 'boolean' ? fields.retryable : envelope.retryable,
        };
      }
    }
  } catch {
    // 본문이 JSON 이 아니면 기본 envelope 를 쓴다.
  }

  return new ApiError(response.status, envelope);
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const generation = sessionGeneration;
  const { method = 'GET', body, authorized = true, retryOnUnauthorized = true } = options;

  const headers: Record<string, string> = {
    accept: 'application/json',
  };
  if (body !== undefined) headers['content-type'] = 'application/json; charset=utf-8';
  if (authorized && accessToken != null) headers.authorization = `Bearer ${accessToken}`;

  try {
    return await withNetworkTimeout(async (signal) => {
      let response: Response;
      try {
        response = await fetch(`${BASE_URL}${path}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          // 쿠키를 쓰지 않는다. Bearer 토큰만 사용한다 (공통 06 §4).
          credentials: 'omit',
          signal,
        });
      } catch {
        throw new NetworkError();
      }

      if (!response.ok) throw await parseError(response);
      if (response.status === 204) return undefined as T;
      try {
        return (await response.json()) as T;
      } catch {
        throw new ResponseFormatError();
      }
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 401 &&
      authorized &&
      retryOnUnauthorized &&
      generation === sessionGeneration &&
      reauthorize != null
    ) {
      // 토큰 갱신은 별도의 제한시간을 갖는 bootstrap 에서 처리한다.
      const renewed = await reauthorize();
      if (renewed != null && generation === sessionGeneration) {
        return await request<T>(path, { ...options, retryOnUnauthorized: false });
      }
    }
    throw error;
  }
}
