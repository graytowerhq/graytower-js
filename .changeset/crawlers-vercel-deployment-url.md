---
"@graytower/crawlers": patch
---

On Vercel, requests to a production deployment's generated address (`VERCEL_URL`, such as `shop-abc123-team.vercel.app`) are no longer sent. It's never one of the website's domains, so Graytower refused them and **Settings → AI visibility** warned about an unknown domain after a deploy. Your own domains still count, a project's `vercel.app` one included.
