#!/usr/bin/env bash
# Install (once per tag) the design-engine release this skill was tested with,
# then print DESIGN_ENGINE=<path>. Idempotent: a second run for the same tag
# only re-checks. Never uses sudo.
#
#   eval "$(bash scripts/ensure-engine.sh)"
#   node "$DESIGN_ENGINE/cli.mjs" capture https://example.com --out ./design
#
# Env overrides:
#   DESIGN_ENGINE_HOME  where engines live (default ~/.design-engine)
#   DESIGN_ENGINE_REPO  engine source (default the GitHub URL below)
#   DESIGN_ENGINE_TAG   engine tag (default the tag in ../engine.lock)
#   DESIGN_ENGINE_SKIP_INSTALL=1  stop after the clone (fast-test hook only)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TAG="${DESIGN_ENGINE_TAG:-$(cat "$SCRIPT_DIR/../engine.lock")}"
HOME_BASE="${DESIGN_ENGINE_HOME:-$HOME/.design-engine}"
REPO="${DESIGN_ENGINE_REPO:-https://github.com/quantoxt/design-engine.git}"
DEST="$HOME_BASE/$TAG"

fail() { echo "ensure-engine: $*" >&2; exit 1; }

# --- doctor: Node >= 20 and ffmpeg. Print what's missing and stop. ---
command -v node >/dev/null 2>&1 || fail "node not found. Install Node.js 20+ (https://nodejs.org), then re-run."
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
[ "$NODE_MAJOR" -ge 20 ] || fail "node $NODE_MAJOR found, need Node.js 20+. Install it (https://nodejs.org), then re-run."
command -v ffmpeg >/dev/null 2>&1 || fail "ffmpeg not found (needed for frame sheets/clips). Install it — Ubuntu: sudo apt-get install -y ffmpeg; macOS: brew install ffmpeg; Windows: winget install ffmpeg — then re-run."

# --- install if missing ---
if [ ! -f "$DEST/.ready" ]; then
  command -v git >/dev/null 2>&1 || fail "git not found. Install git, then re-run."
  if [ ! -d "$DEST/.git" ]; then
    git clone --depth 1 --branch "$TAG" "$REPO" "$DEST" \
      || fail "could not clone $REPO at tag $TAG. Check the tag exists and you have network access."
  fi
  if [ -z "${DESIGN_ENGINE_SKIP_INSTALL:-}" ]; then
    (cd "$DEST" && npm ci) || fail "npm ci failed in $DEST."
    (cd "$DEST" && npm run setup) || fail "npm run setup failed in $DEST (browser install)."
    touch "$DEST/.ready"
  else
    # Fast-test hook only: the checkout is usable as source, but nothing is
    # installed, so a later real run must still install. Mark the clone with
    # a separate stamp and never write .ready here (F63).
    touch "$DEST/.cloned"
  fi
fi

echo "DESIGN_ENGINE=$DEST"
