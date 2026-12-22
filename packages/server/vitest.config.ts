import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    fsModuleCache: true,
    projects: [
      {
        test: {
          name: "unit",
          pool: "threads",
          include: ["src/__tests__/**/*.test.ts", "test/*.test.ts"],
        },
      },
      {
        test: {
          name: "integration",
          // test/integration starts the real gateway over a database of its own.
          include: ["test/integration/**/*.test.ts"],
        },
      },
    ],
  },
});
