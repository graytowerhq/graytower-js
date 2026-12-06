# @graytower/node

## 0.1.0

### Minor Changes

- 6cccc64: First release of `@graytower/node`: send custom events and attribute Stripe payments to Graytower from Node.js 20+, Bun, Deno, Vercel Functions (Node and Edge), and Cloudflare Workers. `track()` batches and retries in the background for up to 30 minutes and never throws; `send()` and `payments.attribute()` send directly and reject with typed errors. Every retry reuses the event's UUIDv7 `eventId`, so nothing counts twice.
