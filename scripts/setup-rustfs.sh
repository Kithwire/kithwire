#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${RUSTFS_CONTAINER:-}" ] && command -v node >/dev/null 2>&1 && node -e 'if (typeof require("node:util").parseEnv !== "function") process.exit(1); require.resolve("@aws-sdk/client-s3")' >/dev/null 2>&1; then
  exec node scripts/setup-rustfs.mjs
fi

runtime="${KITHWIRE_CONTAINER_RUNTIME:-}"
if [ -z "$runtime" ]; then
  if command -v podman >/dev/null 2>&1; then runtime=podman;
  elif command -v docker >/dev/null 2>&1; then runtime=docker;
  else echo "Install Node with the workspace dependencies, or Docker/Podman for container bucket setup." >&2; exit 1;
  fi
fi
container="${RUSTFS_CONTAINER:-}"
if [ -z "$container" ]; then
  container=$("$runtime" compose ps -q rustfs 2>/dev/null || true)
fi
if [ -z "$container" ]; then
  for candidate in kithwire-rustfs-1 kithwire_rustfs_1; do
    if "$runtime" inspect "$candidate" >/dev/null 2>&1; then container="$candidate"; break; fi
  done
fi
"$runtime" compose build rustfs-init
image="${KITHWIRE_RUSTFS_INIT_IMAGE:-kithwire-rustfs-init:local}"
args=(run --rm --user "$(id -u):$(id -g)")
setup_args=()
if [ -n "$container" ]; then
  args+=(-i --network "container:$container")
  setup_args+=(--container-network)
elif [ "$(uname -s)" = Linux ]; then
  args+=(--network host)
else
  case "${runtime##*/}" in
    podman) host_alias=host.containers.internal ;;
    *) host_alias=host.docker.internal ;;
  esac
  setup_args+=(--host-alias "$host_alias")
fi
if [ -f .env ]; then args+=(-v "$PWD/.env:/app/.env:ro"); fi
for name in S3_ENDPOINT S3_ACCESS_KEY S3_SECRET_KEY S3_BUCKET S3_REGION RUSTFS_ACCESS_KEY RUSTFS_SECRET_KEY RUSTFS_ROOT_USER RUSTFS_ROOT_PASSWORD RUSTFS_GATEWAY_ACCESS_KEY RUSTFS_GATEWAY_SECRET_KEY KITHWIRE_STORAGE_TIMEOUT_MS; do
  if [ "${!name+x}" = x ]; then args+=(-e "$name"); fi
done
if [ -n "$container" ]; then
  # Inspect only network/command metadata, never the server's credential env.
  metadata=$("$runtime" inspect --format '{"args":{{json .Config.Cmd}},"ports":{{json .NetworkSettings.Ports}}}' "$container")
  "$runtime" "${args[@]}" "$image" "${setup_args[@]}" <<< "$metadata"
else
  # Bash 3.2's nounset rejects an empty array even with a quoted expansion.
  exec "$runtime" "${args[@]}" "$image" ${setup_args[@]+"${setup_args[@]}"}
fi
