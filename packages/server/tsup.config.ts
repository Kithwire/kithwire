import { defineConfig } from "tsup";

export default defineConfig({
  // One entry per export path of package.json: `index` is `@kithwire/server`,
  // `webhooks` is `@kithwire/server/webhooks`.
  entry: { index: "src/index.ts", webhooks: "src/webhooks.ts" },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: true,
});
