---
"@graytower/node": minor
---

Add `checkoutMetadata()` in `@graytower/node/stripe`. It returns `{ graytower_visitor_id, graytower_user_id }` to put in the metadata of a Checkout Session, PaymentIntent, or Customer, so Graytower credits the payment to the right visitor. It leaves out an ID that's missing or invalid, and never throws. It's a separate import path, so the main entry doesn't grow.
