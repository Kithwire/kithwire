#!/usr/bin/env bash
# Exercise real server networking and Compose readiness with disposable fixtures.
set -euo pipefail
cd "$(dirname "$0")/../.."
runtime="${KITHWIRE_CONTAINER_RUNTIME:-docker}"
directory=$(mktemp -d)
project="kithwire-rustfs-network-$$"
server_image="$project-server:local"
custom_container="$project-custom"
ipv6_container="$project-ipv6"
export KITHWIRE_RUSTFS_INIT_IMAGE="$project-initializer:local"
export RUSTFS_ROOT_USER=kithwire-network-fixture
# Made for this run: no fixed credential is committed.
RUSTFS_ROOT_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"
export RUSTFS_ROOT_PASSWORD
export S3_ACCESS_KEY= S3_SECRET_KEY= RUSTFS_ACCESS_KEY= RUSTFS_SECRET_KEY=
unset S3_BUCKET
compose() { "$runtime" compose --env-file "$directory/fixture.env" -p "$project" -f docker-compose.yml -f "$directory/compose.yml" "$@"; }
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    compose logs --no-color rustfs rustfs-init || true
    "$runtime" logs "$custom_container" 2>/dev/null || true
    "$runtime" logs "$ipv6_container" 2>/dev/null || true
  fi
  compose down --volumes --remove-orphans || true
  "$runtime" rm -f "$custom_container" "$ipv6_container" >/dev/null 2>&1 || true
  "$runtime" image rm "$KITHWIRE_RUSTFS_INIT_IMAGE" "$server_image" >/dev/null 2>&1 || true
  rm -rf "$directory"
}
trap cleanup EXIT
: "${KITHWIRE_RUSTFS_BINARY:?Set KITHWIRE_RUSTFS_BINARY to a verified Linux RustFS binary}"
node scripts/rustfs-binary.mjs --check "$KITHWIRE_RUSTFS_BINARY" --platform linux
# What each Compose file publishes and requires, and what an image build
# context leaves out, before anything is started.
node scripts/test/compose-exposure.mjs "$runtime"
node scripts/test/build-context.mjs "$runtime"
mkdir "$directory/binary"
cp "$KITHWIRE_RUSTFS_BINARY" "$directory/binary/rustfs"
chmod 755 "$directory/binary/rustfs"
cp scripts/test/RustfsCached.Dockerfile "$directory/binary/Dockerfile"
# Match an OCI image lacking Dockerfile health metadata.
python3 - "$directory/binary/Dockerfile" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
lines = iter(path.read_text().splitlines())
output = []
for line in lines:
    if line.startswith('HEALTHCHECK '):
        next(lines)
    else:
        output.append(line)
path.write_text('\n'.join(output) + '\nHEALTHCHECK NONE\n')
PY
"$runtime" build -t "$server_image" "$directory/binary"
test "$("$runtime" image inspect --format '{{json .Config.Healthcheck.Test}}' "$server_image")" = '["NONE"]'
printf 'S3_BUCKET=kithwire-network-env-uploads\n' > "$directory/fixture.env"
cat > "$directory/compose.yml" <<YAML
services:
  rustfs:
    image: $server_image
    build: !reset null
    ports: !override ["127.0.0.1::9000"]
  postgres:
    ports: !reset []
YAML
compose config --format json > "$directory/config.json"
node --input-type=module - "$directory/config.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { services } = JSON.parse(readFileSync(process.argv[2]));
for (const name of ["rustfs-init"]) {
  assert.equal(services[name].environment.S3_ACCESS_KEY, process.env.RUSTFS_ROOT_USER);
  assert.equal(services[name].environment.S3_SECRET_KEY, process.env.RUSTFS_ROOT_PASSWORD);
  assert.equal(services[name].environment.S3_BUCKET, "kithwire-network-env-uploads");
}
assert.equal(services.rustfs.environment.RUSTFS_ACCESS_KEY, process.env.RUSTFS_ROOT_USER);
assert.equal(services.rustfs.environment.RUSTFS_SECRET_KEY, process.env.RUSTFS_ROOT_PASSWORD);
assert.match(services.rustfs.healthcheck.test.join(" "), /\/health\/ready/);
JS
compose up -d --build rustfs-init
server=$(compose ps -q rustfs)
initializer=$(compose ps -aq rustfs-init)
result=$("$runtime" wait "$initializer")
test "$result" = 0
test "$("$runtime" inspect --format '{{.State.Health.Status}}' "$server")" = healthy
"$runtime" exec "$server" test -d /data/kithwire-network-env-uploads
echo 'Compose initializes the .env bucket with ROOT aliases and a server image without health metadata.'
# Empty shell exports must suppress .env before the same defaults/aliases apply.
printf 'S3_BUCKET=kithwire-network-masked-uploads\nS3_ACCESS_KEY=masked-user\nS3_SECRET_KEY=masked-secret\n' > "$directory/initializer.env"
S3_BUCKET= "$runtime" compose --env-file "$directory/initializer.env" -p "$project" -f docker-compose.yml -f "$directory/compose.yml" config --format json > "$directory/empty-config.json"
node --input-type=module - "$directory/empty-config.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { services } = JSON.parse(readFileSync(process.argv[2]));
for (const name of ["rustfs-init"]) {
  assert.equal(services[name].environment.S3_BUCKET, "kithwire-uploads");
  assert.equal(services[name].environment.S3_ACCESS_KEY, process.env.RUSTFS_ROOT_USER);
  assert.equal(services[name].environment.S3_SECRET_KEY, process.env.RUSTFS_ROOT_PASSWORD);
}
JS
RUSTFS_ROOT_USER= RUSTFS_ROOT_PASSWORD= S3_BUCKET= "$runtime" compose --env-file "$directory/initializer.env" -p "$project" -f docker-compose.yml -f "$directory/compose.yml" config --format json > "$directory/defaults-config.json"
node --input-type=module - "$directory/defaults-config.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { services } = JSON.parse(readFileSync(process.argv[2]));
for (const name of ["rustfs-init"]) {
  assert.equal(services[name].environment.S3_BUCKET, "kithwire-uploads");
  assert.equal(services[name].environment.S3_ACCESS_KEY, "rustfsadmin");
  assert.equal(services[name].environment.S3_SECRET_KEY, "rustfsadmin");
}
JS
printf '{"ports":{}}\n' | "$runtime" run --rm -i --user "$(id -u):$(id -g)" --network "container:$server" -v "$directory/initializer.env:/app/.env:ro" -e S3_BUCKET= -e S3_ACCESS_KEY= -e S3_SECRET_KEY= -e RUSTFS_ROOT_USER -e RUSTFS_ROOT_PASSWORD "$KITHWIRE_RUSTFS_INIT_IMAGE" --container-network
"$runtime" exec "$server" test -d /data/kithwire-uploads
if "$runtime" exec "$server" test -d /data/kithwire-network-masked-uploads; then
  echo 'The initializer incorrectly used the .env bucket hidden by an empty export.' >&2
  exit 1
fi
echo 'Compose and the bundled initializer agree on empty-export defaults and aliases.'
host_port=$("$runtime" inspect --format '{{(index (index .NetworkSettings.Ports "9000/tcp") 0).HostPort}}' "$server")
KITHWIRE_CONTAINER_RUNTIME="$runtime" RUSTFS_CONTAINER="$server" S3_ENDPOINT="http://localhost:$host_port" S3_BUCKET=kithwire-network-mapped-uploads bash scripts/setup-rustfs.sh
echo 'Mapped host loopback endpoint reached the actual internal RustFS port.'
"$runtime" run -d --name "$custom_container" --network none -e RUSTFS_ACCESS_KEY="$RUSTFS_ROOT_USER" -e RUSTFS_SECRET_KEY="$RUSTFS_ROOT_PASSWORD" "$server_image" /data --address :19099 >/dev/null
KITHWIRE_CONTAINER_RUNTIME="$runtime" RUSTFS_CONTAINER="$custom_container" S3_ENDPOINT=http://127.0.0.1:19099 S3_BUCKET=kithwire-network-custom-uploads bash scripts/setup-rustfs.sh
echo 'Explicit custom internal RustFS port remains reachable.'
"$runtime" run -d --name "$ipv6_container" --network none -e RUSTFS_ACCESS_KEY="$RUSTFS_ROOT_USER" -e RUSTFS_SECRET_KEY="$RUSTFS_ROOT_PASSWORD" "$server_image" /data --address '[::1]:19099' >/dev/null
KITHWIRE_CONTAINER_RUNTIME="$runtime" RUSTFS_CONTAINER="$ipv6_container" S3_ENDPOINT='http://[::1]:19099' S3_BUCKET=kithwire-network-ipv6-uploads bash scripts/setup-rustfs.sh
echo 'Explicit IPv6 loopback reaches an IPv6-only RustFS listener.'
# Force no discovery without affecting any real Compose project or containers.
cat > "$directory/runtime" <<'SH'
#!/usr/bin/env bash
if [ "$1" = compose ] && [ "$2" = ps ]; then exit 0; fi
if [ "$1" = inspect ] && { [ "$2" = kithwire-rustfs-1 ] || [ "$2" = kithwire_rustfs_1 ]; }; then exit 1; fi
exec "$KITHWIRE_FIXTURE_REAL_RUNTIME" "$@"
SH
chmod 700 "$directory/runtime"
# Force container fallback even on a host with a compatible Node installation.
mkdir "$directory/old-node"
printf '#!/bin/sh\nexit 1\n' > "$directory/old-node/node"
chmod 700 "$directory/old-node/node"
PATH="$directory/old-node:$PATH" KITHWIRE_FIXTURE_REAL_RUNTIME="$runtime" KITHWIRE_CONTAINER_RUNTIME="$directory/runtime" RUSTFS_CONTAINER= S3_ENDPOINT="http://localhost:$host_port" S3_BUCKET=kithwire-network-host-uploads bash scripts/setup-rustfs.sh
echo 'A bridge client without a discoverable server reaches the host-published endpoint.'
