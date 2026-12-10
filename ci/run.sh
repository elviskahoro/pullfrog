#!/usr/bin/env bash
# Thin wrapper. Needs Docker + `dagger` CLI 0.21.8. Usage: ci/run.sh sync | all
set -euo pipefail
cd "$(dirname "$0")/.."
exec dagger run uv run --project ci python ci/main.py "$@"
