import { serverCode, serverMessage, statusOf } from '../../../services/api/client';
import type { AiFurnitureQuota } from '../../../services/api/ai.api';

const HANGUL_RE = /[가-힣]/;

function isAiFurnitureQuota(value: unknown): value is AiFurnitureQuota {
  if (!value || typeof value !== 'object') return false;
  const q = value as Record<string, unknown>;
  return (
    typeof q.authenticated === 'boolean' &&
    typeof q.limit === 'number' &&
    typeof q.used === 'number' &&
    typeof q.remaining === 'number' &&
    typeof q.resetAt === 'string' &&
    q.timezone === 'Asia/Seoul'
  );
}

/** 서버 오류 응답(`response.data.quota`, `response.data.error.quota`) 또는 에러 객체에 붙은 `quota`를 추출한다. */
export function extractQuotaFromError(err: unknown): AiFurnitureQuota | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as {
    response?: { data?: { quota?: unknown; error?: { quota?: unknown } } };
    quota?: unknown;
  };
  const candidate = e.response?.data?.quota ?? e.response?.data?.error?.quota ?? e.quota;
  return isAiFurnitureQuota(candidate) ? candidate : undefined;
}

function extractRetryAfterSec(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as {
    retryAfterSec?: unknown;
    response?: { headers?: Record<string, unknown> };
  };
  if (typeof e.retryAfterSec === 'number' && Number.isFinite(e.retryAfterSec)) {
    return e.retryAfterSec;
  }
  const raw = e.response?.headers?.['retry-after'] ?? e.response?.headers?.['Retry-After'];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** 사용자에게 보여 줄 짧은 실패 사유 (구 aiFurnitureService.describeAiFailure 매핑 동일) */
export function describeAiFailure(err: unknown): string {
  const status = statusOf(err);
  const msg = serverMessage(err) ?? (err instanceof Error ? err.message : '');
  if (status === 429 || /429|quota|한도/i.test(msg)) return '오늘 AI 사용 한도 초과';
  if (status === 401 || status === 403) return '로그인 세션 만료';
  if (status === 404) return 'AI 서버 경로를 찾지 못함';
  if (status === 503 || /not configured/i.test(msg)) return 'AI 키 미설정';
  if (/timeout|ECONNABORTED/i.test(msg)) return '응답 시간 초과';
  if (/Network Error|ECONNREFUSED/i.test(msg)) return '서버 연결 실패';
  if (/404/.test(msg) && /model/i.test(msg)) return 'AI 모델 설정 오류';
  if (status === 400 || status === 422) {
    return HANGUL_RE.test(msg) ? msg : '입력값을 확인해 주세요';
  }
  return status ? `서버 오류 ${status}` : '알 수 없는 오류';
}

export class AiAuthRequiredError extends Error {
  readonly code = 'AUTH_REQUIRED' as const;
  readonly status: 401 | 403;

  constructor(
    status: 401 | 403 = 401,
    message = 'AI 가구 만들기는 로그인 후 이용할 수 있어요. 로그인해 주세요.',
  ) {
    super(message);
    this.name = 'AiAuthRequiredError';
    this.status = status;
  }
}

export class AiDailyQuotaExceededError extends Error {
  readonly code = 'DAILY_QUOTA_EXCEEDED' as const;
  readonly status = 429 as const;
  readonly quota?: AiFurnitureQuota;
  readonly retryAfterSec?: number;

  constructor(
    message = '오늘 AI 가구 생성 한도(3회)를 모두 사용했어요. 내일 0시(KST)에 초기화돼요.',
    quota?: AiFurnitureQuota,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'AiDailyQuotaExceededError';
    this.quota = quota;
    this.retryAfterSec = retryAfterSec;
  }
}

export class AiServiceError extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly quota?: AiFurnitureQuota;

  constructor(message: string, status?: number, code?: string, quota?: AiFurnitureQuota) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
    this.code = code;
    this.quota = quota;
  }
}

export type AiFurnitureRequestError =
  | AiAuthRequiredError
  | AiDailyQuotaExceededError
  | AiServiceError;

export function toAiFurnitureRequestError(err: unknown): AiFurnitureRequestError {
  if (
    err instanceof AiAuthRequiredError ||
    err instanceof AiDailyQuotaExceededError ||
    err instanceof AiServiceError
  ) {
    return err;
  }

  const status = statusOf(err);
  const code = serverCode(err);
  const msg = serverMessage(err);
  const quota = extractQuotaFromError(err);
  const retryAfterSec = extractRetryAfterSec(err);

  if (status === 401 || status === 403 || code === 'AUTH_REQUIRED') {
    const resolvedStatus: 401 | 403 = status === 403 ? 403 : 401;
    const resolvedMessage =
      msg && HANGUL_RE.test(msg)
        ? msg
        : 'AI 가구 만들기는 로그인 후 이용할 수 있어요. 로그인해 주세요.';
    return new AiAuthRequiredError(resolvedStatus, resolvedMessage);
  }

  if (
    code === 'DAILY_QUOTA_EXCEEDED' ||
    (status === 429 && code !== 'RATE_LIMIT_EXCEEDED' && quota !== undefined && quota.remaining <= 0)
  ) {
    const resolvedMessage =
      msg && HANGUL_RE.test(msg)
        ? msg
        : '오늘 AI 가구 생성 한도(3회)를 모두 사용했어요. 내일 0시(KST)에 초기화돼요.';
    return new AiDailyQuotaExceededError(resolvedMessage, quota, retryAfterSec);
  }

  if (status === 429 && code === 'RATE_LIMIT_EXCEEDED') {
    const resolvedMessage =
      msg && HANGUL_RE.test(msg)
        ? msg
        : '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.';
    return new AiServiceError(resolvedMessage, 429, code, quota);
  }

  const resolvedMessage = msg && HANGUL_RE.test(msg) ? msg : describeAiFailure(err);
  return new AiServiceError(resolvedMessage, status, code, quota);
}
