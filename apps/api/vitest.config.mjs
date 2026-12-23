import { defineConfig } from "vitest/config";

// `test:bun` runs Vitest on Bun, where zod's `z` export is undefined unless Vite transforms
// the package (https://github.com/oven-sh/bun/issues/21614). Node loads it as is.
const server = process.versions.bun ? { deps: { inline: [/zod/] } } : undefined;

export default defineConfig({
  test: { passWithNoTests: true, exclude: ["dist", "node_modules"], server },
});
