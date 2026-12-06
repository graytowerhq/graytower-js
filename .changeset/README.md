# Changesets

Every pull request that changes a published package adds a changeset:

```sh
pnpm changeset
```

Pick the packages, the bump (`patch`, `minor`, `major`), and write one or two
sentences for the changelog, in terms a user of the package understands.
While a package is on `0.x`, breaking changes are `minor` bumps.

See [changesets](https://github.com/changesets/changesets) for details.
