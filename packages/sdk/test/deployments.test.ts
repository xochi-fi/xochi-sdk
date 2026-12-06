/* eslint-disable @typescript-eslint/no-explicit-any -- fixture mutation */
/**
 * ERC-8262 address-file loader. The fixtures are `deployments/<chainId>.json`
 * files written by ERC-8262's own RecordDeployment.s.sol (after Deploy.s.sol
 * and Bootstrap.s.sol) against an anvil running as each chain
 * (test/erc8262-local.ts), so they carry the scripts' real encoding; their
 * addresses are local, not testnet deployments.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

import {
  DEPLOYMENT_CHAIN_IDS,
  DeploymentNotPublishedError,
  deploymentProvider,
  getDeployment,
  parseDeployment,
} from "../src/deployments.js";

function fixture(chainId: number): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      new URL(`./fixtures/erc8262-deployment-${String(chainId)}.anvil.json`, import.meta.url),
      "utf8",
    ),
  ) as Record<string, unknown>;
}

function mutate(chainId: number, edit: (json: any) => void): unknown {
  const json = fixture(chainId) as any;
  edit(json);
  return json;
}

describe("parseDeployment", () => {
  it.each([DEPLOYMENT_CHAIN_IDS.BASE_SEPOLIA, DEPLOYMENT_CHAIN_IDS.ETHEREUM_SEPOLIA])(
    "parses the script-written file for chain %i",
    (chainId) => {
      const deployment = parseDeployment(fixture(chainId), chainId);
      expect(deployment.chainId).toBe(chainId);
      expect(deployment.contracts.ERC8262Oracle).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(deployment.providers.map((provider) => provider.id)).toEqual([1, 2, 3]);
      expect(deploymentProvider(deployment, 2).publisher).toBe(deployment.providers[1]?.publisher);
      expect(() => deploymentProvider(deployment, 9)).toThrow(/provider 9 is not registered/);
    },
  );

  it("refuses a file for another chain", () => {
    expect(() => parseDeployment(fixture(84532), 11155111)).toThrow(
      /deployment file is for chain 84532, expected 11155111/,
    );
  });

  it("reads schema 2 with its provider-set hashes, and schema 1 without", () => {
    const sets = [`0x${"14".repeat(32)}`, `0x${"1e".repeat(32)}`];
    const json = mutate(84532, (j: any) => {
      j.schemaVersion = 2;
      j.providerConfig.providerSetHashes = sets;
    });
    expect(parseDeployment(json, 84532).providerConfig.providerSetHashes).toEqual(sets);
    expect(
      parseDeployment(
        mutate(84532, () => undefined),
        84532,
      ).providerConfig,
    ).not.toHaveProperty("providerSetHashes");
  });

  it("accepts a gitCommit recorded from a dirty tree", () => {
    const json = mutate(84532, (j: any) => (j.gitCommit += "-dirty"));
    expect(parseDeployment(json, 84532).gitCommit).toMatch(/^[0-9a-f]{40}-dirty$/);
  });

  it.each([1, 8453, 137])("refuses chain %i, outside the supported set", (chainId) => {
    const json = mutate(84532, (j: any) => (j.chainId = chainId));
    expect(() => parseDeployment(json, chainId)).toThrow(
      new RegExp(`chain ${String(chainId)} is not a supported ERC-8262 deployment chain`),
    );
    expect(() => parseDeployment(json, 84532)).toThrow(
      /chainId: expected one of 84532, 11155111, 31337/,
    );
  });

  it.each([
    ["an unknown schema version", (j: any) => (j.schemaVersion = 3), /schemaVersion/],
    [
      "schema 2 without providerSetHashes",
      (j: any) => (j.schemaVersion = 2),
      /providerSetHashes: present in schema version 2/,
    ],
    [
      "schema 1 with providerSetHashes",
      (j: any) => (j.providerConfig.providerSetHashes = []),
      /providerSetHashes: present in schema version 2/,
    ],
    [
      "an uppercase provider-set hash",
      (j: any) => {
        j.schemaVersion = 2;
        j.providerConfig.providerSetHashes = [`0x${"AB".repeat(32)}`];
      },
      /providerSetHashes/,
    ],
    [
      "a mis-cased address",
      (j: any) => (j.contracts.ERC8262Oracle = j.contracts.ERC8262Oracle.toLowerCase()),
      /ERC8262Oracle: expected an EIP-55/,
    ],
    [
      "a zero Oracle",
      (j: any) => (j.contracts.ERC8262Oracle = "0x0000000000000000000000000000000000000000"),
      /non-zero/,
    ],
    [
      "an uppercase bytes32",
      (j: any) =>
        (j.providerConfig.configHash = j.providerConfig.configHash
          .toUpperCase()
          .replace("0X", "0x")),
      /configHash/,
    ],
    ["an unknown field", (j: any) => (j.extra = 1), /extra|unrecognized/i],
    [
      "the pre-RecordDeployment deployBlock field",
      (j: any) => {
        j.deployBlock = j.recordedAtBlock;
        delete j.recordedAtBlock;
      },
      /recordedAtBlock/,
    ],
    ["a short gitCommit", (j: any) => (j.gitCommit = "abc1234"), /gitCommit/],
    ["a gitCommit with another suffix", (j: any) => (j.gitCommit += "-wip"), /gitCommit/],
    [
      "a missing verifier",
      (j: any) => delete j.contracts.proofTypeVerifiers.ATTESTATION,
      /ATTESTATION/,
    ],
    [
      "an unconfigured provider",
      (j: any) => (j.providers[0].id = 9),
      /provider 9 is not in providerConfig/,
    ],
    ["a duplicated provider", (j: any) => (j.providers[1].id = 1), /listed twice/],
  ])("refuses %s", (_label, edit, message) => {
    expect(() => parseDeployment(mutate(84532, edit), 84532)).toThrow(message);
  });
});

describe("getDeployment", () => {
  it.each([
    [84532, "base-sepolia"],
    [11155111, "sepolia"],
  ])("returns the published erc8262-testnet-v1 file for %i", (chainId, network) => {
    const deployment = getDeployment(chainId);
    expect(deployment.chainId).toBe(chainId);
    expect(deployment.network).toBe(network);
    expect(deployment.contracts.ERC8262Oracle).toBe("0xC07a6Cb873135474674c3eFb4769573583558386");
  });

  it("throws until ERC-8262 publishes a chain's file; Base mainnet stays unpublished", () => {
    for (const chainId of [8453, 1, 31337]) {
      expect(() => getDeployment(chainId)).toThrow(DeploymentNotPublishedError);
    }
  });
});
