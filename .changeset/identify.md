---
"@graytower/node": minor
---

Add `identify()`, which links a visitor to your own user after sign-up or sign-in. By default it's queued with `track()` events and sent in the same ordered batch. `identify(input, { send: true })` sends it now and resolves with `accepted`, `duplicate`, or a `conflict` with its code (`crossed_identities` or `account_switch_requires_reset`). A conflict isn't an error and is never retried. `stats()` gains `identifyConflicts`.
