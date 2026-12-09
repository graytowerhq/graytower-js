# Changesets

Every pull request that changes a published package adds a changeset:

```sh
pnpm changeset
```

Pick the packages, the bump (`patch`, `minor`, `major`), and write one or two
sentences for the changelog, in terms a user of the package understands.
A breaking change is a `major` bump, and needs a migration guide in the changeset.

See [changesets](https://github.com/changesets/changesets) for details.
