import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: [
      { find: /^@fupanbook\/core$/, replacement: fromRoot("./packages/core/src/index.ts") },
      {
        find: /^@fupanbook\/importers$/,
        replacement: fromRoot("./packages/importers/src/index.ts"),
      },
      { find: /^@fupanbook\/shared\/(.+)$/, replacement: fromRoot("./packages/shared/src/$1.ts") },
      { find: /^@fupanbook\/shared$/, replacement: fromRoot("./packages/shared/src/index.ts") },
      { find: /^@server\/(.+)$/, replacement: fromRoot("./apps/server/src/$1") },
      { find: /^@\/(.+)$/, replacement: fromRoot("./apps/web/src/$1") },
    ],
  },
  test: {
    include: ["packages/*/tests/**/*.test.ts", "apps/*/tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "apps/desktop/**"],
  },
});
