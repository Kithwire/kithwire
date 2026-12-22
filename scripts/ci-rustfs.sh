#!/usr/bin/env bash
set -euo pipefail
scripts_dir="$(cd "$(dirname "$0")" && pwd)"
tools_dir="${RUNNER_TEMP:-/tmp}/kithwire-tools"
mkdir -p "$tools_dir"
source "$scripts_dir/rustfs-versions.env"

if [ ! -x "$tools_dir/rustfs" ] || ! node "$scripts_dir/rustfs-binary.mjs" --check "$tools_dir/rustfs"; then
  archive="$(node "$scripts_dir/rustfs-binary.mjs" --archive-name)"
  download_dir="$(mktemp -d)"
  trap 'rm -rf "$download_dir"' EXIT
  curl -fsSL "https://github.com/rustfs/rustfs/releases/download/${RUSTFS_VERSION}/${archive}" -o "$download_dir/$archive"
  node "$scripts_dir/rustfs-binary.mjs" --verify-archive "$download_dir/$archive"
  mkdir -p "$download_dir/extract"
  unzip -q -o "$download_dir/$archive" -d "$download_dir/extract"
  extracted="$(find "$download_dir/extract" -type f -name rustfs | head -n 1)"
  if [ -z "$extracted" ]; then
    echo "RustFS archive did not contain a rustfs binary." >&2
    exit 1
  fi
  install -m 755 "$extracted" "$tools_dir/rustfs"
  node "$scripts_dir/rustfs-binary.mjs" --record "$tools_dir/rustfs"
  rm -rf "$download_dir"
  trap - EXIT
fi

if [ "${1:-}" = "--install-only" ]; then
  exit 0
fi

node "$scripts_dir/ci-rustfs.mjs" "$tools_dir/rustfs"
