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
  anonymousId?: string;
  userId?: string;
  occurredAt?: string;
  params?: Record<string, string>;
}

/** An identify call as the API receives it. */
export interface IdentifyOperation {
  kind: "identify";
  eventId: string;
  anonymousId: string;
  userId?: string;
  email?: string;
  occurredAt?: string;
}

/** A signup as the API receives it: an identify call recorded as the person's signup. */
export interface SignupOperation {
  type: "signup";
  eventId: string;
  anonymousId: string;
  userId?: string;
  email?: string;
  occurredAt?: string;
}

/** Any operation the events endpoints take. */
export type Operation = EventOperation | IdentifyOperation | SignupOperation;

/** An operation ready to send: an event, an identify call, or a signup. */
export interface BuiltOperation<Op extends Operation = EventOperation> {
  op: Op;
  /** The operation serialized as JSON, as it goes into a request. */
  json: string;
  /** UTF-8 bytes of `json`. */
  bytes: number;
}

export type BuiltEvent = BuiltOperation<EventOperation>;
export type BuiltIdentify = BuiltOperation<IdentifyOperation | SignupOperation>;

/** A short name for logs: the event name, or `identify`. */
export function operationLabel(op: Operation): string {
  return "kind" in op ? op.kind : op.type;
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
  // anonymousId, userId, or both: the server decides, since a cookieless website needs neither.
  if (options.anonymousId !== undefined) {
    checkString(details, "anonymousId", options.anonymousId, 36, PATTERNS.anonymousId);
  }
  const userId = readUserId(details, options.userId);

  const eventId = readEventId(details, options.eventId, nowMs);
  const occurredAt = readOccurredAt(details, options.occurredAt);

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

  const op: EventOperation = { type: name as string, eventId: eventId as string };
  if (options.anonymousId !== undefined) op.anonymousId = options.anonymousId as string;
  if (userId !== undefined) op.userId = userId;
  if (occurredAt !== undefined) op.occurredAt = occurredAt;
  if (params !== undefined) op.params = params;

  const built = serialize(op, "event");
  return built.ok ? { ok: true, event: built.operation } : built;
}

/**
 * Builds the API operation for one identify call, or a signup (`signup: true`): a visitor ID,
 * and a user ID, an email, or both. Like `buildEvent`, it checks structure only; the server
 * decides whether a user ID looks like an email.
 */
export function buildIdentify(
  input: unknown,
  nowMs: number,
  signup = false,
): { ok: true; operation: BuiltIdentify } | { ok: false; error: ValidationError } {
  const details: ErrorDetail[] = [];
  const options = isRecord(input) ? input : {};
  if (!isRecord(input)) details.push({ path: "input", issue: "required" });

  checkString(details, "anonymousId", options.anonymousId, 36, PATTERNS.anonymousId);
  const eventId = readEventId(details, options.eventId, nowMs);
  const occurredAt = readOccurredAt(details, options.occurredAt);

  let userId: string | undefined;
  let email: string | undefined;
  const hasUser = options.userId !== undefined;
  const hasEmail = options.email !== undefined;
  if (!hasUser && !hasEmail) details.push({ path: "userId", issue: "user_or_email_required" });
  if (hasUser) userId = readUserId(details, options.userId);
  if (hasEmail) {
    const value = typeof options.email === "string" ? options.email.trim() : options.email;
    if (checkString(details, "email", value, LIMITS.emailMaxLength)) email = value;
  }

  if (details.length > 0) {
    return {
      ok: false,
      error: new ValidationError(
        `Invalid ${signup ? "signup" : "identify"}: ${describe(details)}.`,
        {
          code: "invalid_payload",
          details,
          eventIds: typeof eventId === "string" ? [eventId] : [],
        },
      ),
    };
  }

  const op: IdentifyOperation | SignupOperation = signup
    ? { type: "signup", eventId: eventId as string, anonymousId: options.anonymousId as string }
    : { kind: "identify", eventId: eventId as string, anonymousId: options.anonymousId as string };
  if (userId !== undefined) op.userId = userId;
  if (email !== undefined) op.email = email;
  if (occurredAt !== undefined) op.occurredAt = occurredAt;
  return serialize(op, signup ? "signup" : "identify");
}

/** A user ID, trimmed. `undefined` when it's left out or invalid (the issue is in `details`). */
function readUserId(details: ErrorDetail[], value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = typeof value === "string" ? value.trim() : value;
  return checkString(details, "userId", trimmed, LIMITS.userIdMaxLength) ? trimmed : undefined;
}

function readEventId(details: ErrorDetail[], value: unknown, nowMs: number): unknown {
  if (value === undefined) return createEventId(nowMs);
  if (!isEventId(value)) details.push({ path: "eventId", issue: "not_uuid_v7" });
  return value;
}

function readOccurredAt(details: ErrorDetail[], value: unknown): string | undefined {
  if (value instanceof Date) {
    if (!Number.isNaN(value.getTime())) return value.toISOString();
    details.push({ path: "occurredAt", issue: "invalid_date" });
  } else if (typeof value === "string") {
    return value;
  } else if (value !== undefined) {
    details.push({ path: "occurredAt", issue: "not_string" });
  }
  return undefined;
}

function serialize<Op extends Operation>(
  op: Op,
  what: string,
): { ok: true; operation: BuiltOperation<Op> } | { ok: false; error: ValidationError } {
  const json = JSON.stringify(op);
  const bytes = utf8Bytes(json);
  if (bytes > LIMITS.operationBytes) {
    return {
      ok: false,
      error: new ValidationError(
        `The ${what} is ${bytes} bytes; the limit is ${LIMITS.operationBytes} bytes.`,
        { code: "payload_too_large", details: [{ issue: "too_large" }], eventIds: [op.eventId] },
      ),
    };
  }
  return { ok: true, operation: { op, json, bytes } };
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
    const userId = readUserId(details, options.userId);
    if (userId !== undefined) body.userId = userId;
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
