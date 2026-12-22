#!/bin/bash
# Fetch the Effect source matching the `effect` version in the pnpm catalog
# into repos/effect (gitignored). Coding agents read it instead of guessing
# Effect 4 APIs; see "Effect" in docs/contributing/conventions.md.
#
# Usage: pnpm effect:source   (or: bash scripts/effect-source.sh)

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/repos/effect"
VERSION="$(sed -n 's/^  effect: \(.*\)$/\1/p' "$ROOT/pnpm-workspace.yaml")"

if [ -z "$VERSION" ]; then
  echo "ERROR: no 'effect' entry in the pnpm-workspace.yaml catalog." >&2
  exit 1
fi

TAG="effect@$VERSION"

if [ -d "$DEST/.git" ] && git -C "$DEST" describe --tags --exact-match --match "$TAG" >/dev/null 2>&1; then
  echo "repos/effect is already at $TAG"
  exit 0
fi

rm -rf "$DEST"
mkdir -p "$(dirname "$DEST")"
git -c advice.detachedHead=false clone --quiet --depth 1 --filter=blob:none --sparse --branch "$TAG" \
  https://github.com/Effect-TS/effect.git "$DEST"
git -C "$DEST" sparse-checkout set \
  ai-docs migration \
  packages/effect packages/vitest \
  packages/platform/node packages/platform/node-shared \
  packages/sql/pg
echo "repos/effect is at $TAG"
