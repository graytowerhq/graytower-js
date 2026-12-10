# Examples

Small apps that use `@graytower/node`, one per framework. Copy what you need: each is a complete
app with nothing Graytower-specific beyond the SDK.

| Example                | What it shows                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| [`next`](./next)       | Next.js 16: `track()` and `send()` in a route handler, and the first-party proxy in `proxy.ts` |
| [`express`](./express) | Express 5: `graytowerMiddleware()` and `req.graytower`, and the first-party proxy              |
| [`hono`](./hono)       | Hono on Node.js: `graytowerMiddleware()` and `c.get("graytower")`, and the first-party proxy   |
| [`worker`](./worker)   | Cloudflare Worker: a client per request with `ctx`, and the first-party proxy                  |

Each has `POST /api/upgrade`, which queues one event and sends another for the API's answer, for
the visitor in the `_gt_id` cookie. All four also serve the tracker from their own domain at
`/_e` (see [First-party proxy](../packages/node/README.md#first-party-proxy)).

## Environment

| Variable                     | What                                                                      |
| ---------------------------- | ------------------------------------------------------------------------- |
| `GRAYTOWER_SERVER_EVENT_KEY` | A **Custom events** key (`gts_…`, or `gtt_…` for test mode)               |
| `GRAYTOWER_PROXY_SECRET`     | The website's proxy secret (`gtp_…`), for the proxy                       |
| `GRAYTOWER_BASE_URL`         | Only for this repository's CI, which points the examples at a test server |

In the Worker, set them with `wrangler secret put`.

## How CI runs them

The examples install `@graytower/node` from a tarball of this repository's build
(`file:../.pack/graytower-node.tgz`), exactly as a user installs it from npm, so CI tests the
published file list and exports map, not the source. Their other dependencies are pinned by each
`package-lock.json`.

```sh
pnpm --filter @graytower/node build
node examples/pack.mjs                   # packs the SDK into examples/.pack
(cd examples/next && npm ci)             # and the same for express, hono, worker
node examples/run.mjs next express hono worker
```

`run.mjs` builds and starts each example (`next build` and `next start`; the Express and Hono
servers; the Worker bundled by `wrangler deploy --dry-run` and run in workerd through Miniflare),
then checks it against a local mock of the Graytower API: the events arrive for the cookie's
visitor, and the proxy serves the tracker, forwards the collector request without cookies, and
forwards a visitor IP only from a trusted source (the socket, or Cloudflare), never the
browser's. With `--live`, it runs against a real Graytower deployment instead (`GRAYTOWER_CI_BASE_URL`, and a `gtt_` key in
`GRAYTOWER_SERVER_EVENT_KEY`), as the integration job does.

`pack.mjs` leaves the tarball's integrity hash out of the lockfiles, because it changes with every
build. Run it again after `npm install` in an example, before committing its lockfile.
