import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const sharedResolve = {
  alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
};

// Pure .test.ts suites run in Node without booting JSDOM or Testing Library;
// component .test.tsx suites run in JSDOM with the Next navigation stand-in.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: sharedResolve,
  test: {
    fsModuleCache: true,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          pool: "threads",
          environment: "node",
          include: ["src/__tests__/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "ui",
          pool: "threads",
          environment: "jsdom",
          include: ["src/__tests__/**/*.test.tsx"],
          setupFiles: ["src/__tests__/setup.ts"],
        },
      },
    ],
  },
});
