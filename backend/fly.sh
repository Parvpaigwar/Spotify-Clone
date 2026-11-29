#!/bin/sh
# Project-local Fly.io CLI: the binary lives in backend/.tools/fly/bin (git-ignored) and its login / config in
# backend/.tools/fly-config, so nothing is installed system-wide or written to ~/.fly.
# Usage (from backend/):  ./fly.sh auth login   ./fly.sh deploy --ha=false   ./fly.sh status
here="$(cd "$(dirname "$0")" && pwd)"
export FLY_CONFIG_DIR="$here/.tools/fly-config"
export FLY_NO_UPDATE_CHECK=1          # don't self-update into another location
exec "$here/.tools/fly/bin/flyctl" "$@"
