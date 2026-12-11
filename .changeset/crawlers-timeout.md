---
"@graytower/crawlers": patch
---

Each hit now waits up to 5 seconds for Graytower's answer, not 1. Hits are sent after your response, so visitors never wait for this. A 1-second timeout lost hits whenever the API was starting up or waking its database.
