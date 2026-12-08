/**
 * `@graytower/node/stripe`: put the visitor's Graytower ID and your user ID on the Stripe objects
 * you create, so Graytower credits each payment to the right visitor.
 *
 * ```ts
 * import { checkoutMetadata } from "@graytower/node/stripe";
 * import { getVisitorId } from "@graytower/node/visitor";
 *
 * const metadata = checkoutMetadata({ visitorId: getVisitorId(request), userId: user.id });
 * await stripe.checkout.sessions.create({
 *   ...params,
 *   metadata: { ...params.metadata, ...metadata },
 *   payment_intent_data: { metadata }, // one-time payments
 * });
 * ```
 *
 * No dependencies (not even the Stripe SDK) and no runtime-specific code.
 */
import { LIMITS, PATTERNS } from "./generated/contract.js";

/** The Stripe metadata key Graytower reads the visitor's `_gt_id` from. */
export const VISITOR_METADATA_KEY = "graytower_visitor_id";

/** The Stripe metadata key Graytower reads your user ID from. */
export const USER_METADATA_KEY = "graytower_user_id";

export interface CheckoutMetadataInput {
  /** The visitor's `_gt_id` cookie: use `getVisitorId()` from `@graytower/node/visitor`. */
  visitorId?: string | null | undefined;
  /** Your own user ID: stable and opaque, such as a database primary key. Never an email. */
  userId?: string | null | undefined;
}

/**
 * Metadata to spread into a Stripe object's `metadata`. Only the IDs that are valid are present.
 * A type alias, not an interface, so it's assignable to Stripe's `MetadataParam` as is.
 */
export type CheckoutMetadata = {
  graytower_visitor_id?: string;
  graytower_user_id?: string;
};

/** The anonymous ID the API reserves for cookieless traffic. Never a real visitor. */
const COOKIELESS_ID = "00000000-0000-4000-8000-000000000000";
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * The Stripe metadata that links a payment to a visitor and a user:
 * `{ graytower_visitor_id, graytower_user_id }`.
 *
 * Spread it into the `metadata` of the Checkout Session (and `payment_intent_data.metadata` for
 * one-time payments), or of a PaymentIntent you create yourself. For subscriptions, also set
 * `checkoutMetadata({ userId })` on the Customer, so renewals are credited to the same person.
 *
 * Leaves out an ID that's missing or that Graytower would refuse (a visitor ID that isn't a
 * `_gt_id` value; an empty user ID, one longer than 256 characters, or one with control
 * characters), so a bad value never reaches Stripe. User IDs are trimmed. Never throws.
 */
export function checkoutMetadata(input: CheckoutMetadataInput = {}): CheckoutMetadata {
  const metadata: CheckoutMetadata = {};
  try {
    const visitorId = input?.visitorId;
    if (
      typeof visitorId === "string" &&
      visitorId !== COOKIELESS_ID &&
      PATTERNS.visitorId.test(visitorId)
    ) {
      metadata[VISITOR_METADATA_KEY] = visitorId;
    }
    const userId = typeof input?.userId === "string" ? input.userId.trim() : undefined;
    if (userId && userId.length <= LIMITS.userIdMaxLength && !CONTROL_CHARACTERS.test(userId)) {
      metadata[USER_METADATA_KEY] = userId;
    }
  } catch {}
  return metadata;
}
