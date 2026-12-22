import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    pool: "threads",
    fsModuleCache: true,
    alias: {
      "react-native": path.resolve(
        __dirname,
        "src/__tests__/__mocks__/react-native.ts",
      ),
    },
  },
});
