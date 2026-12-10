# Fork-only patches (keep in sync; sync agent must preserve every entry)

| Commit | Change | Files | Upstream-able |
|---|---|---|---|
| 74c7ca1 | Carry prior rejection onto head an autofix run pushes | mcp/git.ts, toolState.ts, utils/statusChecks.ts | yes |
| 6824894 | Roborev RWX pre-push review gate | .rwx/roborev.yml, .roborev.toml | no |
| a0c3eaa | Neutral `pullfrog-approval` check on fix-run heads | utils/statusChecks.ts | yes |
| ec12b34 | Review-gate runs can't silently close their PR | mcp/currentObject.ts, mcp/server.ts | yes |
| 94f5648 | Cap chained safety-net re-review dispatches | utils/reviewCleanup.ts | yes |
| 1a67b5a | Neutral approval check when a review run fails | utils/statusChecks.ts | yes |
| 34b044d | Decision: keep autofix on the approval check | utils/statusChecks.ts | no |
| a53e628 | Test: close_current cannot close silently | mcp/currentObject.test.ts | yes |
