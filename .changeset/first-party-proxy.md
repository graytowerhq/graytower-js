---
"@graytower/node": minor
---

First-party proxy.

- New `@graytower/node/proxy` (about 2.3 KB): `createProxy()` returns one Web-standard handler that serves the Graytower tracker from your own domain, for Cloudflare Workers, Vercel, Netlify, Next.js route handlers, and any runtime with `fetch`.
- It forwards only the tracker's paths (`<prefix>/js/*.js`, `<prefix>/api/collect`, `<prefix>/api/stripe/attribution`), with the website's proxy secret (`GRAYTOWER_PROXY_SECRET`, `gtp_…`) and the visitor's IP and location from the platform: `CF-Connecting-IP` and `request.cf` on Workers, `x-real-ip` and the `x-vercel-ip-*` headers on Vercel, Netlify's header on Netlify. Elsewhere, pass `{ clientIp }`. Headers the browser sends are never trusted.
- Cookies and authorization headers are never forwarded; scripts keep Graytower's caching, and the collector's answers are never cached.
- It never throws: a missing or refused secret is logged, the scripts are still served, and an unreachable Graytower answers 502.
