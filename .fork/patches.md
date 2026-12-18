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
| (this PR) | Gate (structured-output) runs also lose `gh`, push_branch, push_tags, delete_branch, create_pull_request, update_pull_request_body, commit_changes (linear-inbox#468) | mcp/server.ts, mcp/currentObject.test.ts | yes |
| 47975a8 | Decision: accept upstream #1835 — runs scoped to no PR may push to a checked-out `pr-N`; subagents stay blocked from `checkout_pr`/`push_branch` by `agents/subagentToolGates.ts` (verified), so no stricter fork guard in `assertPushTarget` | mcp/git.ts | no |
| (this PR) | Tag and release via an RWX-minted GitHub App token instead of the RELEASE_TAG_KEY deploy key (#40) | .rwx/release.yml | no |
