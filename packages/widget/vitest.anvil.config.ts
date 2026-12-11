import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.anvil.test.{ts,tsx}"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
    // Barretenberg and anvil are not shared across files.
    fileParallelism: false,
  },
});
