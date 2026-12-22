# @graytower/crawlers

See which AI crawlers, AI answer engines, search bots and AI agents read your site, and which pages they read, in [Graytower](https://graytower.app)'s **AI visibility** view.

Most crawlers don't run JavaScript, so the tracking script never sees them. This package sees them on your server: one call in your middleware, no secret key, no runtime dependencies. Runs on Node.js 20+, Bun, Deno, Vercel (Node and Edge), Netlify and Cloudflare Workers.

## Quick start

```sh
npm install @graytower/crawlers
```

You need your website's **write key**: the `data-write-key` attribute of your Graytower tracking script. It's public (it's already in your pages), so it's fine in your code. The snippets read it from an environment variable, `GRAYTOWER_WRITE_KEY`, so each deployment can use its own.

Each snippet below is a complete file. If you already have that file, add only the lines that mention Graytower.

### Next.js

```ts
// proxy.ts, next to your app/ folder (middleware.ts with `export function middleware` before Next.js 16)
import { trackCrawler } from "@graytower/crawlers";
import { type NextFetchEvent, type NextRequest, NextResponse } from "next/server";

export function proxy(request: NextRequest, event: NextFetchEvent) {
  trackCrawler(request, { key: process.env.GRAYTOWER_WRITE_KEY ?? "", ctx: event });
  return NextResponse.next();
}
```

Pass `ctx: event`: it keeps the function alive until the hit is sent. With no `config.matcher` the proxy runs on every request, and the package skips the ones that aren't pages. If your proxy has a `matcher`, it has to include your pages, or crawlers' requests never reach it.

On Vercel and Netlify the crawler's IP is read from the platform. Self-hosted (`next start`), pass it as `clientIp`: see [Behind a proxy](#behind-a-proxy-or-load-balancer).

If you also serve the tracker from your own domain with `createNextProxy()` from [`@graytower/node`](https://www.npmjs.com/package/@graytower/node), use one proxy for both, with a matcher that covers your pages as well as the tracker's prefix:

```ts
// proxy.ts
import { trackCrawler } from "@graytower/crawlers";
import { createNextProxy } from "@graytower/node/next";
import { type NextFetchEvent, type NextRequest, NextResponse } from "next/server";

const graytower = createNextProxy({ prefix: "/_e" }); // reads GRAYTOWER_PROXY_SECRET

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  trackCrawler(request, { key: process.env.GRAYTOWER_WRITE_KEY ?? "", ctx: event });
  return (await graytower(request)) ?? NextResponse.next();
}

// Every page and /_e. A matcher of only "/_e/:path*" would hide your pages from crawler tracking.
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
```

### Cloudflare Workers

```ts
// src/index.ts
import { withCrawlerTracking } from "@graytower/crawlers";

interface Env {
  GRAYTOWER_WRITE_KEY: string;
}

// Your Worker's own code.
async function handler(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  return new Response("Hello");
}

export default {
  fetch: withCrawlerTracking(handler, (env) => ({ key: env.GRAYTOWER_WRITE_KEY })),
};
```

Set the key under `vars` in your Wrangler config, or with `wrangler secret put GRAYTOWER_WRITE_KEY`. The wrapper sends the hit after your response through `ctx.waitUntil()`, with the response's status, so **Missing pages** shows the 404s crawlers hit.

### Cloudflare Pages Functions

```ts
// functions/_middleware.ts
import { trackCrawler } from "@graytower/crawlers";

export const onRequest: PagesFunction<{ GRAYTOWER_WRITE_KEY: string }> = async (context) => {
  const response = await context.next();
  trackCrawler(context.request, {
    key: context.env.GRAYTOWER_WRITE_KEY,
    ctx: context,
    response,
  });
  return response;
};
```

### Express

```ts
// server.ts
import { crawlerMiddleware } from "@graytower/crawlers/node";
import express from "express";

const app = express();
app.set("trust proxy", 1); // only behind one load balancer: see "Behind a proxy" below
app.use(crawlerMiddleware({ key: process.env.GRAYTOWER_WRITE_KEY ?? "" })); // before your routes

app.get("/", (req, res) => {
  res.send("Hello");
});

app.listen(3000);
```

The middleware sends the hit once the response is finished, with its status. The crawler's IP is Express's `req.ip`.

### Fastify

```ts
// server.ts
import { trackNodeCrawler } from "@graytower/crawlers/node";
import Fastify from "fastify";

const app = Fastify(); // behind one load balancer: Fastify({ trustProxy: 1 })

app.addHook("onResponse", async (request, reply) => {
  trackNodeCrawler(request.raw, reply.raw, {
    key: process.env.GRAYTOWER_WRITE_KEY ?? "",
    clientIp: request.ip,
  });
});

app.get("/", async () => "Hello");

await app.listen({ port: 3000 });
```

### Node.js (`node:http`)

```ts
// server.ts
import { createServer } from "node:http";
import { trackNodeCrawler } from "@graytower/crawlers/node";

createServer((req, res) => {
  trackNodeCrawler(req, res, { key: process.env.GRAYTOWER_WRITE_KEY ?? "" });
  res.end("Hello"); // your own handler
}).listen(3000);
```

The crawler's IP is the socket's address. Behind a proxy, pass `clientIp`.

### Hono

On Node.js:

```ts
// server.ts
import { trackCrawler } from "@graytower/crawlers";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono } from "hono";

const app = new Hono();

app.use(async (c, next) => {
  await next();
  trackCrawler(c.req.raw, {
    key: process.env.GRAYTOWER_WRITE_KEY ?? "",
    response: c.res,
    clientIp: getConnInfo(c).remote.address,
  });
});

app.get("/", (c) => c.text("Hello"));

serve(app);
```

On Bun and Deno, import `getConnInfo` from `hono/bun` or `hono/deno` instead, and serve with `export default app` or `Deno.serve(app.fetch)`. On Cloudflare Workers the IP is read from the platform, so leave out `clientIp` and pass the execution context:

```ts
// src/index.ts
import { trackCrawler } from "@graytower/crawlers";
import { Hono } from "hono";

const app = new Hono<{ Bindings: { GRAYTOWER_WRITE_KEY: string } }>();

app.use(async (c, next) => {
  await next();
  trackCrawler(c.req.raw, {
    key: c.env.GRAYTOWER_WRITE_KEY,
    response: c.res,
    ctx: c.executionCtx, // Workers only: on Node.js, Bun and Deno it throws
  });
});

app.get("/", (c) => c.text("Hello"));

export default app;
```

### Bun, Deno and other `Request` handlers

```ts
// server.ts (Bun)
import { trackCrawler } from "@graytower/crawlers";

Bun.serve({
  fetch(request, server) {
    const response = new Response("Hello"); // your own handler
    trackCrawler(request, {
      key: process.env.GRAYTOWER_WRITE_KEY ?? "",
      response,
      clientIp: server.requestIP(request)?.address,
    });
    return response;
  },
});
```

```ts
// main.ts (Deno)
import { trackCrawler } from "npm:@graytower/crawlers";

Deno.serve((request, info) => {
  const response = new Response("Hello"); // your own handler
  trackCrawler(request, {
    key: Deno.env.get("GRAYTOWER_WRITE_KEY") ?? "",
    response,
    clientIp: info.remoteAddr.hostname,
  });
  return response;
});
```

Anywhere else that hands you a `Request`, call `trackCrawler(request, { key, response, clientIp })` once you have the response, and pass `ctx` wherever the platform has a `waitUntil`.

### Behind a proxy or load balancer

Graytower verifies a crawler by its IP against its operator's published ranges, so it needs the client's address, not your load balancer's. On Vercel, Netlify and Cloudflare it's read from the platform's own header. Elsewhere the package trusts no header: pass `clientIp` yourself, from the header your load balancer sets (such as the first address in `X-Forwarded-For`), and only if clients can't set it themselves. Express and Fastify do this for you with `trust proxy` and `trustProxy`. Without an IP the hit is still sent, but the crawler can't be verified.

If your server sees a different host from your public one, pass `publicOrigin`, such as `"https://example.com"`.

Complete apps: [Next.js](https://github.com/graytowerhq/graytower-js/blob/main/examples/next/proxy.ts) and [Cloudflare Workers](https://github.com/graytowerhq/graytower-js/blob/main/examples/worker/src/index.js) in this package's repository, which CI runs on every change.

## What's sent

Only requests that could be from a crawler, AI fetcher or agent, decided on your server with no network call:

- `GET` and `HEAD` requests to pages, `robots.txt`, `llms.txt`, `llms-full.txt`, sitemaps, Markdown and other content. Never scripts, styles, images, fonts or framework files.
- whose user agent names a crawler, an AI agent, a monitor or an HTTP tool, or is empty, or that carry a [Web Bot Auth](https://datatracker.ietf.org/wg/webbotauth/about/) signature, or that ask for Markdown.

People's requests are never sent. For each hit, Graytower receives:

- the page's origin and path, never the query string;
- the method and your response's status;
- the user agent, cut at 1,024 characters;
- the IP address, used to verify the crawler against its operator's published ranges, then reduced to its network; never stored in full;
- whether Markdown was asked for;
- for a signed request, its `Signature-Agent`, `Signature-Input` and `Signature` headers, and the full URL with its query, because the signature can cover the query and can't be checked without it.

Never cookies, other headers or bodies.

The call returns at once and never throws. Each hit is one request, sent after your response, with a 5-second timeout and no retries: a lost crawler hit isn't worth slowing your site for.

## Options

| Option         |                                                                                                                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`          | Required. The website's write key.                                                                                                                                                                                                                                     |
| `ctx`          | Anything with `waitUntil` (Next.js `event`, Workers `ctx`, Pages Functions `context`, Hono `c.executionCtx`). Keeps serverless functions alive until the hit is sent.                                                                                                  |
| `response`     | Your response, for its status. `withCrawlerTracking`, `crawlerMiddleware` and `trackNodeCrawler` read it themselves.                                                                                                                                                   |
| `token`        | The website's crawler token (`gtc_…`), needed once the website rejects unauthenticated crawler hits. Keep it in an environment variable.                                                                                                                               |
| `clientIp`     | The crawler's IP, where the platform isn't detected. Vercel, Netlify and Cloudflare are.                                                                                                                                                                               |
| `publicOrigin` | Your site's public origin, such as `"https://example.com"`, when your server sees another host (behind a reverse proxy).                                                                                                                                               |
| `environments` | The `VERCEL_ENV` values to track on Vercel. Default `["production"]`: preview deployments are skipped, and so is each production deployment's generated `*.vercel.app` address. Elsewhere every deployment is tracked: to leave one out, don't call the package there. |
| `baseUrl`      | Graytower's address. Default `https://graytower.app`. Only for tests, to send hits to a mock server.                                                                                                                                                                   |

`ctx`, `response` and `clientIp` are for `trackCrawler`, and `trackNodeCrawler` takes `clientIp` too. `withCrawlerTracking` and `crawlerMiddleware` take the rest.

## When nothing arrives

The package logs each problem once per process, prefixed `[graytower]`, and pauses instead of sending requests Graytower will refuse. A pause ends when its time runs out or the process or isolate restarts.

- **Not a write key:** nothing is sent. Copy the key again.
- **The plan doesn't include AI visibility:** paused for 24 hours.
- **A domain that isn't the website's:** that hostname is paused for an hour. Add the domain in the website's settings.
- **The allowance is used up:** paused for as long as Graytower says, at most 15 minutes, then it tries again (for an hour if the answer doesn't say). Hits resume on their own once the allowance resets or more is added.
- **Any other refusal** (a key no website has, a wrong or missing token, crawler tracking off, a hit too large): paused for an hour.
- **Graytower is down or slow** (a 5xx answer, or no answer in 5 seconds): that hit is lost, and the next one is sent as usual.

## What it can't see

AI agents that drive a real browser (such as ChatGPT agent) send a browser's user agent and run your pages' JavaScript. This package sends their page loads only when they sign their requests with Web Bot Auth. Either way, the tracking script counts those page loads as visits: Graytower doesn't yet take them out of your visitor numbers, signed or not.

## Versioning

`@graytower/crawlers` follows [semantic versioning](https://semver.org) from 1.0: a breaking change comes only in a new major version, with a migration guide. Two things can change in a minor version: which requests count as a possible crawler, because new crawlers appear all the time, and support for a Node.js version that has reached its end of life. See the [changelog](https://github.com/graytowerhq/graytower-js/blob/main/packages/crawlers/CHANGELOG.md).

## License

[MIT](LICENSE)
