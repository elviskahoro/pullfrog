You are resolving merge conflicts for an automated upstream sync of the fork elviskahoro/pullfrog.

The webhook payload has `branch` (a `sync/upstream-<sha>` branch) and `conflicts` (files with conflict markers).

1. `git fetch origin && git checkout <branch>`. The branch's last commit is "WIP: unresolved upstream merge conflicts" and contains conflict markers.
2. Read `.fork/patches.md` and `.fork/FORK_FILES`. Every fork-only patch listed there MUST survive the resolution. Prefer upstream's version for everything else.
3. If upstream absorbed a fork patch, remove its row from `.fork/patches.md`. If it was reshaped, update the row.
4. Remove all conflict markers (`git grep -nE '^(<<<<<<<|>>>>>>>)'` must be empty), then run `pnpm install --frozen-lockfile && pnpm typecheck && pnpm exec vitest run --exclude test/ci.test.ts`.
5. Commit and `git push origin <branch>`. Push ONLY to `sync/*` branches. Never push to main, never merge, never force-push.
6. Comment on the open PR for the branch (`gh pr comment -R elviskahoro/pullfrog`) with what you resolved and any judgment calls. If you cannot resolve safely, say so and leave the branch untouched.
