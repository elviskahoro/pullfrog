#!/usr/bin/env bash
# Hand merge conflicts to a Conductor agent via a routine webhook. Needs CONDUCTOR_ROUTINE_WEBHOOK.
set -euo pipefail
OUT="${OUT:-.sync-out}"
payload=$(jq -n --arg branch "$(cat "$OUT/branch")" --rawfile conflicts "$OUT/conflicts.txt" \
  '{branch:$branch, conflicts:($conflicts|split("\n")|map(select(length>0))), repo:"elviskahoro/pullfrog"}')
curl -fsS -X POST "$CONDUCTOR_ROUTINE_WEBHOOK" -H "Content-Type: application/json" \
  -H "User-Agent: upstream-sync/1.0" -d "$payload"
