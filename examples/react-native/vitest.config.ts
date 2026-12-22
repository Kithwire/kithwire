import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";

const seedPublicPath = path.resolve(__dirname, "../seed-public.json");
const missingSeedFallback = {
  name: "missing-seed-public-fallback",
  resolveId(source: string, importer?: string) {
    if (
      importer &&
      source.endsWith("seed-public.json") &&
      !existsSync(seedPublicPath)
    ) {
      return seedPublicPath;
    }
    return null;
  },
  load(id: string) {
    if (id === seedPublicPath && !existsSync(seedPublicPath)) {
      return "export default {};";
    }
    return null;
  },
};

// The sample renderers import `react-native`, which has no Node build. Reuse
// the SDK's element-factory mock so react-test-renderer can mount them, and
// point `@kithwire/chat-react-native` at its TypeScript source (the package has
// no build step by design).
export default defineConfig({
  plugins: [missingSeedFallback],
  test: {
    pool: "threads",
    alias: {
      "react-native": path.resolve(
        __dirname,
        "../../packages/react-native/src/__tests__/__mocks__/react-native.ts",
      ),
      "@kithwire/chat-react-native": path.resolve(
        __dirname,
        "../../packages/react-native/src/index.ts",
      ),
    },
  },
});
