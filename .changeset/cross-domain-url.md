---
"@graytower/node": minor
---

Cross-domain links built on the server.

- New `crossDomainUrl(url, { visitorId })` in `@graytower/node/visitor`: adds `_gt_vid` to a link or redirect to another root domain of the same website, as the browser script does for clicked links, so the visitor stays the same person there. The visit there starts a new session.
- It keeps the other query parameters, their encoding, and the fragment, replaces Graytower parameters already in the URL, and returns the URL unchanged when the visitor ID is missing or invalid (as on cookieless websites) or the URL isn't an absolute `http(s)` URL. It never throws.
- New `VISITOR_PARAM` constant (`"_gt_vid"`).
