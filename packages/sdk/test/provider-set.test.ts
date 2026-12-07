/**
 * `provider_set_hash` and `config_hash` against values ERC-8262 registers
 * (this repo cannot edit them): the default config hash, provider 1's
 * single-provider witness, and the testnet config's canonical {1, 2, 3} set
 * that Bootstrap binds for 0x09.
 */

import { Barretenberg } from "@aztec-foundation/bb.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_CONFIG_HASH } from "../src/constants.js";
import {
  DEFAULT_CONFIG_WEIGHTS,
  canonicalProviderSetHash,
  computeConfigHash,
  computeProviderSetHash,
} from "../src/provider-set.js";

const SINGLE_PROVIDER_SET = "0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2";
const TESTNET_CANONICAL_SET = "0x1e31e80def51dadadb4125509d0359354b07c3b09f6ff28f555e0db6ff236f5b";

describe("provider set and config hashes", () => {
  let api: Barretenberg;
  beforeAll(async () => {
    api = await Barretenberg.new();
  });
  afterAll(async () => {
    await api.destroy();
  });

  it("hashes the default weights to the default config hash", async () => {
    expect(await computeConfigHash(api, DEFAULT_CONFIG_WEIGHTS)).toBe(DEFAULT_CONFIG_HASH);
  });

  it("hashes provider 1 at weight 100 to the single-provider witness", async () => {
    expect(await computeProviderSetHash(api, [1], [100])).toBe(SINGLE_PROVIDER_SET);
  });

  it("derives the testnet config's canonical {1, 2, 3} set", async () => {
    expect(
      await canonicalProviderSetHash(api, {
        configHash: DEFAULT_CONFIG_HASH,
        providerIds: [1, 2, 3],
        weights: DEFAULT_CONFIG_WEIGHTS,
      }),
    ).toBe(TESTNET_CANONICAL_SET);
  });

  it("refuses weights that are not the config's", async () => {
    await expect(
      canonicalProviderSetHash(api, {
        configHash: DEFAULT_CONFIG_HASH,
        providerIds: [1, 2, 3],
        weights: [50, 50, 0, 0, 0, 0, 0, 0],
      }),
    ).rejects.toThrow(/not 0x1857/);
  });
});
