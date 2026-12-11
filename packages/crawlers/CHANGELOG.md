# @graytower/crawlers

## 0.1.0

### Minor Changes

- c5c94dd: First release. `trackCrawler()` sends the requests of AI crawlers, AI answer engines, search bots and AI agents to Graytower's AI visibility view, from Next.js `proxy.ts`, Vercel, Netlify, Cloudflare Workers (`withCrawlerTracking()`), Hono, Bun and Deno; `@graytower/crawlers/node` adds `crawlerMiddleware()` for Express and `trackNodeCrawler()` for Fastify and `node:http`. People's requests are never sent, it never throws or slows a response, and it pauses itself when Graytower refuses hits.
