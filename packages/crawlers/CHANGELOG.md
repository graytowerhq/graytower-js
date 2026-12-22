# @graytower/crawlers

## 1.0.1

### Patch Changes

- d09b706: On Vercel, requests to a production deployment's generated address (`VERCEL_URL`, such as `shop-abc123-team.vercel.app`) are no longer sent. It's never one of the website's domains, so Graytower refused them and **Settings → AI visibility** warned about an unknown domain after a deploy. Your own domains still count, a project's `vercel.app` one included.

## 1.0.0

### Major Changes

- 24e4160: 1.0.0: the same code as 0.1.3, now stable. From here, `@graytower/crawlers` follows semantic versioning: a breaking change comes only in a new major version, with a migration guide.

  The README has a new "Versioning" section, and now says that most crawlers, not all of them, don't run JavaScript.

## 0.1.3

### Patch Changes

- 4ab696e: README: every setup snippet is now a complete file (Next.js, with `createNextProxy()` and the `matcher` it needs; Cloudflare Workers and Pages Functions; Express; Fastify; `node:http`; Hono on Node.js and on Workers; Bun; Deno), with a section on passing the client IP behind a load balancer. "What's sent" now lists empty user agents and the full URL sent with signed requests, the pause list covers every refusal and a 429 without a retry time, `environments` is documented as Vercel-only, `baseUrl` is documented, and the example links work on npm.

## 0.1.2

### Patch Changes

- f735350: README: when the allowance is used up, the package pauses for as long as Graytower says (at most 15 minutes) and resumes on its own once the allowance resets or more is added. No code change.

## 0.1.1

### Patch Changes

- 087559c: Each hit now waits up to 5 seconds for Graytower's answer, not 1. Hits are sent after your response, so visitors never wait for this. A 1-second timeout lost hits whenever the API was starting up or waking its database.

## 0.1.0

### Minor Changes

- c5c94dd: First release. `trackCrawler()` sends the requests of AI crawlers, AI answer engines, search bots and AI agents to Graytower's AI visibility view, from Next.js `proxy.ts`, Vercel, Netlify, Cloudflare Workers (`withCrawlerTracking()`), Hono, Bun and Deno; `@graytower/crawlers/node` adds `crawlerMiddleware()` for Express and `trackNodeCrawler()` for Fastify and `node:http`. People's requests are never sent, it never throws or slows a response, and it pauses itself when Graytower refuses hits.
