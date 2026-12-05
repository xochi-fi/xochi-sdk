import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules/**", "test/**/*.anvil.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // Barretenberg is not concurrency-safe.
    fileParallelism: false,
  },
});
