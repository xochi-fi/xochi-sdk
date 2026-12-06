/**
 * The 0x09 wire contract and the widget's checks on an issuer's answer,
 * against a `deployments/84532.json` written by ERC-8262's own scripts.
 */

import { readFileSync } from "node:fs";
import { parseDeployment } from "@xochi/sdk/deployments";
import { describe, expect, it } from "vitest";

import { checkComplianceSignals, multiProviderFloor, multiSignedSlots } from "./flow.js";
import {
  ComplianceSignalsRequestSchema,
  ComplianceSignalsResponseSchema,
  complianceSignalsRequestMessage,
  credentialRequestMessage,
  type ComplianceSignalsResponse,
} from "./request.js";

const DEPLOYMENT = parseDeployment(
  JSON.parse(
    readFileSync(
      new URL("../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json", import.meta.url),
      "utf8",
    ),
  ) as unknown,
  84532,
);
const HOLDER = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955";
const hex = (bytes: number, byte: string) => `0x${byte.repeat(bytes)}` as `0x${string}`;

const registered = (id: number) => {
  const provider = DEPLOYMENT.providers.find((entry) => entry.id === id);
  if (provider === undefined) throw new Error(`fixture has no provider ${String(id)}`);
  return provider.signerPubkeyHash;
};

const slot = (providerId: number, slotIndex: number) => ({
  providerId: String(providerId),
  slotIndex,
  signals: [10, 0, 0, 0, 0, 0, 0, 0],
  weights: [100, 0, 0, 0, 0, 0, 0, 0],
  pubkeyX: hex(32, "11"),
  pubkeyY: hex(32, "22"),
  signature: hex(64, "33"),
  signerPubkeyHash: registered(providerId),
});

const answer = (change: Partial<ComplianceSignalsResponse> = {}): ComplianceSignalsResponse =>
  ComplianceSignalsResponseSchema.parse({
    submitter: HOLDER,
    jurisdictionId: 1,
    thresholdM: 2,
    providerCount: 3,
    providerSetHash: hex(32, "0a"),
    configHash: DEPLOYMENT.providerConfig.configHash,
    timestamp: "1765000000",
    slots: [slot(2, 1), slot(1, 0)],
    ...change,
  });

const expected = { deployment: DEPLOYMENT, holder: HOLDER, jurisdictionId: 1 } as const;

describe("compliance signals request", () => {
  const unsigned = {
    issuer: "https://issuer.example",
    chainId: 84532,
    oracle: DEPLOYMENT.contracts.ERC8262Oracle,
    holder: HOLDER,
    jurisdictionId: 1,
    nonce: hex(32, "ab"),
    issuedAt: 1_765_000_000,
  } as const;

  it("signs a message no credential request shares", () => {
    const message = complianceSignalsRequestMessage(unsigned);
    expect(message.split("\n")[0]).toBe("Xochi compliance signals request");
    expect(message).toContain("Jurisdiction: 1");
    expect(message).not.toBe(credentialRequestMessage(unsigned));
  });

  it("refuses a request without a jurisdiction or with extra fields", () => {
    const { jurisdictionId: _omit, ...missing } = unsigned;
    expect(
      ComplianceSignalsRequestSchema.safeParse({ ...missing, signature: "0x12" }).success,
    ).toBe(false);
    expect(
      ComplianceSignalsRequestSchema.safeParse({ ...unsigned, signature: "0x12", extra: 1 })
        .success,
    ).toBe(false);
  });
});

describe("checkComplianceSignals", () => {
  it("orders the slots and names the signers", () => {
    const checked = checkComplianceSignals(answer(), expected);
    expect(checked.slots.map((entry) => entry.slotIndex)).toEqual([0, 1]);
    expect(checked.signers).toEqual([1n, 2n]);
  });

  it.each([
    [
      "another holder",
      answer({ submitter: DEPLOYMENT.contracts.ERC8262Oracle }),
      /another address/,
    ],
    ["another jurisdiction", answer({ jurisdictionId: 0 }), /another jurisdiction/],
    ["M under the jurisdiction floor", answer({ thresholdM: 1 }), /fewer providers/],
    ["fewer slots than M", answer({ slots: [slot(1, 0)] }), /fewer signed slots/],
    [
      "a key the deployment does not register",
      answer({ slots: [slot(1, 0), { ...slot(2, 1), signerPubkeyHash: hex(32, "0b") }] }),
      /Provider 2/,
    ],
    ["a provider twice", answer({ slots: [slot(1, 0), slot(1, 1)] }), /twice/],
    ["another config", answer({ configHash: hex(32, "0c") }), /another provider config/],
  ])("refuses %s", (_, given, message) => {
    expect(() => checkComplianceSignals(given, expected)).toThrow(message);
  });

  it("holds the provider set to a schema-2 deployment's bound sets", () => {
    const schema2 = (hashes: `0x${string}`[]) => ({
      ...expected,
      deployment: {
        ...DEPLOYMENT,
        schemaVersion: 2 as const,
        providerConfig: {
          ...DEPLOYMENT.providerConfig,
          providerSetHashes: hashes.map((hash) => ({ hash, label: "set" })),
        },
      },
    });
    expect(() => checkComplianceSignals(answer(), schema2([hex(32, "0a")]))).not.toThrow();
    expect(() => checkComplianceSignals(answer(), schema2([hex(32, "0d")]))).toThrow(
      /provider set the Oracle does not accept/,
    );
  });

  it("puts each slot at its index, null elsewhere", () => {
    const slots = multiSignedSlots(checkComplianceSignals(answer(), expected));
    expect(slots).toHaveLength(5);
    expect(slots.map((entry) => entry === null)).toEqual([false, false, true, true, true]);
    expect(slots[0]?.signature).toHaveLength(64);
  });

  it("reads the jurisdiction floor the Oracle enforces", () => {
    expect([0, 1, 2, 3, 4].map(multiProviderFloor)).toEqual([1, 2, 1, 2, 2]);
  });
});
