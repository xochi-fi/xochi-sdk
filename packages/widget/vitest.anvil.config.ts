import { fileURLToPath } from "node:url";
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
    // ERC-8262 beside the repo, as `sdk/test/erc8262-local.ts` defaults to:
    // set here because a jsdom suite (resend.anvil.test.tsx) sees that
    // module's `import.meta.url` as a server path, not a file URL.
    env: {
      ERC_8262_PATH:
        process.env.ERC_8262_PATH ?? fileURLToPath(new URL("../../../ERC-8262", import.meta.url)),
    },
  },
});
