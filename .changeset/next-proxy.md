---
"@graytower/node": minor
---

First-party proxy for Next.js `proxy.ts`.

- New `createNextProxy({ prefix })` in `@graytower/node/next`: serves the tracker from your own domain in `proxy.ts` (`middleware.ts` before Next.js 16). It answers the tracker's paths under the prefix and resolves to `undefined` for everything else, so your own proxy logic carries on: `return (await graytower(request)) ?? NextResponse.next()`.
- Built on `@graytower/node/proxy`, which it imports from the package, so the app shares one copy. On Vercel, the visitor's IP and location come from the platform; elsewhere, pass `clientIp`.
- Without a prefix it serves nothing and logs an error once, instead of taking over other paths.
