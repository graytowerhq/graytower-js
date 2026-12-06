import { LIMITS, PATTERNS } from "../generated/contract.js";
import { type ErrorDetail, ValidationError } from "./errors.js";
import { createEventId, isEventId } from "./uuid.js";

/**
 * Only structure is checked here: types, lengths, counts, ID formats, and byte sizes.
 * Rules that can change between API releases (reserved names, which characters a name
 * may use) are left to the server, so an older SDK never blocks what a newer API allows.
 */

/** Event properties: string values only. `undefined` values are left out. */
export type EventParams = Record<string, string | undefined>;

/** An event as the API receives it. */
export interface EventOperation {
  type: string;
  eventId: string;
  anonymousId: string;
  occurredAt?: string;
  params?: Record<string, string>;
}

export interface BuiltEvent {
  op: EventOperation;
  /** The operation serialized as JSON, as it goes into a request. */
  json: string;
  /** UTF-8 bytes of `json`. */
  bytes: number;
}

export interface PaymentAttributionRequest {
  paymentIntentId?: string;
  checkoutSessionId?: string;
  visitorId?: string;
  userId?: string;
}

const encoder = new TextEncoder();

export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(details: ErrorDetail[]): string {
  return details.map((d) => (d.path ? `${d.path}: ${d.issue}` : d.issue)).join(", ");
}

function checkString(
  details: ErrorDetail[],
  path: string,
  value: unknown,
  max: number,
  pattern?: RegExp,
): value is string {
  if (value === undefined || value === null || value === "") {
    details.push({ path, issue: "required" });
    return false;
  }
  if (typeof value !== "string") {
    details.push({ path, issue: "not_string" });
    return false;
  }
  if (value.length > max) {
    details.push({ path, issue: "too_long" });
    return false;
  }
  if (pattern && !pattern.test(value)) {
    details.push({ path, issue: "invalid_format" });
    return false;
  }
  return true;
}

/**
 * Builds the API operation for one event, or returns a `ValidationError` with every problem
 * found. Never throws for bad input; a throwing getter on the input can still throw, so the
 * caller guards it.
 */
export function buildEvent(
  name: unknown,
  input: unknown,
  nowMs: number,
): { ok: true; event: BuiltEvent } | { ok: false; error: ValidationError } {
  const details: ErrorDetail[] = [];
  const options = isRecord(input) ? input : {};
  if (!isRecord(input)) details.push({ path: "options", issue: "required" });

  checkString(details, "type", name, LIMITS.eventNameMaxLength);
  checkString(details, "anonymousId", options.anonymousId, 36, PATTERNS.anonymousId);

  let eventId = options.eventId;
  if (eventId === undefined) {
    eventId = createEventId(nowMs);
  } else if (!isEventId(eventId)) {
    details.push({ path: "eventId", issue: "not_uuid_v7" });
  }

  let occurredAt: string | undefined;
  const rawOccurredAt = options.occurredAt;
  if (rawOccurredAt instanceof Date) {
    if (Number.isNaN(rawOccurredAt.getTime())) {
      details.push({ path: "occurredAt", issue: "invalid_date" });
    } else {
      occurredAt = rawOccurredAt.toISOString();
    }
  } else if (typeof rawOccurredAt === "string") {
    occurredAt = rawOccurredAt;
  } else if (rawOccurredAt !== undefined) {
    details.push({ path: "occurredAt", issue: "not_string" });
  }

  let params: Record<string, string> | undefined;
  const rawParams = options.params;
  if (rawParams !== undefined) {
    if (!isRecord(rawParams)) {
      details.push({ path: "params", issue: "not_object" });
    } else {
      const copy: Record<string, string> = {};
      let count = 0;
      for (const key of Object.keys(rawParams)) {
        const value = rawParams[key];
        if (value === undefined) continue;
        const path = `params.${key}`;
        if (key.length === 0 || key.length > LIMITS.paramKeyMaxLength) {
          details.push({ path, issue: key.length === 0 ? "invalid_key" : "key_too_long" });
          continue;
        }
        if (typeof value !== "string") {
          details.push({ path, issue: "not_string" });
          continue;
        }
        if (value.length > LIMITS.paramValueMaxLength) {
          details.push({ path, issue: "too_long" });
          continue;
        }
        copy[key] = value;
        count++;
      }
      if (count > LIMITS.paramsMaxCount) details.push({ path: "params", issue: "too_many" });
      if (count > 0) params = copy;
    }
  }

  if (details.length > 0) {
    return {
      ok: false,
      error: new ValidationError(`Invalid event: ${describe(details)}.`, {
        code: "invalid_payload",
        details,
        eventIds: typeof eventId === "string" ? [eventId] : [],
      }),
    };
  }

  const op: EventOperation = {
    type: name as string,
    eventId: eventId as string,
    anonymousId: options.anonymousId as string,
  };
  if (occurredAt !== undefined) op.occurredAt = occurredAt;
  if (params !== undefined) op.params = params;

  const json = JSON.stringify(op);
  const bytes = utf8Bytes(json);
  if (bytes > LIMITS.operationBytes) {
    return {
      ok: false,
      error: new ValidationError(
        `The event is ${bytes} bytes; the limit is ${LIMITS.operationBytes} bytes.`,
        { code: "payload_too_large", details: [{ issue: "too_large" }], eventIds: [op.eventId] },
      ),
    };
  }
  return { ok: true, event: { op, json, bytes } };
}

/** Checks a payment attribution request: exactly one Stripe ID, and a visitor ID, a user ID, or both. */
export function buildPaymentAttribution(
  input: unknown,
): { ok: true; body: PaymentAttributionRequest } | { ok: false; error: ValidationError } {
  const details: ErrorDetail[] = [];
  const options = isRecord(input) ? input : {};
  if (!isRecord(input)) details.push({ path: "options", issue: "required" });

  const body: PaymentAttributionRequest = {};
  const hasIntent = options.paymentIntentId !== undefined;
  const hasSession = options.checkoutSessionId !== undefined;
  if (hasIntent && hasSession) {
    details.push({ path: "paymentIntentId", issue: "only_one_stripe_id" });
  } else if (!hasIntent && !hasSession) {
    details.push({ path: "paymentIntentId", issue: "required" });
  } else if (hasIntent) {
    if (
      checkString(
        details,
        "paymentIntentId",
        options.paymentIntentId,
        LIMITS.stripeIdMaxLength,
        PATTERNS.paymentIntentId,
      )
    ) {
      body.paymentIntentId = options.paymentIntentId;
    }
  } else if (
    checkString(
      details,
      "checkoutSessionId",
      options.checkoutSessionId,
      LIMITS.stripeIdMaxLength,
      PATTERNS.checkoutSessionId,
    )
  ) {
    body.checkoutSessionId = options.checkoutSessionId;
  }

  const hasVisitor = options.visitorId !== undefined;
  const hasUser = options.userId !== undefined;
  if (!hasVisitor && !hasUser)
    details.push({ path: "visitorId", issue: "visitor_or_user_required" });
  if (hasVisitor && checkString(details, "visitorId", options.visitorId, 36, PATTERNS.visitorId)) {
    body.visitorId = options.visitorId;
  }
  if (hasUser) {
    const userId = typeof options.userId === "string" ? options.userId.trim() : options.userId;
    if (checkString(details, "userId", userId, LIMITS.userIdMaxLength)) body.userId = userId;
  }

  if (details.length > 0) {
    return {
      ok: false,
      error: new ValidationError(`Invalid payment attribution: ${describe(details)}.`, {
        code: "invalid_payload",
        details,
      }),
    };
  }
  return { ok: true, body };
}
