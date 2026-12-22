#!/bin/bash
# Start the entire Kithwire dev environment: infra, gateway, web app, and
# React Native iOS simulator — all from a single command.
#
# Usage:
#   pnpm dev:all              # everything
#   pnpm dev:all --web-only   # skip React Native / iOS
#   pnpm dev:all --rn-only    # skip web app
#   pnpm dev:all --no-setup   # skip setup, just launch services
#
# Prerequisites: docker/podman, pnpm, node, Xcode (for iOS)

set -eo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Where this script waits for the gateway and RustFS: the defaults, unless the
# shell that runs it exports PORT or S3_ENDPOINT (which the gateway then uses
# too). Compose's own COMPOSE_FILE and COMPOSE_PROJECT_NAME move the containers.
GATEWAY_PORT="${PORT:-3100}"
STORAGE_URL="${S3_ENDPOINT:-http://localhost:9000}"

# ─── Flags ───────────────────────────────────────────────────────────────────
SKIP_SETUP=false
SKIP_WEB=false
SKIP_RN=false
for arg in "$@"; do
  case "$arg" in
    --no-setup)  SKIP_SETUP=true ;;
    --web-only)  SKIP_RN=true ;;
    --rn-only)   SKIP_WEB=true ;;
    --help|-h)
      sed -n '2,/^$/p' "$0" | sed 's/^# \?//'
      exit 0 ;;
    *) echo "Unknown flag: $arg"; exit 1 ;;
  esac
done

# ─── Colors ──────────────────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m'

step() { echo -e "\n${BLUE}━━━ $1${NC}"; }
ok()   { echo -e "${GREEN}✓ $1${NC}"; }
warn() { echo -e "${YELLOW}⚠ $1${NC}"; }
fail() { echo -e "${RED}✗ $1${NC}"; exit 1; }

# ─── Container runtime ───────────────────────────────────────────────────────
# Support both docker and podman (aliased as docker in some setups)
if command -v docker >/dev/null 2>&1; then
  CONTAINER_CMD="docker"
elif command -v podman >/dev/null 2>&1; then
  CONTAINER_CMD="podman"
else
  CONTAINER_CMD=""
fi

compose_cmd() {
  if [ "$CONTAINER_CMD" = "podman" ]; then
    podman compose "$@"
  else
    docker compose "$@"
  fi
}

# ─── Process management ─────────────────────────────────────────────────────
PIDS=()
GATEWAY_STARTED=false
cleanup() {
  echo ""
  echo -e "${YELLOW}Shutting down all services...${NC}"
  if [ ${#PIDS[@]} -gt 0 ]; then
    for pid in "${PIDS[@]}"; do
      kill "$pid" 2>/dev/null || true
    done
  fi
  wait 2>/dev/null || true
  echo -e "${GREEN}All services stopped.${NC}"
}
trap cleanup EXIT INT TERM

wait_for_port() {
  local port=$1 name=$2 timeout=${3:-30}
  for i in $(seq 1 "$timeout"); do
    if nc -z localhost "$port" 2>/dev/null; then
      ok "$name ready on port $port"
      return 0
    fi
    sleep 1
  done
  fail "$name not ready on port $port after ${timeout}s"
}

# ═════════════════════════════════════════════════════════════════════════════
# SETUP PHASE
# ═════════════════════════════════════════════════════════════════════════════

if [ "$SKIP_SETUP" = false ]; then

  # ─── Prerequisites ───
  step "Checking prerequisites"
  [ -n "$CONTAINER_CMD" ] || fail "docker or podman not found — install Docker Desktop or Podman"
  command -v pnpm >/dev/null 2>&1   || fail "pnpm not found — install with: npm i -g pnpm"
  command -v node >/dev/null 2>&1   || fail "node not found"
  if [ "$SKIP_RN" = false ]; then
    command -v pod >/dev/null 2>&1  || warn "CocoaPods not found — iOS build may fail (gem install cocoapods)"
  fi
  ok "Prerequisites met ($CONTAINER_CMD, pnpm, node)"

  # The gateway refuses to start without its secrets; the infrastructure needs none.
  step "Checking private development configuration"
  # Creates .env, or generates the credentials an existing one lacks, then validates.
  node scripts/dev-credentials.mjs
  ok "Private development auth configuration is ready"

  # ─── Docker / Podman ───
  step "Starting Docker services (Postgres + RustFS)"
  compose_cmd up -d

  echo -n "  Waiting for Postgres... "
  for i in $(seq 1 30); do
    if compose_cmd exec -T postgres pg_isready -U kithwire >/dev/null 2>&1; then break; fi
    [ "$i" -eq 30 ] && fail "Postgres not ready after 30s"
    sleep 1
  done
  echo -e "${GREEN}ready${NC}"

  echo -n "  Waiting for RustFS... "
  for i in $(seq 1 30); do
    if curl -sf "$STORAGE_URL/health/live" >/dev/null 2>&1; then break; fi
    [ "$i" -eq 30 ] && fail "RustFS not ready after 30s"
    sleep 1
  done
  echo -e "${GREEN}ready${NC}"

  # ─── Install ───
  step "Installing dependencies"
  pnpm install --frozen-lockfile 2>/dev/null || pnpm install
  ok "Dependencies installed"

  # ─── DB + RustFS ───
  step "Running database migrations"
  pnpm db:migrate
  ok "Migrations applied"

  step "Setting up RustFS bucket + CORS"
  bash scripts/setup-rustfs.sh

  step "Building shared core and seeding demo data"
  pnpm --filter @kithwire/chat-core build
  pnpm app:create demo Demo
  NODE_ENV=production node --import tsx packages/gateway/src/index.ts &
  PIDS+=($!)
  GATEWAY_STARTED=true
  wait_for_port "$GATEWAY_PORT" "Gateway" 60
  pnpm seed
  pnpm build
  ok "Demo data and packages ready"

  # ─── CocoaPods ───
  if [ "$SKIP_RN" = false ]; then
    step "Checking iOS CocoaPods"
    if [ ! -f examples/react-native/ios/Pods/Manifest.lock ]; then
      (cd examples/react-native/ios && pod install)
      ok "Pods installed"
    else
      ok "Pods already installed"
    fi
  fi

  echo -e "\n${GREEN}━━━ Setup complete ━━━${NC}"

fi  # end SKIP_SETUP


# ═════════════════════════════════════════════════════════════════════════════
# LAUNCH PHASE
# ═════════════════════════════════════════════════════════════════════════════

step "Launching all services"
echo ""
echo -e "  ${BLUE}Gateway${NC}          http://localhost:$GATEWAY_PORT"
echo -e "  ${BLUE}Console${NC}          http://localhost:$GATEWAY_PORT/console (KITHWIRE_OWNER_EMAIL: see docs/console.md)"
[ "$SKIP_WEB" = false ] && echo -e "  ${MAGENTA}Web App${NC}          http://localhost:3000"
[ "$SKIP_RN" = false ]  && echo -e "  ${CYAN}Metro Bundler${NC}    http://localhost:8081"
[ "$SKIP_RN" = false ]  && echo -e "  ${YELLOW}iOS Simulator${NC}    launching after Metro is ready"
echo ""
echo -e "  ${YELLOW}Ctrl+C to stop everything${NC}"
echo ""

# Gateway (REST + WS on :3100 unless PORT says otherwise)
if [ "$GATEWAY_STARTED" = false ]; then
  NODE_ENV=production node --import tsx packages/gateway/src/index.ts &
  PIDS+=($!)
fi
node --import tsx examples/scripts/src/token-backend.ts &
PIDS+=($!)


# Web app (Next.js on :3000)
if [ "$SKIP_WEB" = false ]; then
  pnpm example:web &
  PIDS+=($!)
fi

# React Native Metro bundler (:8081) + iOS simulator
if [ "$SKIP_RN" = false ]; then
  pnpm example:rn &
  PIDS+=($!)

  # Wait for Metro to be ready, then boot the iOS simulator
  (
    echo -e "${CYAN}[ios]${NC} Waiting for Metro bundler..."
    wait_for_port 8081 "Metro" 120
    echo -e "${CYAN}[ios]${NC} Building and launching iOS simulator..."
    pnpm example:rn:ios
  ) &
  PIDS+=($!)
fi

wait
