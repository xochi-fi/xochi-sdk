import { defineConfig } from "vitest/config";

// `npm run test:browser`: layout checks in Playwright's Chromium against the
// shipped stylesheet (*.browser.test.tsx), kept out of the jsdom unit run.
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.browser.test.tsx"],
    testTimeout: 60_000,
  },
});
