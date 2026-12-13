import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // One file at a time: the fork test shares one anvil and one bundler.
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
