---
"@graytower/node": minor
---

Next.js helpers.

- New `@graytower/node/next` (about 1.6 KB): `track()`, `send()`, `identify()`, `signup()`, `visitorId()`, and `crossDomainUrl()` for route handlers, server actions, and server components. They read the visitor from `cookies()` and send what they queue through `after()`, so it's delivered before the function stops. Next.js 15.1 or newer.
- One shared client per process, created on first use from `GRAYTOWER_SERVER_EVENT_KEY` (`getGraytower()`). `createGraytowerNext(client)` binds the helpers to your own client, for other options or typed events.
- Next's own control flow (dynamic rendering, `redirect()`) passes through; outside a request the helpers don't throw, and the event goes out without a visitor ID.
- `next` is an optional peer dependency. The helpers import the client from `@graytower/node`, so the app and the helpers share one copy.
