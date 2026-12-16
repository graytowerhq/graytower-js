---
"@graytower/crawlers": patch
---

README: every setup snippet is now a complete file (Next.js, with `createNextProxy()` and the `matcher` it needs; Cloudflare Workers and Pages Functions; Express; Fastify; `node:http`; Hono on Node.js and on Workers; Bun; Deno), with a section on passing the client IP behind a load balancer. "What's sent" now lists empty user agents and the full URL sent with signed requests, the pause list covers every refusal and a 429 without a retry time, `environments` is documented as Vercel-only, `baseUrl` is documented, and the example links work on npm.
