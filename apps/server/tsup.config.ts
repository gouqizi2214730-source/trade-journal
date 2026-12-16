import { defineConfig } from "tsup";
import path from "node:path";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["cjs"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  splitting: false,
  bundle: true,
  external: ["better-sqlite3"],
  noExternal: [/^(?!better-sqlite3(?:\/|$))/],
  outExtension: () => ({ js: ".cjs" }),
  esbuildOptions(options) {
    options.external = ["better-sqlite3"];
    options.alias = {
      "@server": path.resolve(process.cwd(), "src"),
    };
  },
});
