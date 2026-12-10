#!/usr/bin/env bash
# Push sync branch and open (or update) the PR. Needs GH_TOKEN.
set -euo pipefail
# gh resolves a fork's base repo to its parent (upstream); pin it to the fork.
export GH_REPO="${GH_REPO:-elviskahoro/pullfrog}"
OUT="${OUT:-.sync-out}"; branch=$(cat "$OUT/branch"); state=$(cat "$OUT/state")
# git/clone does not persist credentials; authenticate pushes with GH_TOKEN.
git remote set-url origin "https://x-access-token:${GH_TOKEN}@github.com/elviskahoro/pullfrog.git"
# Branch name embeds the upstream sha: if it exists, keep it (it may hold an agent's resolution).
git ls-remote --exit-code --heads origin "$branch" >/dev/null || git push origin "$branch"
body="$(printf 'Upstream sync (%s).\n\n### Upstream commits\n```\n%s\n```\n### Upstream changes touching fork-patched files\n%s\n' \
  "$state" "$(cat "$OUT/commits.txt")" "$(sed 's/^/- /' "$OUT/fork-files-touched.txt" 2>/dev/null || true)")"
[ "$state" = conflicts ] && body="$body"$'\n### Unresolved conflicts (agent resolving)\n'"$(sed 's/^/- /' "$OUT/conflicts.txt")"
body="$body"$'\n\nSee docs/upstream-sync.md. Human merges.'
if gh pr list --head "$branch" --state open --json number -q '.[0].number' | grep -q .; then
  gh pr edit "$branch" --body "$body"
else
  gh pr create --base main --head "$branch" --title "Sync upstream ($branch)" --body "$body" --label upstream-sync || \
  gh pr create --base main --head "$branch" --title "Sync upstream ($branch)" --body "$body"
fi
