#!/usr/bin/env bash
# The deployable stack (deploy/docker-compose.yml) end to end, from empty
# volumes, with disposable secrets generated for this run: the bucket and the
# gateway's bucket-scoped credential, migrations and the gateway's own
# Postgres role, the gateway image and the commands it carries, and what a
# deployment does through that gateway (scripts/test/rustfs-compose-client.mjs).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
runtime="${KITHWIRE_CONTAINER_RUNTIME:-}"
if [ -z "$runtime" ]; then
  if command -v podman >/dev/null 2>&1; then runtime=podman;
  elif command -v docker >/dev/null 2>&1; then runtime=docker;
  else echo "Docker or Podman is required for the storage container regression." >&2; exit 1;
  fi
fi
directory=$(mktemp -d)
project="kithwire-rustfs-regression-$$"
secret() { node -e 'process.stdout.write(require("node:crypto").randomBytes(Number(process.argv[1])).toString("hex"))' "$1"; }
export KITHWIRE_RUSTFS_INIT_IMAGE="$project-initializer:local"
export KITHWIRE_GATEWAY_IMAGE="$project-gateway:local"
# Exported, because a caller's environment (CI sets S3_ACCESS_KEY) would
# otherwise win over an env file. Nothing here is a value the repository
# publishes: the gateway refuses those.
export POSTGRES_PASSWORD="$(secret 24)"
export GATEWAY_DB_PASSWORD="$(secret 24)"
export RUSTFS_ROOT_USER=kithwire-fixture-root
export RUSTFS_ROOT_PASSWORD="$(secret 24)"
export S3_ACCESS_KEY=kithwire-fixture-gw
export S3_SECRET_KEY="$(secret 16)"
export S3_BUCKET=kithwire-container-fixture-uploads
export S3_PUBLIC_ENDPOINT=http://rustfs:9000
export CORS_ORIGINS=https://app.compose-fixture.example
export SESSION_SIGNING_KEYS="{\"active\":\"fixture\",\"keys\":{\"fixture\":\"$(secret 32)\"}}"
export CONSOLE_AUTH_SECRET="$(secret 32)"
export CONSOLE_ENABLED=true
export KITHWIRE_OWNER_EMAIL=owner@compose-fixture.example
export CONSOLE_PUBLIC_URL=https://kithwire.compose-fixture.example
export CONSOLE_TRUSTED_ORIGINS= CONSOLE_TRUSTED_PROXIES= METRICS_BEARER_TOKEN=
unset HTTP_LISTEN_BACKLOG
# An empty env file: a developer's own deploy/.env must not reach this stack.
: > "$directory/fixture.env"
compose() { "$runtime" compose --env-file "$directory/fixture.env" -p "$project" -f deploy/docker-compose.yml -f "$directory/compose.yml" "$@"; }
cached_image=""
cleanup() {
  compose logs --no-color rustfs rustfs-init migrate gateway || true
  compose down --volumes --remove-orphans || true
  "$runtime" image rm "$KITHWIRE_RUSTFS_INIT_IMAGE" "$KITHWIRE_GATEWAY_IMAGE" || true
  if [ -n "$cached_image" ]; then "$runtime" image rm "$cached_image" || true; fi
  "$runtime" image rm "$project-rustfs:latest" 2>/dev/null || true
  rm -rf "$directory"
}
trap cleanup EXIT
# Publish nothing on the host: the checks run inside the Compose network.
cat > "$directory/compose.yml" <<'YAML'
services:
  rustfs:
    ports: !reset []
  gateway:
    ports: !reset []
YAML
if [ -n "${KITHWIRE_RUSTFS_BINARY:-}" ]; then
  node scripts/rustfs-binary.mjs --check "$KITHWIRE_RUSTFS_BINARY" --platform linux
  mkdir "$directory/binary"
  cp "$KITHWIRE_RUSTFS_BINARY" "$directory/binary/rustfs"
  chmod 755 "$directory/binary/rustfs"
  cached_image="$project-cached-rustfs:local"
  "$runtime" build -f scripts/test/RustfsCached.Dockerfile -t "$cached_image" "$directory/binary"
  python3 - "$directory/compose.yml" "$cached_image" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
path.write_text(path.read_text().replace('  rustfs:\n', f'  rustfs:\n    image: {sys.argv[2]}\n    build: !reset null\n', 1))
PY
  echo "Compose regression is using the verified cached RustFS binary."
fi
compose up -d --build rustfs-init
container=$(compose ps -aq rustfs-init)
ready=false
for attempt in $(seq 1 90); do
  state=$("$runtime" inspect --format '{{.State.Status}}' "$container")
  if [ "$state" = exited ]; then
    code=$("$runtime" inspect --format '{{.State.ExitCode}}' "$container")
    [ "$code" = 0 ] || exit "$code"
    compose run --rm --no-deps rustfs-init
    echo "Container-only bucket and gateway credential creation, and their repeat, passed."
    ready=true
    break
  fi
  sleep 1
done
if [ "$ready" != true ]; then
  echo "Storage initializer did not complete within 90 seconds." >&2
  exit 1
fi
compose up -d --build gateway
# Migrating and making the gateway's role again, as the role that owns the
# schema, changes nothing.
compose run --rm --no-deps -T migrate
# The commands an operator has with only the image, `exec`ed in the running
# gateway and so run as its role.
compose exec -T gateway kithwire app:create demo "Compose fixture"
api_key=$(compose exec -T gateway kithwire apikey:create demo compose-fixture --grants users.write,sessions.issue,sessions.revoke,channels.write | tail -n 1)
# The owner's set-password link reaches the terminal of the command that asks
# for it: startup only says the owner has no password yet.
link=$(compose exec -T gateway kithwire operator:reset-password "$KITHWIRE_OWNER_EMAIL" | tail -n 1)
case "$link" in
  "$CONSOLE_PUBLIC_URL/console/set-password/#token="?*) ;;
  *) echo "operator:reset-password did not print a set-password link." >&2; exit 1 ;;
esac
compose exec -e KITHWIRE_COMPOSE_FIXTURE_RUN=1 -e KITHWIRE_COMPOSE_API_KEY="$api_key" -e KITHWIRE_COMPOSE_SET_PASSWORD_LINK="$link" -T gateway node --input-type=module < scripts/test/rustfs-compose-client.mjs
# The link was opened and its token spent in a request body: neither is in
# the gateway's log, which holds every request line of the run above.
compose logs --no-color gateway > "$directory/gateway.log" 2>&1
if grep -F -e "token=" -e "${link##*token=}" "$directory/gateway.log" >/dev/null; then
  echo "The gateway log holds a set-password link or its token." >&2
  exit 1
fi
grep -F "$KITHWIRE_OWNER_EMAIL has no password yet" "$directory/gateway.log" >/dev/null
echo "Image commands passed; the gateway logged neither the set-password link nor its token."
