# The Node every stage builds and runs on: .nvmrc's exact version, which is
# the one CI tests with, at the manifest digest scripts/rustfs-versions.env
# records. A floating tag (node:24-alpine) ran a Node no test had run.
# Regenerate with `node scripts/gateway-image-pin.mjs --write` after changing
# either; CI fails on drift (scripts/test/gateway-image-pin.test.mjs).
ARG NODE_IMAGE=node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1

FROM ${NODE_IMAGE} AS build
RUN npm install --global pnpm@9.15.4
WORKDIR /workspace
COPY . .
RUN pnpm --filter @kithwire/gateway... install --frozen-lockfile
RUN pnpm --filter @kithwire/chat-core build && pnpm --filter @kithwire/gateway build
# The operator commands (`kithwire`, below), bundled like the gateway itself:
# migrations, the gateway's Postgres role, Applications, API keys and Operator
# set-password links, and webhook secrets' sealing keys.
RUN pnpm --filter @kithwire/gateway exec tsup \
  scripts/migrate.ts scripts/gateway-role.ts scripts/app-create.ts scripts/apikey-create.ts scripts/operator-reset-password.ts scripts/webhook-secrets.ts \
  --format esm --out-dir command-build
# The isolated linker, for this step only: under the workspace's hoisted linker
# `pnpm deploy` ignores pnpm-lock.yaml and resolves every range again, so the
# image ran dependency versions no test ran (and stopped starting once that
# picked an @effect/platform-node-shared newer than the pinned effect).
# --no-optional leaves out what the gateway never loads: platform binaries of
# build tools and the optional peers Better Auth shares with the Console
# (Next, Vitest).
RUN pnpm --config.node-linker=isolated --filter @kithwire/gateway deploy --prod --no-optional /runtime
# The build fails if the runtime tree holds anything pnpm-lock.yaml does not pin.
RUN node scripts/deployed-lockfile.mjs --check pnpm-lock.yaml /runtime/node_modules/.pnpm/lock.yaml

# The Console's static export (packages/console/out), served by the gateway at
# /console. Built apart from the gateway so neither waits for the other.
FROM ${NODE_IMAGE} AS console
RUN npm install --global pnpm@9.15.4
WORKDIR /workspace
COPY . .
RUN pnpm --filter @kithwire/console... install --frozen-lockfile
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @kithwire/console... build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
# The V8 heap may grow to 75 % of the container's memory limit (1.5 GB of
# 2 GB) instead of Node's default of about half; the rest is for buffers,
# sockets and native memory. Without a memory limit it is 75 % of the host's
# memory. Override NODE_OPTIONS to set another limit.
ENV NODE_OPTIONS=--max-old-space-size-percentage=75
WORKDIR /app
COPY --from=build --chown=node:node /runtime/ ./
# `kithwire <command>`: what `pnpm db:migrate`, `db:gateway-role`, `app:create`,
# `apikey:create` and `operator:reset-password` are in a checkout, for an
# operator who has only the image (docs/operations.md). migrate.js reads ../sql, which is /app/sql.
COPY --from=build --chown=node:node /workspace/packages/gateway/command-build/ ./scripts/
COPY --from=build --chmod=755 /workspace/packages/gateway/scripts/kithwire /usr/local/bin/kithwire
# The gateway package is /app, so its default CONSOLE_DIR (../console/out, the
# workspace's packages/console/out) is /console/out here.
COPY --from=console --chown=node:node /workspace/packages/console/out /console/out
USER node
# HTTP_LISTEN_BACKLOG defaults to 4096. Configure net.core.somaxconn and
# net.ipv4.tcp_max_syn_backlog >= 4096 in the runtime network namespace; an
# image cannot raise those kernel limits (see docs/operations.md).
EXPOSE 3100
# Liveness (/health), deliberately not readiness (/ready). What acts on a
# container's health status restarts it (Swarm, autoheal sidecars), and a
# restart cures nothing /ready reports: during a Postgres outage it would
# close every WebSocket, and the replacement could not start until Postgres
# returned (startup needs its LISTEN sessions). /ready is for what routes
# traffic: a load balancer's check, a Kubernetes readinessProbe, or a Compose
# `depends_on` that overrides this healthcheck (docs/operations.md).
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3100) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/index.js"]
