# Contributing

## Setup

You need Node.js 20 or newer. The repository uses pnpm through [Corepack](https://github.com/nodejs/corepack), which installs the pnpm version pinned in `package.json`:

```sh
corepack enable
pnpm install
```

## Checks

| Command       | What it does                                     |
| ------------- | ------------------------------------------------ |
| `pnpm lint`   | Lint with [Biome](https://biomejs.dev)           |
| `pnpm format` | Format every file with Biome                     |
| `pnpm check`  | Lint and check formatting without changing files |

CI runs `biome ci`, so run `pnpm format` before pushing. Biome is the only linter and formatter; there's no ESLint or Prettier.

## Pull requests

`main` is protected: every change goes through a pull request, which is squash-merged once CI passes.

If your change affects a published package, add a changeset that describes it for users:

```sh
pnpm changeset
```

Changes to tests, CI, or docs in this repository need no changeset.

## The API contract

`openapi/v1.json` is the SDKs' copy of the [live API contract](https://graytower.app/api/v1/openapi.json). The constants in each package's `src/generated/contract.ts` and the contract tests come from it, and the `required` check fails when they disagree with it. `openapi/crawler-user-agents.json` is the copy of the [user-agent tokens Graytower classifies](https://graytower.app/api/v1/crawler-user-agents.json): `@graytower/crawlers` must send every request whose user agent contains one, and its tests check that.

The comparison with the live API isn't part of `required`, so an API release never blocks unrelated pull requests. The **Contract (live API)** job runs nightly, after each merge to `main`, and from **Actions → CI → Run workflow**. When either document differs it opens an issue titled "openapi/v1.json differs from the live API", and closes it once they match again.

When the API changes, the order is:

1. The API change is released on graytower.app.
2. A pull request here copies the live documents to `openapi/`, runs `pnpm -r generate`, and fixes what breaks. Nothing else goes in it.
3. SDK features that use the new API follow in their own pull requests.

## The integration test

The **Integration (live API)** job runs `packages/node/smoke/integration.mjs` against graytower.app, on a website kept for CI. It runs after each merge to `main`, nightly, and on pull requests from this repository (not from forks, which get no secrets). Like the live contract check, it isn't part of `required`.

It needs two settings in **Settings → Secrets and variables → Actions**:

| Name                     | Kind     | Value                                                                                                                                                               |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GRAYTOWER_CI_BASE_URL`  | Variable | `https://graytower.app`                                                                                                                                             |
| `GRAYTOWER_CI_EVENT_KEY` | Secret   | A **test** (`gtt_…`) Custom events key for the CI site                                                                                                              |
| `GRAYTOWER_CI_WRITE_KEY` | Variable | The CI site's write key, for one crawler hit. The site needs a paid plan and a place on the API's `CRAWLER_INGEST_ALLOWLIST`; the step is skipped until this is set |
| `GRAYTOWER_CI_HOSTNAME`  | Variable | One of the CI site's domains, for that crawler hit                                                                                                                  |

The job is skipped while the variable is missing, and the script refuses a live (`gts_`) key so CI never writes real data. To run it locally, build the package and set the same values:

```sh
pnpm --filter @graytower/node build
GRAYTOWER_CI_BASE_URL=https://graytower.app GRAYTOWER_SERVER_EVENT_KEY=gtt_… node packages/node/smoke/integration.mjs
```

## Releases

Releases go through [changesets](https://github.com/changesets/changesets) and npm's [staged publishing](https://docs.npmjs.com/staged-publishing):

1. Changesets merged to `main` collect in a pull request titled **chore: release packages**, opened by the Release workflow. It bumps versions and updates each `CHANGELOG.md`.
2. Merge the pull request once the `required` check passes. CI normally starts on it by itself. If `required` never appears, start it from **Actions → CI → Run workflow** on the branch `changeset-release/main`.
3. The Release workflow's **Stage on npm** job waits for a reviewer of the `npm` environment (**Review deployments** on the run). Once approved, it stages the new versions on npm through trusted publishing, with provenance, and creates the git tags and GitHub releases. Nothing is installable yet.
4. A maintainer reviews and approves each staged version with 2FA, on npmjs.com (**Staged Packages** tab) or with `npm stage approve <stage-id>`. It's published then. To inspect the files first, run `npm stage download <stage-id>` in an empty folder and list the tarball with `tar -tzf`. The `npm stage` commands need npm 11.15 or newer: `npx npm@12 stage …` works without upgrading.

No npm tokens exist for these packages: only the Release workflow can stage, and only a maintainer with 2FA can publish.

## Security

Never report a vulnerability in an issue or pull request. See [SECURITY.md](SECURITY.md).
