import {
  type ErrorDetail,
  errorFromApi,
  type GraytowerError,
  NetworkError,
  type QuotaError,
} from "./errors.js";
import type { PostResult } from "./transport.js";

/**
 * Turns an HTTP result into what the client does next, following the outcome table in
 * `errors-and-retries.mdx`: done, retry with the same IDs, wait for quota, or give up.
 */
export type Outcome<T> =
  | { kind: "ok"; data: T; requestId: string | undefined }
  /** Temporary or unknown: retry every unconfirmed event with the same IDs. */
  | { kind: "retry"; error: GraytowerError; retryAfterMs: number | undefined }
  /** `quota_exceeded`: nothing is accepted until `waitMs` passes. */
  | { kind: "quota"; error: QuotaError; waitMs: number }
  /** Permanent for the whole request: don't retry. */
  | { kind: "permanent"; error: GraytowerError };

export type EventStatus = "accepted" | "duplicate";

/**
 * Why an identify call was refused for good. `crossed_identities`: the userId and email already
 * belong to two different people. `account_switch_requires_reset`: the visitor is already
 * linked to another user; the browser must reset its visitor ID before a new user is linked.
 * Other codes may be added later.
 */
export type IdentifyConflictCode =
  | "crossed_identities"
  | "account_switch_requires_reset"
  | (string & {});

/** The answer to one identify call. A conflict is permanent, but it isn't an error. */
export type IdentifyStatus =
  | { status: EventStatus }
  | { status: "conflict"; code: IdentifyConflictCode };

export type BatchItemResult = IdentifyStatus | { status: "rejected"; error: GraytowerError };

/** Used when `quota_exceeded` arrives with no wait at all, which the API doesn't do today. */
const DEFAULT_QUOTA_WAIT_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readDetails(value: unknown): ErrorDetail[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (d): d is ErrorDetail => isRecord(d) && typeof d.issue === "string",
  ) as ErrorDetail[];
}

function fallbackCode(status: number): string {
  if (status === 400) return "invalid_payload";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 413) return "payload_too_large";
  if (status === 429) return "rate_limited";
  if (status === 503) return "unavailable";
  if (status >= 500) return "internal_error";
  return `http_${status}`;
}

function invalidResponse(
  requestId: string | undefined,
  status: number,
  eventIds: string[],
): Outcome<never> {
  return {
    kind: "retry",
    error: new NetworkError(
      `The response (HTTP ${status}) couldn't be read. The events may or may not be stored; they'll be retried with the same IDs.`,
      { code: "invalid_response", requestId, status, eventIds },
    ),
    retryAfterMs: undefined,
  };
}

/**
 * Interprets one response. `parse` reads the success body and returns `undefined` when it
 * isn't the documented shape, which counts as an unknown outcome and is retried.
 */
export function interpret<T>(
  result: PostResult,
  successStatus: number,
  eventIds: string[],
  parse: (json: unknown, requestId: string | undefined) => T | undefined,
): Outcome<T> {
  if (result.kind === "failure") {
    return {
      kind: "retry",
      error: withEventIds(result.error, eventIds),
      retryAfterMs: undefined,
    };
  }
  const { status, json, retryAfterMs } = result;
  let requestId = result.requestId;

  if (status >= 200 && status < 300) {
    if (status !== successStatus) return invalidResponse(requestId, status, eventIds);
    const data = parse(json, requestId);
    if (data === undefined) return invalidResponse(requestId, status, eventIds);
    return { kind: "ok", data, requestId };
  }

  const body = isRecord(json) && isRecord(json.error) ? json.error : undefined;
  const code = typeof body?.code === "string" ? body.code : fallbackCode(status);
  if (typeof body?.requestId === "string") requestId = body.requestId;
  const bodyRetryAfter =
    typeof body?.retryAfter === "number" && body.retryAfter > 0 ? body.retryAfter : undefined;
  const retryAfterSeconds =
    bodyRetryAfter ?? (retryAfterMs === undefined ? undefined : Math.ceil(retryAfterMs / 1000));
  const message =
    typeof body?.message === "string" ? body.message : `The API answered HTTP ${status}.`;

  const error = errorFromApi(message, {
    code,
    status,
    requestId,
    details: readDetails(body?.details),
    eventIds,
    retryAfter: retryAfterSeconds,
  });

  if (code === "quota_exceeded") {
    const waitMs =
      bodyRetryAfter !== undefined
        ? bodyRetryAfter * 1000
        : (retryAfterMs ?? DEFAULT_QUOTA_WAIT_MS);
    return { kind: "quota", error: error as QuotaError, waitMs };
  }
  if (error.retryable) return { kind: "retry", error, retryAfterMs };
  return { kind: "permanent", error };
}

function withEventIds(error: NetworkError, eventIds: string[]): NetworkError {
  return new NetworkError(error.message, {
    code: error.code,
    eventIds,
    cause: error.cause,
  });
}

/** Reads `{ data: { eventId, status } }` from a single-event response. */
export function parseSingle(eventId: string) {
  return (json: unknown): EventStatus | undefined => {
    if (!isRecord(json) || !isRecord(json.data)) return undefined;
    const { status } = json.data;
    if (json.data.eventId !== eventId) return undefined;
    return status === "accepted" || status === "duplicate" ? status : undefined;
  };
}

/** Reads `{ data: { eventId, status, code? } }` from an identify response. */
export function parseIdentify(eventId: string) {
  return (json: unknown): IdentifyStatus | undefined => {
    if (!isRecord(json) || !isRecord(json.data)) return undefined;
    const { status, code } = json.data;
    if (json.data.eventId !== eventId) return undefined;
    if (status === "accepted" || status === "duplicate") return { status };
    if (status === "conflict" && typeof code === "string") return { status, code };
    return undefined;
  };
}

/** Reads `{ data: { results } }`: one result per operation, in request order. */
export function parseBatch(eventIds: string[]) {
  return (json: unknown, requestId: string | undefined): BatchItemResult[] | undefined => {
    if (!isRecord(json) || !isRecord(json.data) || !Array.isArray(json.data.results)) {
      return undefined;
    }
    const results = json.data.results;
    if (results.length !== eventIds.length) return undefined;
    const parsed: BatchItemResult[] = [];
    for (let i = 0; i < results.length; i++) {
      const item = results[i];
      const eventId = eventIds[i] as string;
      if (!isRecord(item)) return undefined;
      if (item.eventId !== eventId && !(item.status === "rejected" && item.eventId === null)) {
        return undefined;
      }
      if (item.status === "accepted" || item.status === "duplicate") {
        parsed.push({ status: item.status });
      } else if (item.status === "conflict" && typeof item.code === "string") {
        parsed.push({ status: "conflict", code: item.code });
      } else if (item.status === "rejected" && isRecord(item.error)) {
        const code = typeof item.error.code === "string" ? item.error.code : "invalid_payload";
        const details = readDetails(item.error.details);
        const summary = details?.length
          ? `: ${details.map((d) => (d.path ? `${d.path} ${d.issue}` : d.issue)).join(", ")}`
          : "";
        parsed.push({
          status: "rejected",
          error: errorFromApi(`The API rejected the event (${code})${summary}.`, {
            code,
            details,
            requestId,
            eventIds: [eventId],
          }),
        });
      } else {
        return undefined;
      }
    }
    return parsed;
  };
}

export interface AttributionData {
  /** The attributed PaymentIntent. `null` only for a test key (`gtt_`) request that named a `checkoutSessionId`: test mode doesn't ask Stripe for it. */
  paymentIntentId: string | null;
  /** Whether this request wrote the IDs to Stripe. Always `false` for a test key. */
  updated: boolean;
  /** Whether the payment has succeeded and is recorded in Graytower with this attribution. */
  ingested: boolean;
  /** `true` for a test key (`gtt_`): the request was valid, and nothing was written to Stripe or Graytower. */
  test?: true;
}

/** Reads `{ data: { paymentIntentId, updated, ingested, test? } }`. */
export function parseAttribution(json: unknown): AttributionData | undefined {
  if (!isRecord(json) || !isRecord(json.data)) return undefined;
  const { paymentIntentId, updated, ingested, test } = json.data;
  if (
    (typeof paymentIntentId !== "string" && paymentIntentId !== null) ||
    typeof updated !== "boolean" ||
    typeof ingested !== "boolean" ||
    (test !== undefined && test !== true)
  ) {
    return undefined;
  }
  return test === true
    ? { paymentIntentId, updated, ingested, test }
    : { paymentIntentId, updated, ingested };
}
