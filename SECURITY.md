# Security policy

## Reporting a vulnerability

Please report security problems privately, never in a public issue or pull request:

- **GitHub:** use [Report a vulnerability](https://github.com/graytowerhq/graytower-js/security/advisories/new) on this repository's Security tab, or
- **Email:** security@graytower.app

Include the package and version, what an attacker could do, and the steps to reproduce it. If you found a leaked Graytower key (`gts_…`), tell us which key prefix and where you saw it, but don't send the key itself.

## What happens next

- We acknowledge your report within **3 business days**.
- We send an assessment and a planned fix date within **10 business days**.
- We fix the problem, publish a GitHub security advisory, and credit you unless you'd rather stay anonymous.
- We ask you to keep the details private until a fix is released, or for **90 days** after your report, whichever comes first. If a fix needs longer, we'll agree on a new date with you.

## Supported versions

| Package           | Supported                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `@graytower/node` | The latest release. While the package is on `0.x`, fixes go into the next `0.x` release only. |

From `1.0`, the latest major version gets all fixes, and the previous major gets security fixes for 12 months after the next one is released.

Problems in the Graytower service itself (graytower.app and its API) go to the same address.
