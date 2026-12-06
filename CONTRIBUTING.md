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

## Security

Never report a vulnerability in an issue or pull request. See [SECURITY.md](SECURITY.md).
