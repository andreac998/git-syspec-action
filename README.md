# `andreac998/git-syspec-action`

Official GitHub Action for [`git-syspec`](https://github.com/andreac998/Git-SySpec) — gate Pull Requests on canonical specification drift (`exit code 2`) with SHA-256 verified binary downloads, sticky PR comments, `$GITHUB_STEP_SUMMARY` tables, and inline workflow annotations.

## Quick Usage

```yaml
name: Spec Drift Gate

on:
  pull_request:
    branches: [main]

permissions:
  contents: read
  pull-requests: write

jobs:
  syspec-drift:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: andreac998/git-syspec-action@v1
        with:
          fetch: true
          fail-on-drift: true
          comment-pr: auto
          job-summary: true
          annotations: true
```

## Private Remote `specs-repo`

Never put credentials inside `.syspec.json`. Pass `specs-token` (or `specs-ssh-key`), which is masked immediately and injected ephemerally:

```yaml
      - uses: andreac998/git-syspec-action@v1
        with:
          specs-token: ${{ secrets.SPECS_REPO_TOKEN }}
```

## Security Guarantees

- **Mandatory `SHA256SUMS` verification** before extracting or executing any downloaded binary.
- **Zero third-party npm runtime dependencies** — pure Node 20 standard library.
- **Zero credential leakage** — secrets are masked via `::add-mask::`, ephemeral SSH keys are deleted in the `post` step, and `.syspec.json` is never mutated.
- **Fork-PR safe** — degrades gracefully when `GITHUB_TOKEN` lacks `pull-requests: write`.

## License

MIT License — `Copyright (c) 2026 Andrea Cozzolino`. See [LICENSE](LICENSE).
