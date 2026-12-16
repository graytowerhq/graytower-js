# @graytower/crawlers

## 0.1.2

### Patch Changes

- f735350: README: when the allowance is used up, the package pauses for as long as Graytower says (at most 15 minutes) and resumes on its own once the allowance resets or more is added. No code change.

## 0.1.1

### Patch Changes

- 087559c: Each hit now waits up to 5 seconds for Graytower's answer, not 1. Hits are sent after your response, so visitors never wait for this. A 1-second timeout lost hits whenever the API was starting up or waking its database.

## 0.1.0

### Minor Changes

- c5c94dd: First release. `trackCrawler()` sends the requests of AI crawlers, AI answer engines, search bots and AI agents to Graytower's AI visibility view, from Next.js `proxy.ts`, Vercel, Netlify, Cloudflare Workers (`withCrawlerTracking()`), Hono, Bun and Deno; `@graytower/crawlers/node` adds `crawlerMiddleware()` for Express and `trackNodeCrawler()` for Fastify and `node:http`. People's requests are never sent, it never throws or slows a response, and it pauses itself when Graytower refuses hits.
