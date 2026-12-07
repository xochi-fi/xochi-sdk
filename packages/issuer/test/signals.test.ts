/**
 * The 0x09 provider set: derived from the deployment's config (expansion and
 * weights), checked against a schema-2 deployment's bound sets.
 */

import { Barretenberg } from "@aztec-foundation/bb.js";
import { DEFAULT_CONFIG_WEIGHTS } from "@xochi/sdk";
import { getDeployment, type Deployment } from "@xochi/sdk/deployments";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolveSignalProviderSet } from "../src/signals.ts";

const CANONICAL = "0x1e31e80def51dadadb4125509d0359354b07c3b09f6ff28f555e0db6ff236f5b";
const SINGLE = "0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2";

const schema2 = (hashes: `0x${string}`[]): Deployment => {
  const published = getDeployment(84532);
  return {
    ...published,
    schemaVersion: 2,
    providerConfig: {
      ...published.providerConfig,
      providerSetHashes: hashes.map((hash, i) => ({ hash, label: `set-${String(i)}` })),
    },
  };
};

describe("resolveSignalProviderSet", () => {
  let api: Barretenberg;
  beforeAll(async () => {
    api = await Barretenberg.new();
  });
  afterAll(async () => {
    await api.destroy();
  });

  it("derives the testnet config's {1, 2, 3} set from a schema-1 deployment", async () => {
    const published = getDeployment(84532);
    const { providerSetHashes: _, ...providerConfig } = published.providerConfig;
    const schema1: Deployment = { ...published, schemaVersion: 1, providerConfig };
    expect(await resolveSignalProviderSet(api, schema1, DEFAULT_CONFIG_WEIGHTS)).toBe(CANONICAL);
  });

  it("finds it bound on the published (schema-2) deployment", async () => {
    expect(await resolveSignalProviderSet(api, getDeployment(84532), DEFAULT_CONFIG_WEIGHTS)).toBe(
      CANONICAL,
    );
  });

  it("accepts a schema-2 deployment that binds it, and refuses one that does not", async () => {
    expect(
      await resolveSignalProviderSet(api, schema2([SINGLE, CANONICAL]), DEFAULT_CONFIG_WEIGHTS),
    ).toBe(CANONICAL);
    await expect(
      resolveSignalProviderSet(api, schema2([SINGLE]), DEFAULT_CONFIG_WEIGHTS),
    ).rejects.toThrow(/does not bind provider set 0x1e31/);
  });

  it("refuses weights that are not the config's", async () => {
    await expect(
      resolveSignalProviderSet(api, getDeployment(84532), [50, 50, 0, 0, 0, 0, 0, 0]),
    ).rejects.toThrow(/weights hash to config/);
  });
});
