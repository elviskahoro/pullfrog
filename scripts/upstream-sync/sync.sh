#!/usr/bin/env bash
# Merge upstream/main into a sync/upstream-<sha> branch. Writes outputs to $OUT (default .sync-out).
# Exit 0 always except on hard errors; state is reported via files: noop | clean | conflicts.
set -euo pipefail
UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/pullfrog/pullfrog.git}"
OUT="${OUT:-.sync-out}"; mkdir -p "$OUT"
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream "$UPSTREAM_URL"
git fetch upstream main
if git merge-base --is-ancestor upstream/main HEAD; then echo noop > "$OUT/state"; exit 0; fi
sha=$(git rev-parse --short=7 upstream/main)
echo "sync/upstream-$sha" > "$OUT/branch"
git checkout -B "sync/upstream-$sha"
git config user.name "${GIT_AUTHOR_NAME:-upstream-sync}"; git config user.email "${GIT_AUTHOR_EMAIL:-upstream-sync@users.noreply.github.com}"
git log --oneline HEAD..upstream/main > "$OUT/commits.txt"
# files upstream touched that carry fork patches
git diff --name-only "$(git merge-base HEAD upstream/main)" upstream/main \
  | grep -Ff <(grep -vE '^\s*(#|$)' .fork/FORK_FILES) > "$OUT/fork-files-touched.txt" || true
if git merge --no-ff -m "Merge upstream/main ($sha)" upstream/main; then
  echo clean > "$OUT/state"
else
  git diff --name-only --diff-filter=U > "$OUT/conflicts.txt"
  echo conflicts > "$OUT/state"
  # commit markers so an agent can resolve on the pushed branch
  git add -A && git commit -qm "WIP: unresolved upstream merge conflicts ($sha)"
fi
