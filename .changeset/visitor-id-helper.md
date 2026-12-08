---
"@graytower/node": minor
---

Add `getVisitorId()` in `@graytower/node/visitor`. It reads the visitor's `_gt_id` cookie from a Web `Request`, the Next.js `cookies()` store, an Express `req`, a Hono context, a Fastify `request`, a `Headers` object, or a raw `Cookie` header. It returns `undefined` when the cookie is missing or invalid, and never throws. It's a separate import path, so the main entry doesn't grow.
