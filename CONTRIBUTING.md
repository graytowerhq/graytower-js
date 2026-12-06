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

## Releases

Releases go through [changesets](https://github.com/changesets/changesets) and npm's [staged publishing](https://docs.npmjs.com/staged-publishing):

1. Changesets merged to `main` collect in a pull request titled **chore: release packages**, opened by the Release workflow. It bumps versions and updates each `CHANGELOG.md`.
2. GitHub doesn't start CI on pull requests opened by GitHub Actions. Run it yourself: **Actions → CI → Run workflow**, on the branch `changeset-release/main`. Then merge the pull request.
3. The Release workflow's **Stage on npm** job waits for a reviewer of the `npm` environment (**Review deployments** on the run). Once approved, it stages the new versions on npm through trusted publishing, with provenance, and creates the git tags and GitHub releases. Nothing is installable yet.
4. A maintainer approves each staged version with 2FA, on npmjs.com (**Staged Packages** tab) or with `npm stage approve <stage-id>`. It's published then.

No npm tokens exist for these packages: only the Release workflow can stage, and only a maintainer with 2FA can publish.

## Security

Never report a vulnerability in an issue or pull request. See [SECURITY.md](SECURITY.md).
