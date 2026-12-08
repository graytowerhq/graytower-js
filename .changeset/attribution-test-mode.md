---
"@graytower/node": minor
---

`payments.attribute()` now reads test-mode answers. With a test key (`gtt_…`) it resolves with `test: true`, and with `paymentIntentId: null` when you passed a `checkoutSessionId`, instead of retrying the request as unreadable. `AttributionData.paymentIntentId` is typed `string | null` to match.
