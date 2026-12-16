# @graytower/crawlers

See which AI crawlers, AI answer engines, search bots and AI agents read your site, and which pages they read, in [Graytower](https://graytower.app)'s **AI visibility** view.

Crawlers don't run JavaScript, so the tracking script never sees them. This package sees them on your server: one call in your middleware, no secret key, no runtime dependencies. Runs on Node.js 20+, Bun, Deno, Vercel (Node and Edge), Netlify and Cloudflare Workers.

## Quick start

```sh
npm install @graytower/crawlers
```

You need your website's **write key**: the `data-write-key` attribute of your Graytower tracking script. It's public; it's already in your pages.

### Next.js

```ts
// proxy.ts (middleware.ts before Next.js 16)
import { type NextFetchEvent, type NextRequest, NextResponse } from "next/server";
import { trackCrawler } from "@graytower/crawlers";

export function proxy(request: NextRequest, event: NextFetchEvent) {
  trackCrawler(request, { key: "your-write-key", ctx: event });
  return NextResponse.next();
}
```

If your `proxy.ts` already exists, add the `trackCrawler` line to it. Pass `ctx: event`: it keeps the function alive until the hit is sent.

### Cloudflare Workers

```ts
import { withCrawlerTracking } from "@graytower/crawlers";

export default {
  fetch: withCrawlerTracking(handler, (env) => ({ key: env.GRAYTOWER_WRITE_KEY })),
};
```

The wrapper sends your response's status too, so **Missing pages** shows the 404s crawlers hit. In Pages Functions or anywhere you have the response, pass it yourself: `trackCrawler(request, { key, ctx, response })`.

### Express

```ts
import { crawlerMiddleware } from "@graytower/crawlers/node";

app.set("trust proxy", 1); // behind a load balancer: crawlers are verified by their IP
app.use(crawlerMiddleware({ key: "your-write-key" }));
```

### Fastify

```ts
import { trackNodeCrawler } from "@graytower/crawlers/node";

app.addHook("onResponse", async (request, reply) => {
  trackNodeCrawler(request.raw, reply.raw, { key: "your-write-key", clientIp: request.ip });
});
```

### Hono, Bun, Deno and other `Request` handlers

```ts
import { trackCrawler } from "@graytower/crawlers";

app.use(async (c, next) => {
  await next();
  trackCrawler(c.req.raw, { key: "your-write-key", response: c.res });
});
```

On Workers add `ctx: c.executionCtx`. On Node.js, Bun and Deno pass `clientIp` with the connection's address, so crawlers can be verified.

Complete apps: [Next.js](../../examples/next/proxy.ts) and [Cloudflare Workers](../../examples/worker/src/index.js) in this repository's examples, which CI runs on every change.

## What's sent

Only requests that could be from a crawler, AI fetcher or agent, decided on your server with no network call:

- `GET` and `HEAD` requests to pages, `robots.txt`, `llms.txt`, `llms-full.txt`, sitemaps, Markdown and other content. Never scripts, styles, images, fonts or framework files.
- whose user agent names a crawler, an AI agent, a monitor or an HTTP tool, or that carry a [Web Bot Auth](https://datatracker.ietf.org/wg/webbotauth/about/) signature, or that ask for Markdown.

People's requests are never sent. For each hit, Graytower receives the page's origin and path (never the query string), the method, your response's status, the user agent, the IP address (used to verify the crawler against its operator's published ranges, then reduced to its network; never stored in full), whether Markdown was asked for, and the Web Bot Auth headers. Never cookies, other headers or bodies.

The call returns at once and never throws. Each hit is one request, sent after your response, with a 5-second timeout and no retries: a lost crawler hit isn't worth slowing your site for.

## Options

| Option         |                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `key`          | Required. The website's write key.                                                                                                         |
| `ctx`          | Anything with `waitUntil` (Next.js `event`, Workers `ctx`, Hono `c.executionCtx`). Keeps serverless functions alive until the hit is sent. |
| `response`     | Your response, for its status.                                                                                                             |
| `token`        | The website's crawler token (`gtc_…`), needed once the website rejects unauthenticated crawler hits. Keep it in an environment variable.   |
| `clientIp`     | The crawler's IP, where the platform isn't detected. Vercel, Netlify and Cloudflare are.                                                   |
| `publicOrigin` | Your site's public origin, such as `"https://example.com"`, when your server sees another host (behind a reverse proxy).                   |
| `environments` | The `VERCEL_ENV` values to track. Default `["production"]`: preview deployments are skipped.                                               |

## When nothing arrives

The package logs each problem once, prefixed `[graytower]`, and pauses instead of sending requests Graytower will refuse:

- **Not a write key:** nothing is sent. Copy the key again.
- **The plan doesn't include AI visibility:** paused for 24 hours.
- **A domain that isn't the website's:** that hostname is paused for an hour. Add the domain in the website's settings.
- **The allowance is used up:** paused for as long as Graytower says, at most 15 minutes, then it tries again. Hits resume on their own once the allowance resets or more is added.
- **Any other refusal** (wrong token, crawler tracking off): paused for an hour.

## What it can't see

AI agents that drive a real browser (such as ChatGPT agent) run your pages' JavaScript, so the tracking script counts them as visits. This package sees their page loads; Graytower can only separate them from people when they sign their requests with Web Bot Auth.

## License

[MIT](LICENSE)
