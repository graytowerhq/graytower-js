# @graytower/node

## 1.3.1

### Patch Changes

- 5f7e932: `GraytowerErrorCode` includes `plan_required`, the API's new error code for a feature the workspace's plan doesn't include. No API the SDK calls returns it today.

## 1.3.0

### Minor Changes

- d6170de: First-party proxy adapters for Express, Hono, and Fastify.
  - `graytowerProxy()` in `@graytower/node/express` and `@graytower/node/hono`, and `graytowerProxyPlugin()` in `@graytower/node/fastify`: serve the Graytower tracker from your own domain, and pass everything else on to your app.
  - The visitor's IP: `req.ip` in Express and `request.ip` in Fastify (the socket address, or what `trust proxy` / `trustProxy` allows), and the connection's address in Hono on Node.js, Bun, and Deno, with the platform's own header on Workers, Vercel, and Netlify. Each takes a `clientIp` option.
  - Express forwards the body even when `express.text()` or `express.raw()` ran first, and warns once when `express.json()` did; mount it before your body parsers. The Fastify plugin is encapsulated, with its own raw-body parser, so the app's parsers are untouched.
  - The adapters import the proxy from `@graytower/node/proxy`, so an app shares one copy. Size budgets for `/express`, `/hono`, and `/fastify` are now 2.5 KB.

## 1.2.0

### Minor Changes

- 853e696: First-party proxy.
  - New `@graytower/node/proxy` (about 2.3 KB): `createProxy()` returns one Web-standard handler that serves the Graytower tracker from your own domain, for Cloudflare Workers, Vercel, Netlify, Next.js route handlers, and any runtime with `fetch`.
  - It forwards only the tracker's paths (`<prefix>/js/*.js`, `<prefix>/api/collect`, `<prefix>/api/stripe/attribution`), with the website's proxy secret (`GRAYTOWER_PROXY_SECRET`, `gtp_…`) and the visitor's IP and location from the platform: `CF-Connecting-IP` and `request.cf` on Workers, `x-real-ip` and the `x-vercel-ip-*` headers on Vercel, Netlify's header on Netlify. Elsewhere, pass `{ clientIp }`. Headers the browser sends are never trusted.
  - Cookies and authorization headers are never forwarded; scripts keep Graytower's caching, and the collector's answers are never cached.
  - It never throws: a missing or refused secret is logged, the scripts are still served, and an unreachable Graytower answers 502.
- 548308d: First-party proxy for Next.js `proxy.ts`.
  - New `createNextProxy({ prefix })` in `@graytower/node/next`: serves the tracker from your own domain in `proxy.ts` (`middleware.ts` before Next.js 16). It answers the tracker's paths under the prefix and resolves to `undefined` for everything else, so your own proxy logic carries on: `return (await graytower(request)) ?? NextResponse.next()`.
  - Built on `@graytower/node/proxy`, which it imports from the package, so the app shares one copy. On Vercel, the visitor's IP and location come from the platform; elsewhere, pass `clientIp`.
  - Without a prefix it serves nothing and logs an error once, instead of taking over other paths.

### Patch Changes

- 48f2240: Fix `next build` failing for apps that import `@graytower/node/next` in a route handler ("Could not parse module … app-router-context.js"). The helpers no longer import `next/navigation`; they still let Next's own errors (dynamic rendering, prerender bailouts) through, and still don't throw outside a request.

## 1.1.0

### Minor Changes

- d534e31: Cross-domain links built on the server.
  - New `crossDomainUrl(url, { visitorId })` in `@graytower/node/visitor`: adds `_gt_vid` to a link or redirect to another root domain of the same website, as the browser script does for clicked links, so the visitor stays the same person there. The visit there starts a new session.
  - It keeps the other query parameters, their encoding, and the fragment, replaces Graytower parameters already in the URL, and returns the URL unchanged when the visitor ID is missing or invalid (as on cookieless websites) or the URL isn't an absolute `http(s)` URL. It never throws.
  - New `VISITOR_PARAM` constant (`"_gt_vid"`).
- de388a9: Express, Hono, and Fastify middleware.
  - New `@graytower/node/express`, `@graytower/node/hono`, and `@graytower/node/fastify` (about 1.3 KB each). The middleware gives each request a helper (`req.graytower`, `c.get("graytower")`, `request.graytower`) with the visitor ID already read from the `_gt_id` cookie: `track()`, `send()`, `identify()`, `signup()`, and `crossDomainUrl()`, with `anonymousId` filled in.
  - Pass your `Graytower` client, or a function that creates one for a request (Cloudflare Workers). The function runs only for requests that track something.
  - The Fastify plugin isn't encapsulated, as with `fastify-plugin`: registered at the root, every route has `request.graytower`. In Hono, `Graytower<Events>` types `c.get("graytower")`.
  - Nothing is imported from the frameworks at runtime. `hono` and `fastify` are optional peer dependencies, for the typings.
- 2c78f14: Next.js helpers.
  - New `@graytower/node/next` (about 1.6 KB): `track()`, `send()`, `identify()`, `signup()`, `visitorId()`, and `crossDomainUrl()` for route handlers, server actions, and server components. They read the visitor from `cookies()` and send what they queue through `after()`, so it's delivered before the function stops. Next.js 15.1 or newer.
  - One shared client per process, created on first use from `GRAYTOWER_SERVER_EVENT_KEY` (`getGraytower()`). `createGraytowerNext(client)` binds the helpers to your own client, for other options or typed events.
  - Next's own control flow (dynamic rendering, `redirect()`) passes through; outside a request the helpers don't throw, and the event goes out without a visitor ID.
  - `next` is an optional peer dependency. The helpers import the client from `@graytower/node`, so the app and the helpers share one copy.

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
