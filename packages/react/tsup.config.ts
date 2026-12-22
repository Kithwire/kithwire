import { defineConfig } from "tsup";
import { readFile, writeFile } from "node:fs/promises";
const shared = {
  format: ["esm", "cjs"] as ("esm" | "cjs")[],
  dts: true,
  sourcemap: true,
  splitting: false,
  treeshake: false,
  external: ["react", "react-dom"],
};
export default defineConfig([
  {
    ...shared,
    entry: ["src/index.ts"],
    clean: false,
    banner: { js: '"use client";' },
    onSuccess: async () => {
      const theme = await readFile("src/styles/theme.css", "utf8");
      const components = await readFile("src/styles/components.css", "utf8");
      await writeFile(
        "dist/styles.css",
        theme.replace('@import "./components.css";', components),
      );
    },
  },
  { ...shared, entry: ["src/utils.ts"], clean: false },
]);
