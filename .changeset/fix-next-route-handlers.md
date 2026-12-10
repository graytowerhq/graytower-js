---
"@graytower/node": patch
---

Fix `next build` failing for apps that import `@graytower/node/next` in a route handler ("Could not parse module … app-router-context.js"). The helpers no longer import `next/navigation`; they still let Next's own errors (dynamic rendering, prerender bailouts) through, and still don't throw outside a request.
