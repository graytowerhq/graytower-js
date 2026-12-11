// Generated from openapi/v1.json by scripts/generate-contract.mjs. Don't edit.
// Run `pnpm generate` after updating the spec.

export const API_VERSION = "1.0.0";

export const LIMITS = {
  "singleBodyBytes": 16384,
  "batchBodyBytes": 262144,
  "batchOperations": 100,
  "operationBytes": 16384,
  "eventNameMaxLength": 64,
  "paramsMaxCount": 10,
  "paramKeyMaxLength": 64,
  "paramValueMaxLength": 255,
  "stripeIdMaxLength": 255,
  "userIdMaxLength": 256,
  "emailMaxLength": 320
} as const;

export const PATTERNS = {
  eventId: new RegExp("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"),
  anonymousId: new RegExp("^(?![0-9a-fA-F]{8}-[0-9a-fA-F]{4}-8)([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$"),
  paymentIntentId: new RegExp("^pi_[A-Za-z0-9_]+$"),
  checkoutSessionId: new RegExp("^cs_[A-Za-z0-9_]+$"),
  visitorId: new RegExp("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"),
};

/** How to handle each API error code: never retry, retry, or retry only after Retry-After. */
export const RETRY_RULES = {
  "invalid_payload": "permanent",
  "stale_event": "permanent",
  "unauthorized": "permanent",
  "forbidden": "permanent",
  "plan_required": "permanent",
  "identity_mode_limited": "permanent",
  "stripe_not_connected": "permanent",
  "checkout_incomplete": "permanent",
  "payment_intent_unavailable": "permanent",
  "metadata_conflict": "permanent",
  "payload_too_large": "permanent",
  "rate_limited": "retry",
  "quota_exceeded": "retry_after",
  "internal_error": "retry",
  "unavailable": "retry"
} as const;

export type ApiErrorCode = keyof typeof RETRY_RULES;
