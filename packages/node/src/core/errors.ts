import { type ApiErrorCode, RETRY_RULES } from "../generated/contract.js";

/** Points at the field with a problem. The same shape the API returns in `error.details`. */
export interface ErrorDetail {
  /** Dotted path into the request, such as `params.plan`. */
  path?: string;
  /** A short, stable name for the problem, such as `too_long` or `not_uuid_v7`. */
  issue: string;
  /** `stale_event` only: the server's clock. */
  serverTime?: string;
  /** `stale_event` only: the time held in the event. */
  eventTime?: string;
}

/** Codes the SDK itself reports, next to the API's own codes. */
export type SdkErrorCode =
  /** The request failed before a response arrived (DNS, connection reset, a refused redirect). */
  | "network_error"
  /** No response within `timeoutMs`. */
  | "timeout"
  /** A response arrived but couldn't be read: empty, truncated, or not the documented shape. */
  | "invalid_response"
  /** The queue was full, so the oldest queued events were dropped. */
  | "queue_overflow"
  /** An option passed to `new Graytower()` is invalid. */
  | "invalid_config"
  /** The key isn't a server key of the right kind. */
  | "invalid_api_key"
  /** No key was configured for this call. */
  | "missing_api_key"
  /** `send()` or `payments.attribute()` was called after `shutdown()`. */
  | "client_shutdown"
  /** `shutdown()` ran out of time or attempts with events still unsent. */
  | "shutdown_unsent"
  /** A bug in the SDK. Please report it with the message. */
  | "internal_sdk_error";

/** Every code a `GraytowerError` can carry. New API codes may appear: handle unknown ones by `retryable`. */
export type GraytowerErrorCode = ApiErrorCode | SdkErrorCode | (string & {});

export interface GraytowerErrorOptions {
  code: GraytowerErrorCode;
  retryable?: boolean;
  requestId?: string | undefined;
  status?: number | undefined;
  details?: ErrorDetail[] | undefined;
  eventIds?: string[] | undefined;
  retryAfter?: number | undefined;
  cause?: unknown;
}

/**
 * Base class of every error the SDK throws or passes to `onError`.
 * Branch on `code` (stable), never on `message` (written for people, may change).
 */
export class GraytowerError extends Error {
  /** Stable error code: one of the API's codes or the SDK's own. */
  readonly code: GraytowerErrorCode;
  /** Whether sending the same events again later can succeed. */
  readonly retryable: boolean;
  /** The API's `Request-Id`, when a response arrived. Quote it when contacting support. */
  readonly requestId: string | undefined;
  /** The HTTP status, when a response arrived. */
  readonly status: number | undefined;
  /** Which fields had a problem, when the API or the SDK's validation said so. */
  readonly details: ErrorDetail[];
  /** The events this error is about. Empty for errors that aren't about specific events. */
  readonly eventIds: string[];

  constructor(message: string, options: GraytowerErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "GraytowerError";
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.requestId = options.requestId;
    this.status = options.status;
    this.details = options.details ?? [];
    this.eventIds = options.eventIds ?? [];
  }
}

/** The input breaks a rule of the API (`invalid_payload`, `payload_too_large`) or the SDK's options are invalid (`invalid_config`). Don't retry. */
export class ValidationError extends GraytowerError {
  constructor(message: string, options: GraytowerErrorOptions) {
    super(message, { ...options, retryable: false });
    this.name = "ValidationError";
  }
}

/** The key is missing, unknown, revoked, or of the wrong kind (`unauthorized`, `forbidden`, `invalid_api_key`, `missing_api_key`). Don't retry. */
export class AuthError extends GraytowerError {
  constructor(message: string, options: GraytowerErrorOptions) {
    super(message, { ...options, retryable: false });
    this.name = "AuthError";
  }
}

/** Too many requests (`rate_limited`). Retry after `retryAfter` seconds. */
export class RateLimitError extends GraytowerError {
  /** Seconds to wait before retrying, from `Retry-After`, when the API sent it. */
  readonly retryAfter: number | undefined;

  constructor(message: string, options: GraytowerErrorOptions) {
    super(message, { ...options, retryable: true });
    this.name = "RateLimitError";
    this.retryAfter = options.retryAfter;
  }
}

/** The workspace reached its tracked-event limit (`quota_exceeded`). Events sent before `retryAfter` seconds pass are refused, not stored later. */
export class QuotaError extends GraytowerError {
  /** Seconds until events are accepted again. */
  readonly retryAfter: number | undefined;

  constructor(message: string, options: GraytowerErrorOptions) {
    super(message, { ...options, retryable: true });
    this.name = "QuotaError";
    this.retryAfter = options.retryAfter;
  }
}

/**
 * The event is more than 24 hours old or more than 5 minutes ahead (`stale_event`). Never retry:
 * the job that sent it is too old, or the clock of the machine that created the `eventId` is wrong.
 * Compare `details[0].serverTime` with `details[0].eventTime`.
 */
export class StaleEventError extends GraytowerError {
  constructor(message: string, options: GraytowerErrorOptions) {
    super(message, { ...options, retryable: false });
    this.name = "StaleEventError";
  }
}

/** No readable answer arrived (`network_error`, `timeout`, `invalid_response`). The event may or may not be stored: retry it with the same `eventId`. */
export class NetworkError extends GraytowerError {
  constructor(message: string, options: GraytowerErrorOptions) {
    super(message, { ...options, retryable: true });
    this.name = "NetworkError";
  }
}

/** Whether an API error code can succeed on a later attempt. Unknown codes are judged by status, as the API's versioning policy asks. */
export function isRetryableCode(code: string, status: number | undefined): boolean {
  const rule = (RETRY_RULES as Record<string, string>)[code];
  if (rule !== undefined) return rule !== "permanent";
  return status === undefined || status === 429 || status === 408 || status >= 500;
}

/** Builds the error class that matches an API error code. */
export function errorFromApi(message: string, options: GraytowerErrorOptions): GraytowerError {
  switch (options.code) {
    case "invalid_payload":
    case "payload_too_large":
      return new ValidationError(message, options);
    case "stale_event":
      return new StaleEventError(message, options);
    case "unauthorized":
    case "forbidden":
      return new AuthError(message, options);
    case "rate_limited":
      return new RateLimitError(message, options);
    case "quota_exceeded":
      return new QuotaError(message, options);
    default:
      return new GraytowerError(message, {
        ...options,
        retryable: isRetryableCode(options.code, options.status),
      });
  }
}
