import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// ERC-8262 beside the repo, as `sdk/test/erc8262-local.ts` defaults to: set
// here because a jsdom suite (resend.anvil.test.tsx) sees that module's
// `import.meta.url` as a server path, not a file URL.
const erc8262 =
  process.env.ERC_8262_PATH ?? fileURLToPath(new URL("../../../ERC-8262", import.meta.url));

/**
 * The checkout must be the commit CI pins (`.github/actions/erc8262`): another
 * one deploys other contracts, and the suites then fail on an undecoded revert
 * after a 300 s timeout instead of saying why.
 */
function checkPin(): void {
  if (!existsSync(erc8262)) return; // the suites skip (and fail in CI) without it
  const action = readFileSync(
    fileURLToPath(new URL("../../.github/actions/erc8262/action.yml", import.meta.url)),
    "utf8",
  );
  const pin = /ERC_8262_REF:\s*([0-9a-f]{40})/.exec(action)?.[1];
  if (pin === undefined) throw new Error("ERC_8262_REF not found in .github/actions/erc8262");
  let head: string;
  try {
    head = execFileSync("git", ["-C", erc8262, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch (error) {
    throw new Error(`ERC-8262 at ${erc8262} is not a git checkout; CI pins ${pin}`, {
      cause: error,
    });
  }
  if (head !== pin)
    throw new Error(
      `ERC-8262 at ${erc8262} is ${head}; CI pins ${pin}. Check out the pin (and forge build) or set ERC_8262_PATH.`,
    );
}
checkPin();

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.anvil.test.{ts,tsx}"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
    // Barretenberg and anvil are not shared across files.
    fileParallelism: false,
    env: { ERC_8262_PATH: erc8262 },
  },
});
