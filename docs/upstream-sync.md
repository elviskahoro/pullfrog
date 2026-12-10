# Upstream sync

Upstream: `pullfrog/pullfrog` `main`. Strategy: merge (never rebase), one PR per sync, human merges.

- Pipeline: `.rwx/upstream-sync.yml` (daily schedule + `rwx run .rwx/upstream-sync.yml --wait`).
- Helpers: `scripts/upstream-sync/{sync,open-pr,resolve}.sh`.
- Fork patch registry: `.fork/patches.md`; hotspot paths: `.fork/FORK_FILES`.
- Conflicts: RWX posts to a Conductor routine (webhook in vault `upstream-sync`, secret
  `CONDUCTOR_ROUTINE_WEBHOOK` and `SYNC_GITHUB_TOKEN`, a PAT with contents+PR write; `github.token` is read-only). Routine prompt: check out `branch`, resolve conflicts keeping every
  `.fork/patches.md` entry, prefer upstream elsewhere, update patches.md, run `pnpm typecheck && pnpm test`,
  push to the `sync/*` branch only; never merge.
- After merging a sync PR, tag `upstream-synced/<version>`.

Setup once: `git remote add upstream https://github.com/pullfrog/pullfrog.git`; create the
`upstream-sync` label, the Conductor routine (`conductor routine create ...`), and the RWX vault secret.
