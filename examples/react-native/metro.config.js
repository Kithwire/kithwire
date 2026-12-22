const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const path = require("node:path");

/**
 * Monorepo-aware Metro config.
 *
 * Kithwire is a pnpm workspace with `node-linker=hoisted`, which means:
 *
 *   1. Metro must watch the repo root (not just this app) so changes to
 *      `@kithwire/chat-react-native` source rebuild immediately.
 *   2. The hoisted `node_modules/` at the repo root is where React,
 *      react-native, and transitive deps actually live — we have to tell
 *      Metro to look there as well as the app's own `node_modules/`.
 *   3. Hierarchical lookup must be OFF. Otherwise Metro will walk up the
 *      tree and can resolve the same package from two different paths,
 *      causing the infamous "Invariant Violation: tried to register two
 *      views with the same name" error.
 *
 * If you see "Unable to resolve module ..." after a fresh install, run
 * `pnpm install` at the repo root and then restart Metro with
 * `pnpm start --reset-cache`.
 */
const monorepoRoot = path.resolve(__dirname, "../..");
const projectRoot = __dirname;

const config = {
  projectRoot,
  watchFolders: [monorepoRoot],
  resolver: {
    nodeModulesPaths: [
      path.resolve(projectRoot, "node_modules"),
      path.resolve(monorepoRoot, "node_modules"),
    ],
    disableHierarchicalLookup: true,
  },
};

module.exports = mergeConfig(getDefaultConfig(projectRoot), config);
