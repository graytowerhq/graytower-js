# @graytower/node

## 1.0.0

### Major Changes

- 71b0918: 1.0.0: the same code as 0.5.0, now stable. From here, `@graytower/node` follows semantic versioning: a breaking change comes only in a new major version, with a migration guide.

  The README now lists each entry's bundle size and the cold-start cost, and no longer carries the 0.x note.

## 0.5.0

### Minor Changes

- 6da4daf: Events by user ID, and lifecycle events.
  - `track()` and `send()` take a `userId`, with or without `anonymousId`. Send it alone from jobs and webhooks with no visitor cookie in hand; the event joins the user's journey once they're identified. With both, the event also links the visitor to the user, as `identify()` does.
  - `send()` can now resolve with `{ status: "conflict", code }` when that link is refused (the event is still stored). `SendResult` is a union, so code that reads `result.status` as only `accepted | duplicate | disabled` needs a `conflict` branch.
  - New `signup()`: identify, counted as the person's signup. Queued by default, or `{ send: true }` for the answer, like `identify()`.
  - `trial_started` and `free_trial` are typed with their fixed `plan` param, whatever your event map.
  - `stats().identifyConflicts` now also counts conflicts from signups and from events with both IDs.

### Patch Changes

- 8faf217: A version-8 UUID is no longer accepted as an `anonymousId`, matching the API: it's reported as a `ValidationError` instead of being sent and rejected.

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
