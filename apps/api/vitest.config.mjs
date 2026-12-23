import { defineConfig } from "vitest/config";

// On Bun, zod's `z` export is undefined unless Vite transforms
// the package (https://github.com/oven-sh/bun/issues/21614).
const server = { deps: { inline: [/zod/] } };

export default defineConfig({
  test: { passWithNoTests: true, exclude: ["dist", "node_modules"], server },
});
