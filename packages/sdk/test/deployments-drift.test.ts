/**
 * The vendored address files (src/deployments.published.ts, written by
 * scripts/sync-deployments.mjs) against ERC-8262's `deployments/<chainId>.json`
 * at the checked-out commit, the side this repo cannot edit: a chain ERC-8262
 * has published must be vendored value for value (deep equality with the
 * parsed file: the vendored copy is a prettier-formatted TypeScript literal, so
 * its bytes differ by design), and an unpublished one must stay null. Base
 * (8453) stays null until the audited mainnet deploy.
 *
 * Fails in CI when the checkout is missing; skips locally.
 */

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { parseDeployment } from "../src/deployments.js";
import { PUBLISHED_DEPLOYMENTS } from "../src/deployments.published.js";

const ERC_8262 =
  process.env.ERC_8262_PATH ??
  resolve(new URL(".", import.meta.url).pathname, "../../../../ERC-8262");
const available = existsSync(join(ERC_8262, "src/ERC8262Oracle.sol"));
if (!available && process.env.CI) {
  throw new Error(`ERC-8262 checkout missing at ${ERC_8262}; CI must run the drift tests`);
}

describe.skipIf(!available)("vendored deployments match ERC-8262", () => {
  it.each([84532, 11155111] as const)("chain %i", (chainId) => {
    const path = join(ERC_8262, `deployments/${String(chainId)}.json`);
    const vendored = PUBLISHED_DEPLOYMENTS[chainId];
    if (!existsSync(path)) {
      expect(vendored).toBeNull();
      return;
    }
    const published: unknown = JSON.parse(readFileSync(path, "utf8"));
    expect(vendored).toEqual(published);
    expect(parseDeployment(vendored, chainId).chainId).toBe(chainId);
  });

  it("keeps Base mainnet unpublished", () => {
    expect(PUBLISHED_DEPLOYMENTS[8453]).toBeNull();
  });
});
