import { defineConfig } from "vitest/config";

// `npm test`: unit tests. The credential-proof suite (*.anvil.test.ts: anvil,
// ERC-8262 deploy scripts, bb.js) runs only under `npm run test:anvil`, and the
// layout suite (*.browser.test.tsx: Playwright's Chromium) under `npm run test:browser`.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    exclude: ["node_modules/**", "src/**/*.anvil.test.ts", "src/**/*.browser.test.tsx"],
    // No real network in unit tests: src/test/noNetwork.ts says why.
    setupFiles: ["./src/test/noNetwork.ts"],
  },
});
