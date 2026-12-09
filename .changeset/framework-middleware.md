---
"@graytower/node": minor
---

Express, Hono, and Fastify middleware.

- New `@graytower/node/express`, `@graytower/node/hono`, and `@graytower/node/fastify` (about 1.3 KB each). The middleware gives each request a helper (`req.graytower`, `c.get("graytower")`, `request.graytower`) with the visitor ID already read from the `_gt_id` cookie: `track()`, `send()`, `identify()`, `signup()`, and `crossDomainUrl()`, with `anonymousId` filled in.
- Pass your `Graytower` client, or a function that creates one for a request (Cloudflare Workers). The function runs only for requests that track something.
- The Fastify plugin isn't encapsulated, as with `fastify-plugin`: registered at the root, every route has `request.graytower`. In Hono, `Graytower<Events>` types `c.get("graytower")`.
- Nothing is imported from the frameworks at runtime. `hono` and `fastify` are optional peer dependencies, for the typings.
