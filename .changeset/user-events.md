---
"@graytower/node": minor
---

Events by user ID, and lifecycle events.

- `track()` and `send()` take a `userId`, with or without `anonymousId`. Send it alone from jobs and webhooks with no visitor cookie in hand; the event joins the user's journey once they're identified. With both, the event also links the visitor to the user, as `identify()` does.
- `send()` can now resolve with `{ status: "conflict", code }` when that link is refused (the event is still stored). `SendResult` is a union, so code that reads `result.status` as only `accepted | duplicate | disabled` needs a `conflict` branch.
- New `signup()`: identify, counted as the person's signup. Queued by default, or `{ send: true }` for the answer, like `identify()`.
- `trial_started` and `free_trial` are typed with their fixed `plan` param, whatever your event map.
- `stats().identifyConflicts` now also counts conflicts from signups and from events with both IDs.
