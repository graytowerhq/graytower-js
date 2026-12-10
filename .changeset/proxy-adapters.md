---
"@graytower/node": minor
---

First-party proxy adapters for Express, Hono, and Fastify.

- `graytowerProxy()` in `@graytower/node/express` and `@graytower/node/hono`, and `graytowerProxyPlugin()` in `@graytower/node/fastify`: serve the Graytower tracker from your own domain, and pass everything else on to your app.
- The visitor's IP: `req.ip` in Express and `request.ip` in Fastify (the socket address, or what `trust proxy` / `trustProxy` allows), and the connection's address in Hono on Node.js, Bun, and Deno, with the platform's own header on Workers, Vercel, and Netlify. Each takes a `clientIp` option.
- Express forwards the body even when `express.text()` or `express.raw()` ran first, and warns once when `express.json()` did; mount it before your body parsers. The Fastify plugin is encapsulated, with its own raw-body parser, so the app's parsers are untouched.
- The adapters import the proxy from `@graytower/node/proxy`, so an app shares one copy. Size budgets for `/express`, `/hono`, and `/fastify` are now 2.5 KB.
