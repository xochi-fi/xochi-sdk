import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["test/**/*.anvil.test.ts"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
    // Barretenberg, anvil, SoftHSM and the daemons are not shared across files.
    fileParallelism: false,
  },
});
