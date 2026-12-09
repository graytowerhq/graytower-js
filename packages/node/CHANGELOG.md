# @graytower/node

## 0.4.0

### Minor Changes

- e09d9eb: Add `identify()`, which links a visitor to your own user after sign-up or sign-in. By default it's queued with `track()` events and sent in the same ordered batch. `identify(input, { send: true })` sends it now and resolves with `accepted`, `duplicate`, or a `conflict` with its code (`crossed_identities` or `account_switch_requires_reset`). A conflict isn't an error and is never retried. `stats()` gains `identifyConflicts`.

## 0.3.0

### Minor Changes

- 475ed9a: `payments.attribute()` now reads test-mode answers. With a test key (`gtt_…`) it resolves with `test: true`, and with `paymentIntentId: null` when you passed a `checkoutSessionId`, instead of retrying the request as unreadable. `AttributionData.paymentIntentId` is typed `string | null` to match.

## 0.2.0

### Minor Changes

- 59fc897: Add `checkoutMetadata()` in `@graytower/node/stripe`. It returns `{ graytower_visitor_id, graytower_user_id }` to put in the metadata of a Checkout Session, PaymentIntent, or Customer, so Graytower credits the payment to the right visitor. It leaves out an ID that's missing or invalid, and never throws. It's a separate import path, so the main entry doesn't grow.
- 657eee9: Add `getVisitorId()` in `@graytower/node/visitor`. It reads the visitor's `_gt_id` cookie from a Web `Request`, the Next.js `cookies()` store, an Express `req`, a Hono context, a Fastify `request`, a `Headers` object, or a raw `Cookie` header. It returns `undefined` when the cookie is missing or invalid, and never throws. It's a separate import path, so the main entry doesn't grow.

## 0.1.0

### Minor Changes

- 6cccc64: First release of `@graytower/node`: send custom events and attribute Stripe payments to Graytower from Node.js 20+, Bun, Deno, Vercel Functions (Node and Edge), and Cloudflare Workers. `track()` batches and retries in the background for up to 30 minutes and never throws; `send()` and `payments.attribute()` send directly and reject with typed errors. Every retry reuses the event's UUIDv7 `eventId`, so nothing counts twice.
