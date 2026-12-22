#!/usr/bin/env bash
set -euo pipefail
pnpm --filter @kithwire/chat-core build
pnpm db:migrate
pnpm app:create demo Demo
node scripts/ci-seed.mjs
