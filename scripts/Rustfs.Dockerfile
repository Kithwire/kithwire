# BEGIN GENERATED RUSTFS CONTAINER PINS
# Regenerate with node scripts/rustfs-container-pins.mjs --write.
ARG RUSTFS_NODE_IMAGE=node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1
ARG RUSTFS_IMAGE=rustfs/rustfs:1.1.0@sha256:2b7ab5b97481d4670de29826b09999ec809ad94e1825cec39642023477742620
# END GENERATED RUSTFS CONTAINER PINS

FROM ${RUSTFS_NODE_IMAGE} AS initializer-build
RUN npm install --global pnpm@9.15.4
WORKDIR /workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY packages/core/package.json ./packages/core/package.json
COPY packages/gateway/package.json ./packages/gateway/package.json
RUN pnpm --filter @kithwire/gateway... install --frozen-lockfile
COPY scripts/setup-rustfs.mjs scripts/rustfs-*.mjs scripts/service-readiness.mjs ./scripts/
RUN pnpm --filter @kithwire/gateway exec esbuild ../../scripts/setup-rustfs.mjs --bundle --platform=node --target=node24 --format=esm --banner:js='import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' --outfile=/rustfs-init.mjs

FROM ${RUSTFS_NODE_IMAGE} AS initializer
WORKDIR /app
COPY --from=initializer-build /rustfs-init.mjs ./rustfs-init.mjs
USER node
ENTRYPOINT ["node", "rustfs-init.mjs"]

FROM ${RUSTFS_IMAGE} AS server
HEALTHCHECK --interval=2s --timeout=3s --start-period=10s --retries=30 \
  CMD curl -fsS http://127.0.0.1:9000/health/ready >/dev/null || exit 1
