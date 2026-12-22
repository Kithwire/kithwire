import { defineConfig } from "vitest/config";

// The app's tsconfig keeps `jsx: "preserve"` for Next; the test transform
// needs a real JSX runtime. Tests live outside `app/` so `next build` and
// `tsc --noEmit` never see them.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: { include: ["test/**/*.test.{ts,tsx}"] },
});
