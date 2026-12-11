# Examples

Small apps that use `@graytower/node` and `@graytower/crawlers`, one per framework. Copy what you need: each is a complete
app with nothing Graytower-specific beyond the SDK.

| Example                | What it shows                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| [`next`](./next)       | Next.js 16: `track()` and `send()` in a route handler; the first-party proxy and `trackCrawler()` in `proxy.ts` |
| [`express`](./express) | Express 5: `graytowerMiddleware()` and `req.graytower`, and the first-party proxy                               |
| [`hono`](./hono)       | Hono on Node.js: `graytowerMiddleware()` and `c.get("graytower")`, and the first-party proxy                    |
| [`worker`](./worker)   | Cloudflare Worker: a client per request with `ctx`, the first-party proxy, and `withCrawlerTracking()`          |

Each has `POST /api/upgrade`, which queues one event and sends another for the API's answer, for
the visitor in the `_gt_id` cookie. All four also serve the tracker from their own domain at
`/_e` (see [First-party proxy](../packages/node/README.md#first-party-proxy)). The Next.js and Worker
examples also send requests from AI crawlers, search bots and AI agents to AI visibility (see
[`@graytower/crawlers`](../packages/crawlers/README.md)).

## Environment

| Variable                     | What                                                                      |
| ---------------------------- | ------------------------------------------------------------------------- |
| `GRAYTOWER_SERVER_EVENT_KEY` | A **Custom events** key (`gts_…`, or `gtt_…` for test mode)               |
| `GRAYTOWER_PROXY_SECRET`     | The website's proxy secret (`gtp_…`), for the proxy                       |
| `GRAYTOWER_WRITE_KEY`        | The website's public write key, for crawler tracking (`next`, `worker`)   |
| `GRAYTOWER_BASE_URL`         | Only for this repository's CI, which points the examples at a test server |

In the Worker, set the secrets with `wrangler secret put`, and the write key in `[vars]`: it's public.

## How CI runs them

The examples install `@graytower/node` and `@graytower/crawlers` from tarballs of this repository's
build (`file:../.pack/graytower-node.tgz` and `graytower-crawlers.tgz`), exactly as a user installs it from npm, so CI tests the
published file list and exports map, not the source. Their other dependencies are pinned by each
`package-lock.json`.

```sh
pnpm --filter @graytower/node --filter @graytower/crawlers build
node examples/pack.mjs                   # packs both packages into examples/.pack
(cd examples/next && npm ci)             # and the same for express, hono, worker
node examples/run.mjs next express hono worker
```

`run.mjs` builds and starts each example (`next build` and `next start`; the Express and Hono
servers; the Worker bundled by `wrangler deploy --dry-run` and run in workerd through Miniflare),
then checks it against a local mock of the Graytower API: the events arrive for the cookie's
visitor, and the proxy serves the tracker, forwards the collector request without cookies, and
forwards a visitor IP only from a trusted source (the socket, or Cloudflare), never the
browser's; and in `next` and `worker`, a crawler's request sends one hit (without its query
string) and a person's sends none. The crawler checks run only against the mock: the live API
refuses `localhost`, and the integration job sends a live hit from `packages/crawlers` instead. With `--live`, it runs against a real Graytower deployment instead (`GRAYTOWER_CI_BASE_URL`, and a `gtt_` key in
`GRAYTOWER_SERVER_EVENT_KEY`), as the integration job does.

`pack.mjs` leaves the tarballs' integrity hashes out of the lockfiles, because it changes with every
build. Run it again after `npm install` in an example, before committing its lockfile.
