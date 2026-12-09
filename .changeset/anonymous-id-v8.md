---
"@graytower/node": patch
---

A version-8 UUID is no longer accepted as an `anonymousId`, matching the API: it's reported as a `ValidationError` instead of being sent and rejected.
