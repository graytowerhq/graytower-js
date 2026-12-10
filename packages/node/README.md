# @graytower/node

Send custom events and attribute Stripe payments to [Graytower](https://graytower.app) from your backend. Batching, retries, and safe deduplication are built in.

Runs on Node.js 20+, Bun, Deno, Vercel Functions (Node and Edge), and Cloudflare Workers. No runtime dependencies.

## Quick start

```sh
npm install @graytower/node
```

Create a **Custom events** server key in **Website → Settings → Developer → Server API keys**, and set it as `GRAYTOWER_SERVER_EVENT_KEY` in your server's environment.

```ts
import { Graytower } from "@graytower/node";
import { getVisitorId } from "@graytower/node/visitor";

const graytower = new Graytower(); // reads GRAYTOWER_SERVER_EVENT_KEY

// In your signup handler:
graytower.track("account_created", {
  anonymousId: getVisitorId(request), // the visitor's Graytower ID, from the _gt_id cookie
  params: { plan: "pro" },
});
```

The event joins that visitor's journey in Graytower, next to their pageviews and payments.

On a long-running server (Docker, Kubernetes, Railway, Fly, a VM), send what's queued before the process stops:

```ts
process.on("SIGTERM", () => graytower.shutdown());
```

In serverless functions and on Edge runtimes, see [Serverless and Edge](#serverless-and-edge).

## The visitor ID

`anonymousId` is the value of the `_gt_id` cookie that the Graytower tracker sets in the browser. Read it from the request that triggered the action. Don't invent one: a new UUID creates a new, separate visitor, and the event won't join the journey.

`getVisitorId()` reads it for you, from whatever your framework hands you:

```ts
import { getVisitorId } from "@graytower/node/visitor";

getVisitorId(request); // a Web Request: Next.js route handlers, NextRequest, Remix, SvelteKit, Workers
getVisitorId(await cookies()); // Next.js cookies() in server actions and components
getVisitorId(req); // Express (with or without cookie-parser)
getVisitorId(c); // Hono
getVisitorId(request); // Fastify
getVisitorId(req.headers.cookie); // a raw Cookie header
```

It returns `undefined` when the cookie is missing or isn't a valid visitor ID, never a made-up ID, and it never throws. It has no dependencies and works on every runtime the SDK supports.

No visitor ID in hand, as in a cron job or a webhook from another service? Send the event with your [`userId`](#events-by-user-id) instead.

On a website with cookieless tracking, Graytower keeps no visitor profiles and sets no cookie, so `getVisitorId()` returns `undefined`. There, `anonymousId` and `userId` are both optional and ignored, and each event is stored on its own.

### Links to your other domains

When a website has more than one root domain (say `example.com` and `example.net`), the Graytower script keeps the visitor across them by adding `_gt_vid` to links people click. A redirect or link your server builds doesn't go through the script, so build it with `crossDomainUrl()`:

```ts
import { crossDomainUrl, getVisitorId } from "@graytower/node/visitor";

const url = crossDomainUrl("https://checkout.example.net/pay?plan=pro", {
  visitorId: getVisitorId(request),
});
// https://checkout.example.net/pay?plan=pro&_gt_vid=…
return Response.redirect(url, 303);
```

The Graytower script on the destination adopts the visitor ID and removes `_gt_vid` from the address bar. The destination must be a root registered on the same website, with the script installed.

- **The person carries over, the session doesn't:** a link from the server starts a new session on the destination. Links people click, decorated by the script, continue the session.
- Other query parameters, their encoding, and the fragment are kept. Graytower parameters already in the URL are replaced.
- Without a valid visitor ID (no cookie yet, or a cookieless website), or for a URL that isn't an absolute `http(s)` URL, it returns the URL unchanged. It never throws.
- `_gt_vid` is analytics context, not a credential: anyone with the link joins that visitor, so don't put it in links you share publicly or send by email.

## Next.js

In route handlers, server actions, and server components, import the helpers from `@graytower/node/next`. They read the visitor from `cookies()`, so there's no `anonymousId` to pass, and they send what they queue through `after()`, so it's delivered before the function stops.

```ts
"use server";
import { signup, track } from "@graytower/node/next";

export async function createAccount(form: FormData) {
  const user = await db.users.create(form);
  await signup({ userId: user.id, email: user.email });
  await track("plan_selected", { params: { plan: "pro" } });
}
```

`track()`, `identify()`, and `signup()` return once the call is queued and never throw. `send()` (and `{ send: true }` on `identify()` and `signup()`) sends now and resolves with the API's answer. `visitorId()` and `crossDomainUrl(url)` read the same cookie. They need Next.js 15.1 or newer.

- **One client per process**, created on first use from `GRAYTOWER_SERVER_EVENT_KEY`. `getGraytower()` returns it.
- **Other options or typed events:** bind the helpers to your own client once, in a module, and import them from there:

  ```ts
  // lib/graytower.ts
  import { Graytower } from "@graytower/node";
  import { createGraytowerNext } from "@graytower/node/next";

  export const graytower = createGraytowerNext(new Graytower<Events>({ debug: true }));
  // elsewhere: await graytower.track("plan_selected", { params: { plan: "pro" } });
  ```

- **Outside a request** (scripts, cron jobs, `instrumentation.ts`), there's no cookie and no `after()`. Use a client from `@graytower/node` there, with a `userId`, and `await graytower.flush()` before exiting.
- Calling a helper reads `cookies()`, so the page or route renders on each request, as with any use of `cookies()`.

## Express, Hono, and Fastify

The middleware gives each request a Graytower helper with the visitor ID already read from the cookie: `track()`, `send()`, `identify()`, `signup()`, and `crossDomainUrl()`, with `anonymousId` filled in. Pass your own client; each import adds 1.4 to 2 KB. The same imports have the [first-party proxy](#first-party-proxy) adapters.

```ts
// Express
import { graytowerMiddleware } from "@graytower/node/express";

app.use(graytowerMiddleware(graytower));
app.post("/signup", (req, res) => {
  req.graytower.signup({ userId: user.id, email: user.email });
});
```

```ts
// Hono
import { graytowerMiddleware } from "@graytower/node/hono";

const app = new Hono().use(graytowerMiddleware(graytower));
app.post("/upgrade", (c) => {
  c.get("graytower").track("plan_upgraded", { params: { plan: "pro" } });
  return c.json({ ok: true });
});
```

```ts
// Fastify: register it at the root, and every route has it
import { graytowerPlugin } from "@graytower/node/fastify";

await app.register(graytowerPlugin(graytower));
app.post("/login", async (request) => {
  request.graytower.identify({ userId: user.id });
});
```

- **`anonymousId` defaults to the request's visitor.** Pass your own to override it, and pass `userId` as usual. Without a cookie (or on a cookieless website), `visitorId` is `undefined`: send events with a `userId` there.
- **One client per process** on a long-running server: create it once and pass it in. On Cloudflare Workers, pass a function instead, and it creates a client for each request that tracks something: `graytowerMiddleware((c) => new Graytower({ apiKey: c.env.GRAYTOWER_SERVER_EVENT_KEY, ctx: c.executionCtx }))`.
- **Typed events:** in Hono, `graytowerMiddleware(new Graytower<Events>())` types `c.get("graytower")` (if you declare your app's `Variables` yourself, add `GraytowerVariables<Events>`). In Express and Fastify, `req.graytower` uses the default event map; for your own, narrow it: `req.graytower as GraytowerRequest<Events>`.
- The middleware never throws and always passes the request on. `track()`, `identify()`, and `signup()` behave as on the client: queued, never throwing.
- Typings: Fastify 5 and Hono 5 need a newer TypeScript than the SDK's 5.0 minimum. Use the version your framework asks for.

## First-party proxy

Serve the Graytower tracker from your own domain, through your own server, so fewer ad blockers stop it. `@graytower/node/proxy` is one Web-standard handler, `(request) => Response`:

```ts
// A Cloudflare Worker on your domain, routed at example.com/_e/*
import { createProxy } from "@graytower/node/proxy";

export default {
  fetch(request, env) {
    return createProxy({ secret: env.GRAYTOWER_PROXY_SECRET, prefix: "/_e" })(request);
  },
};
```

```ts
// Next.js: proxy.ts (middleware.ts before Next.js 16)
import { NextResponse, type NextRequest } from "next/server";
import { createNextProxy } from "@graytower/node/next";

const graytower = createNextProxy({ prefix: "/_e" }); // reads GRAYTOWER_PROXY_SECRET

export async function proxy(request: NextRequest) {
  return (await graytower(request)) ?? NextResponse.next();
}
export const config = { matcher: ["/_e/:path*"] };
```

`createNextProxy()` answers the tracker's paths under the prefix and resolves to `undefined` for everything else, so your own proxy logic carries on after it. Its prefix is required, and the `matcher` has to be written out as a literal (Next.js reads it at build time). If you'd rather not use `proxy.ts`, a catch-all route handler works too: `export { proxy as GET, proxy as HEAD, proxy as POST, proxy as OPTIONS }` in `app/e/[...path]/route.ts`, with `proxy = createProxy({ prefix: "/e" })`.

```ts
// Express: before express.json(), so it forwards the body as the browser sent it
import { graytowerProxy } from "@graytower/node/express";
app.use(graytowerProxy({ prefix: "/_e" }));

// Hono: before anything that reads the body
import { graytowerProxy } from "@graytower/node/hono";
app.use(graytowerProxy({ prefix: "/_e" }));

// Fastify: adds routes for the tracker's paths only, with its own body parser
import { graytowerProxyPlugin } from "@graytower/node/fastify";
await app.register(graytowerProxyPlugin({ prefix: "/_e" }));
```

The adapters pass everything that isn't the tracker on to your app. For the visitor's IP, Express and Fastify use `req.ip` and `request.ip`: the socket address, or, if you've set Express's `trust proxy` or Fastify's `trustProxy`, the address your load balancer reports. Hono uses the connection's address on Node.js, Bun, and Deno, and the platform's own header on Workers, Vercel, and Netlify. Each takes a `clientIp` option to read it yourself.

Then load the tracker from the prefix, `<script defer src="/_e/js/script.js" …>`, with the rest of the snippet unchanged. The script sends its events next to itself, to `/_e/api/collect`.

- **The proxy secret** (`gtp_…`, in **Developer settings**) tells Graytower to trust the visitor's IP and location that the proxy forwards. Without it, every visitor is counted at your server's IP and location, and Graytower may filter the traffic as coming from a hosting network. Keep it on the server, like an API key. A website has up to two, so you can rotate without downtime.
- **The visitor's IP comes from your platform, never from a header the browser sent:** `CF-Connecting-IP` on Cloudflare Workers, `x-real-ip` on Vercel, Netlify's own header on Netlify. The location comes from the platform too, when it has one. Anywhere else, pass the IP from a source you trust, such as the socket address: `proxy(request, { clientIp })`. Without one, the handler logs an error and forwards requests without the IP.
- **Only the tracker's paths are forwarded:** `<prefix>/js/script.js`, `script.cookieless.js` and `stripe.js`, and `<prefix>/api/collect` and `/api/stripe/attribution`. Anything else under the prefix gets a 404. Cookies and authorization headers never leave your server.
- **Caching:** the scripts keep Graytower's caching headers, and the collector's answers are never cached.
- **It never throws:** without a secret it logs an error and still serves the scripts, and if Graytower can't be reached it answers 502. When Graytower doesn't accept the secret (revoked, or from another website), it logs a warning, and **Developer settings** shows one too.
- **Pick a neutral prefix.** Blockers look for paths like `analytics`, `stats`, `track`, and `graytower`. With a Next.js route handler, a folder whose name starts with `_` isn't a route, so use a name such as `e` there; `proxy.ts` runs before routing and has no such limit.
- Each tracker request runs your server or function once; check your platform's pricing. Cloudflare Workers' free plan includes 100,000 requests a day.
- A proxy narrows the gap with ad blockers; it doesn't close it.

## `track()` or `send()`

|                   | `track()`                                  | `send()`                                           |
| ----------------- | ------------------------------------------ | -------------------------------------------------- |
| Returns           | At once (`void`)                           | A promise with the API's answer                    |
| Delivery          | Queued, batched, retried in the background | Sent now, a few retries within about 5 seconds     |
| On failure        | Never throws; reports to `onError`         | Throws a `GraytowerError` subclass                 |
| Retries an outage | For up to 30 minutes                       | No: your job runner retries                        |
| Use it for        | Most events                                | Events you must confirm, inside a job that retries |

```ts
const result = await graytower.send("account_created", { anonymousId, eventId });
// { status: "accepted" | "duplicate", eventId, requestId }
// or, for an event with both anonymousId and userId: { status: "conflict", code, eventId, requestId }
```

Every event gets a UUIDv7 `eventId`, and every retry reuses it, so an event counts once even when a response is lost and the request is sent again. When your own job retries `send()`, create the ID once with `createEventId()`, store it with the job, and pass it on every attempt:

```ts
import { createEventId } from "@graytower/node";

const eventId = job.data.eventId ?? createEventId(); // saved with the job
await graytower.send("account_created", { anonymousId, eventId });
```

`duplicate` is a success: Graytower already had that event. Events are deduplicated per website for 24 hours, by `eventId`.

## Identify

`identify()` links the visitor to your own user after sign-in (after sign-up, use [`signup()`](#lifecycle-events)), so their journey, their events, and their Stripe payments come together as one person. It follows the same rules as identify in the browser, and uses the same Custom events key as `track()`.

```ts
graytower.identify({
  anonymousId: getVisitorId(request),
  userId: user.id, // your database ID: stable and opaque, never an email
  email: user.email, // optional, a second identity claim
});
graytower.track("account_created", { anonymousId: getVisitorId(request) });
```

Send `userId`, `email`, or both. `userId` is the same `graytower_user_id` that [`checkoutMetadata()`](#stripe-metadata) writes to Stripe, so identify and payments line up. A `userId` that looks like an email is rejected (`looks_like_email`). There are no traits in 1.0.

By default `identify()` is queued like `track()`: it returns at once, never throws, and goes in the same ordered batch, so it never arrives after the events queued behind it. To get the answer, send it now, for example in a sign-up handler that calls `send()` next:

```ts
const result = await graytower.identify({ anonymousId, userId: user.id }, { send: true });
if (result.status === "conflict") {
  // result.code: "crossed_identities" | "account_switch_requires_reset"
}
```

A `conflict` is the API refusing the link for good. It isn't an error, so it's never retried and never goes to `onError`:

- **`account_switch_requires_reset`:** this visitor is already linked to another user, for example on a shared computer. The first user keeps the visitor; the browser has to reset its visitor ID before the next user signs in.
- **`crossed_identities`:** the `userId` and the `email` already belong to two different people.

Queued conflicts (from identify, signups, and events with both IDs) are counted in `stats().identifyConflicts` and logged as a warning at most once every 5 minutes per code. Identify isn't available on websites with cookieless tracking: they have no visitor ID to link, and the API answers `identity_mode_limited`.

## Events by user ID

Send `userId` instead of `anonymousId` when the action happens with no browser request in hand: a cron job, a queue worker, a webhook from another service.

```ts
graytower.track("invoice_sent", { userId: user.id, params: { count: "3" } });
```

The event is stored for that user, and no visitor is created. Once `identify()` links the user to a visitor (in the browser or on the server, before or after the event), journeys, goals and funnels show it as that person's. Until then, the user is listed in Users and goal completions by their `userId`, labelled "Identified, no journey".

Send both when you have both: the event joins the visitor's journey, and the visitor is linked to the user exactly as `identify()` does. If that link conflicts, the answer is `conflict` with its [code](#identify): the event is still stored, only the link is refused.

## Lifecycle events

Three reserved names describe product actions your backend knows about first. Each has a fixed shape.

```ts
// A completed sign-up: identify, counted as the person's signup.
graytower.signup({ anonymousId: getVisitorId(request), userId: user.id, email: user.email });

// A trial that began without a card. free_trial is a synonym, reported as trial_started.
graytower.track("trial_started", { userId: user.id, params: { plan: "pro" } });
```

- **`signup()`** takes what `identify()` takes and answers the same way, including `conflict` and `{ send: true }`. **A person signs up once:** if you track signup in the browser too, the second one (in either order) still links the visitor but isn't counted again. It isn't available on websites with cookieless tracking.
- **`trial_started`** and **`free_trial`** accept only a `plan` param, and take `anonymousId`, `userId`, or both, like any event. Trials with a card come from Stripe.
- **Money and subscription names** (`payment`, `trial_converted`, `subscription_*`) come only from Stripe Connect, so Stripe stays the single source of truth for revenue. Sending one is rejected with `stripe_derived_name`: connect Stripe in **Website settings** instead.

## Payment attribution

`payments.attribute()` tells Graytower who made a Stripe payment, so its revenue is credited to the right source. Stripe stays the source of truth for amounts and refunds: this only records who paid. It needs a separate **Stripe attribution** key, set as `GRAYTOWER_STRIPE_ATTRIBUTION_KEY` (or passed as `paymentsApiKey`).

```ts
await graytower.payments.attribute({
  paymentIntentId: intent.id, // or checkoutSessionId: session.id, once it has completed
  visitorId: getVisitorId(request), // the _gt_id cookie
  userId: user.id, // optional: your own immutable user ID
});
```

It's always sent directly, never queued, and rejects when the attribution wasn't recorded. Without a Stripe attribution key it rejects with `AuthError`; events keep working.

### Stripe metadata

When your server creates the Stripe object, you can put the IDs on it instead, and Graytower reads them when the payment arrives through Stripe Connect. No API call and no key needed:

```ts
import { checkoutMetadata } from "@graytower/node/stripe";
import { getVisitorId } from "@graytower/node/visitor";

const metadata = checkoutMetadata({ visitorId: getVisitorId(request), userId: user.id });
// { graytower_visitor_id: "…", graytower_user_id: "…" }

const session = await stripe.checkout.sessions.create({
  // …your line items, mode, and URLs
  metadata,
  payment_intent_data: { metadata }, // one-time payments (mode: "payment")
});
```

Graytower reads these keys from the Checkout Session, the PaymentIntent, and the Customer. It doesn't read Subscription metadata, so for subscriptions set the user ID on the Customer too, and renewals are credited to the same person:

```ts
await stripe.customers.create({
  email: user.email,
  metadata: checkoutMetadata({ userId: user.id }),
});
```

`checkoutMetadata()` leaves out an ID that's missing or that Graytower would refuse (a visitor ID that isn't a `_gt_id` value; an empty user ID, or one over 256 characters), so a bad value never reaches Stripe. It never throws. Use an ID from your own database as `userId`, never an email.

## Test mode

When you create a server key in **Developer settings**, choose **Test** instead of **Live**. A test key starts with `gtt_` instead of `gts_`. Use it in development, staging, and CI. Nothing changes in your code:

```sh
GRAYTOWER_SERVER_EVENT_KEY=gtt_…
GRAYTOWER_STRIPE_ATTRIBUTION_KEY=gtt_…
```

A test key goes through the same validation, deduplication, and answers as a live key, so `accepted`, `duplicate`, and every error code mean the same thing. What it doesn't do:

- **Nothing reaches your reports**, visitor data, or event allowance. Instead, the website keeps its last 100 test requests, listed in **Developer settings**, so you can see what arrived.
- **Test and live `eventId`s are deduplicated separately**, and test deduplication covers only those 100 stored requests.
- **Test keys have a lower rate limit**, so don't load-test with them.
- **`payments.attribute()` validates and writes nothing** to Stripe or Graytower. It resolves with `test: true` and `updated: false`. Given a `checkoutSessionId`, it doesn't ask Stripe for the PaymentIntent either, so `paymentIntentId` is `null`.

```ts
const result = await graytower.payments.attribute({ checkoutSessionId: session.id, visitorId });
if (result.status === "attributed" && result.test) {
  // A test key: the request was valid, and nothing was recorded.
}
```

Switch to the `gts_` key in production. The SDK accepts either kind, and a key of the wrong purpose answers `forbidden` in both modes.

## Serverless and Edge

A serverless function is frozen as soon as it responds, so a background timer may never fire. On AWS Lambda, Vercel, Netlify, Google Cloud Functions and Cloud Run, Azure Functions, Deno Deploy, Vercel Edge, and Cloudflare Workers, the SDK sends events right away instead of waiting to batch them.

**Sending right away doesn't keep the function alive.** Wait for delivery before the function returns, or hand it to the platform's `waitUntil`:

```ts
// Next.js (App Router): after() runs once the response is sent.
import { after } from "next/server";

graytower.track("account_created", { anonymousId });
after(() => graytower.flush());
```

```ts
// Vercel Functions without Next.js
import { waitUntil } from "@vercel/functions";

graytower.track("account_created", { anonymousId });
waitUntil(graytower.flush());
```

```ts
// AWS Lambda, Netlify, Google Cloud: flush before returning.
graytower.track("account_created", { anonymousId });
await graytower.flush();
return { statusCode: 200 };
```

`flush()` waits until the queue is empty or `timeoutMs` (10 seconds by default) has passed, so an outage can't hold your function open. Events it couldn't send stay queued for the next invocation.

### Cloudflare Workers

Workers don't allow work started in one request to finish in another, so create a client **per request** (it's cheap: no timers start) and pass `ctx`. Every delivery is then registered with `ctx.waitUntil()`:

```ts
import { Graytower } from "@graytower/node";

export default {
  async fetch(request, env, ctx) {
    const graytower = new Graytower({ apiKey: env.GRAYTOWER_SERVER_EVENT_KEY, ctx });
    graytower.track("account_created", { anonymousId });
    return new Response("ok");
  },
};
```

### Choosing the mode yourself

`flushMode: "batched"` or `"immediate"` overrides the detection, for example on Cloud Run with always-allocated CPU, or a long-running container that happens to set `VERCEL` or `K_SERVICE`.

## Configuration

```ts
new Graytower({ apiKey, paymentsApiKey, flushAt: 50, debug: true });
```

| Option              | Default                                   | Notes                                                                              |
| ------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `apiKey`            | `GRAYTOWER_SERVER_EVENT_KEY`              | A Custom events key. Without one, the client does nothing and logs one warning.    |
| `paymentsApiKey`    | `GRAYTOWER_STRIPE_ATTRIBUTION_KEY`        | A Stripe attribution key, used only by `payments.attribute()`.                     |
| `baseUrl`           | `https://graytower.app`                   | For a proxy. Must be `https://`, except `localhost`, `127.0.0.1`, and `[::1]`.     |
| `allowInsecureHttp` | `false`                                   | Allow another plain-`http://` `baseUrl`. The key is then sent unencrypted.         |
| `disabled`          | `false`                                   | Do nothing, on purpose (tests, local development). `send()` resolves `disabled`.   |
| `flushAt`           | `20`                                      | Send once this many events are queued.                                             |
| `flushIntervalMs`   | `5000`                                    | Send queued events at most this long after the first one.                          |
| `flushMode`         | `"auto"`                                  | `"immediate"` or `"batched"` override the serverless detection.                    |
| `maxQueueSize`      | `1000`                                    | Beyond this, the oldest queued events are dropped and reported (`queue_overflow`). |
| `timeoutMs`         | `10000`                                   | Per request, and the default wait of `flush()`.                                    |
| `retry`             | 30 min queued; 3 attempts / 5 s direct    | `{ maxQueuedRetryMs, maxDirectAttempts, maxDirectMs }`                             |
| `onError`           | Logs each error code once every 5 minutes | Called with a `GraytowerError` for every dropped, rejected, or invalid event.      |
| `logger`            | `console`                                 | Anything with `debug`, `warn`, and `error`: pino, winston, …                       |
| `debug`             | `false`                                   | Logs event names, IDs, statuses, and `Request-Id`s. Never the key or params.       |
| `fetch`             | global `fetch`                            | For tests, corporate proxies, or a custom agent.                                   |
| `ctx`               |                                           | Cloudflare Workers: the request's `ctx`, for `waitUntil()`.                        |

The constructor never throws, even for a wrong key or invalid options: that would crash your server when the module loads. It logs one clear error instead (for example, "This is a read analytics key (gtr_)"), `track()` does nothing, and `send()` rejects with the reason.

## Errors

`send()`, `identify(input, { send: true })`, and `payments.attribute()` reject with one of these classes. `track()` and a queued `identify()` never throw; the same errors go to `onError`. Branch on `error.code` (stable), never on `error.message`.

| Class             | Codes                                                             | What to do                                                          |
| ----------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| `ValidationError` | `invalid_payload`, `payload_too_large`, `invalid_config`          | Fix the input. `details` names each field.                          |
| `AuthError`       | `unauthorized`, `forbidden`, `invalid_api_key`, `missing_api_key` | Check the key and its purpose.                                      |
| `RateLimitError`  | `rate_limited`                                                    | Retry after `retryAfter` seconds.                                   |
| `QuotaError`      | `quota_exceeded`                                                  | Events are refused until `retryAfter` seconds pass.                 |
| `StaleEventError` | `stale_event`                                                     | Don't retry: the event is over 24 hours old, or the clock is wrong. |
| `NetworkError`    | `network_error`, `timeout`, `invalid_response`                    | Retry with the same `eventId`: it may or may not be stored.         |
| `GraytowerError`  | every other code, such as `unavailable` or `metadata_conflict`    | Retry when `error.retryable` is `true`.                             |

Every error has `code`, `message`, `retryable`, `requestId` (quote it to support), `status`, `details`, and `eventIds`.

```ts
import { GraytowerError, RateLimitError } from "@graytower/node";

try {
  await graytower.send("account_created", { anonymousId, eventId });
} catch (error) {
  if (error instanceof RateLimitError) {
    await job.retryIn(error.retryAfter ?? 60);
  } else if (error instanceof GraytowerError && !error.retryable) {
    // Permanent: retrying can't help. Log it and move on.
    logger.error({ code: error.code, requestId: error.requestId }, "Graytower refused the event");
  } else {
    throw error; // temporary: let the job runner retry, with the same eventId
  }
}
```

## Typed events

Describe your events once to get autocomplete and type checks on `track()` and `send()`. Use `never` for events without params.

```ts
const graytower = new Graytower<{
  account_created: { plan: "free" | "pro" };
  invite_sent: { role?: string };
  logged_in: never;
}>();

graytower.track("account_created", { anonymousId, params: { plan: "pro" } }); // ok
graytower.track("account_created", { anonymousId }); // error: params are required
graytower.track("trial_started", { userId, params: { plan: "pro" } }); // lifecycle names are always typed
```

## Reliability

- **No double counting.** Every retry reuses the event's `eventId`, and Graytower counts each one once.
- **Retries that outlast an outage.** Queued events are retried with exponential backoff (0.5 s doubling, capped at 60 s, with jitter) for up to 30 minutes, honouring `Retry-After`. A 10-minute outage loses nothing.
- **What's never retried.** Events the API rejects as invalid, and requests refused for the key, are reported once through `onError` and dropped.
- **Usage limits.** On `quota_exceeded`, sending pauses until the limit resets. Events that can't wait that long are dropped and reported.
- **One request at a time,** in the order events were tracked. Batches respect the API's limits of 100 events and 256 KB.
- **The queue lives in memory.** A crash or a killed process loses what's queued. For events that must never be lost, call `send()` from a job queue that retries (Inngest, BullMQ, a database outbox), with an `eventId` stored with the job.
- **`stats()`** returns `queued`, `deliveredEvents`, `rejectedEvents`, `droppedEvents`, and `identifyConflicts` for your monitoring. Queued identify calls and signups count with the events. `identifyConflicts` counts identity link conflicts: queued `identify()` and `signup()` calls, and events with both `anonymousId` and `userId`, that the API answered with `conflict`.
- **`shutdown({ timeoutMs })`** (5 seconds by default) sends what's queued at once, cutting any backoff wait short, keeps retrying while a retry fits in `timeoutMs`, and reports what's left. Call it on `SIGTERM`: Node's `beforeExit` doesn't fire on signals or `process.exit()`.

## Troubleshooting

- Set `debug: true` to log every request with its `Request-Id`. Quote the `Request-Id` (also on `error.requestId`) when you contact support.
- `forbidden` means the key is real but has the other purpose: events need a Custom events key, payments a Stripe attribution key.
- `stale_event` with `issue: "in_future"` or `"too_old"` means the clock of the machine that created the `eventId` is off. Compare `details[0].serverTime` with `details[0].eventTime`, and turn on time sync.
- Events sent with a test key (`gtt_…`) never show up in reports. Look for them in the website's recent test requests in **Developer settings** (see [Test mode](#test-mode)).

## Compatibility

|                | Supported                                                                  |
| -------------- | -------------------------------------------------------------------------- |
| Node.js        | 20, 22, 24, and newer. Support for Node 20 ends in the next major version. |
| Other runtimes | Bun, Deno, Vercel Functions (Node and Edge), Cloudflare Workers            |
| TypeScript     | 5.0 and newer                                                              |
| Modules        | ESM and CommonJS                                                           |
| API            | Graytower API v1                                                           |

Every runtime above runs in CI on each change.

## Size and cold start

| Entry                                | Minified and gzipped |
| ------------------------------------ | -------------------- |
| `@graytower/node` (Node)             | 9.6 KB               |
| `@graytower/node` (Edge and Workers) | 9.4 KB               |
| `@graytower/node/visitor`            | 0.9 KB               |
| `@graytower/node/stripe`             | 0.6 KB               |
| `@graytower/node/express`            | 2.0 KB               |
| `@graytower/node/hono`               | 1.4 KB               |
| `@graytower/node/fastify`            | 1.9 KB               |
| `@graytower/node/next`               | 1.6 KB               |
| `@graytower/node/proxy`              | 2.3 KB               |

No runtime dependencies. Each entry has a size budget that CI enforces: 10 KB for the client, 1 KB for the visitor and Stripe helpers, 2 KB for the Next.js helpers, 2.5 KB for the Express, Hono, and Fastify entries and for the proxy. The framework entries share the proxy, which isn't counted twice.

Loading the package takes about 5 ms and `new Graytower()` about 1 ms (Node 24, median of 25 cold processes, ESM and CommonJS alike). The constructor sends nothing and opens no connection; the first request goes out with the first event. To measure it on your own machine, run `pnpm cold-start` in `packages/node` of the [repository](https://github.com/graytowerhq/graytower-js).

## Versioning

`@graytower/node` follows [semantic versioning](https://semver.org) from 1.0: a breaking change comes only in a new major version, with a migration guide. See the [changelog](./CHANGELOG.md).

## What the SDK sends

Only what you pass to it, to the Graytower API at `baseUrl`. Requests carry a `User-Agent` such as `graytower-node/1.0.0 (node/22.11.0; api/v1)`, so Graytower can see which SDK and API versions are in use and contact users of versions with known problems. The SDK collects no other usage data.

Don't put personal data such as email addresses in event params.

## Links

- [Node SDK docs](https://graytower.app/docs/developers/node-sdk)
- [Events API](https://graytower.app/docs/developers/events-api), [Errors and retries](https://graytower.app/docs/developers/errors-and-retries), [OpenAPI document](https://graytower.app/api/v1/openapi.json)
- [Security policy](https://github.com/graytowerhq/graytower-js/security/policy)

## License

[MIT](./LICENSE)
