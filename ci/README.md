# ci/: upstream sync (Dagger)

A plain Dagger SDK program (no module, no `dagger.json`). Same code runs locally and in RWX.

```
ci/run.sh sync   # merge upstream/main + typecheck/tests in containers; no side effects
ci/run.sh all    # sync, then push sync/upstream-<sha>, open/update the PR, hand conflicts to Conductor
```

Needs Docker and the `dagger` CLI **0.21.8** (pinned in lockstep with `dagger-io==0.21.8`). Dagger cannot run in
Conductor cloud sandboxes; run it locally or via `rwx run .rwx/upstream-sync.yml --wait`.

`all` env: `GH_TOKEN` (contents + pull-requests write on elviskahoro/pullfrog), `CONDUCTOR_ROUTINE_WEBHOOK`
(only used when the merge conflicts). Both enter containers as Dagger `Secret`s.

## Layers
- **A (RWX, cached):** Dagger CLI (sha256-checked), `dagger-io` venv, engine image warm. None `use` the checkout, so they stay cache hits.
- **C (Dagger, `ci/main.py`):** fetch + merge, verify (pnpm install, typecheck, vitest in `node:26.2.0-slim`, pnpm store in a cache volume), push, PR, webhook.
- **B:** none. Single task DAG; the `sync` task needs `docker: true` and a 45m timeout.

## Behavior notes
- `gh api` is used instead of `gh pr create/edit` (gh 2.45 fails on the Projects-classic sunset).
- An existing `sync/*` branch is never overwritten; it may hold an agent's conflict resolution.
- `test/ci.test.ts` is excluded: it assumes the upstream monorepo layout.
- Cache expectations: docs-only change re-runs only `sync`; lockfile change also re-runs pnpm install; Dagger CLI/SDK/engine tasks hit unless pins change. Not yet measured.

## Not verified
Local `ci/run.sh` (no Docker in the authoring sandbox); the conflict path end to end (needs a fixture branch).
