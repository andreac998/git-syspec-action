# AGENTS.md

<!-- syspec:start -->
## git-syspec Operational Protocol

This repository uses `git-syspec` to keep code synchronized with canonical specifications (`.syspec.json`).

1. **Task Start:** Run `git syspec drift --json` before editing code. Do not silently mutate the pinned specification ref mid-task.
2. **Lifecycle, Drift Handling & Cross-Session Anti-Loop:**
   - Read specifications reported as `SPEC_DRIFT` or `UNKNOWN` before implementing. Respect specifications already in `BUILDING` status owned by another team member (use `git syspec start --spec <specPath> --stage` when claiming work).
   - Treat `CODE_SHIFTED`, `REVERTED_COMMIT`, and `UNMERGED_COMMIT` as heuristic/informational signals to evaluate, not automatic blockers.
   - Inspect `openProposals` in `drift --json` before proposing changes so pending proposals are never duplicated across sessions.
   - Ask the developer for confirmation on structural anomalies (`SPEC_REMOVED`, `COMMIT_ORPHANED`, `REF_DIVERGED`, `FILTER_CHANGED`) or before running `git syspec propose` (including `--new --push --create-pr`).
   - After spec PRs are merged, run `git syspec sync --prune` to advance `resolvedCommit` and remove merged local proposal artifacts.
3. **Task Closure:**
   - Commit code changes first (`<commit-sha>`) and verify `git commit` was not blocked or altered by local hooks (`HOOK_INTERRUPTED` / `COMMIT_FAILED`).
   - Run `git syspec mark --spec <specPath> --commit <commit-sha> --files-mode merge --stage --json`.
   - If `configDirty: true`, commit `.syspec.json` separately (`chore(syspec): ...`). Never run untracked `git commit --amend` on a marked commit.
<!-- syspec:end -->
