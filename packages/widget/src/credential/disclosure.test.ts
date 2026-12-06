import { hexToString, numberToHex } from "viem";
import { describe, expect, it } from "vitest";

import { credentialTypeLabel, declinedNote, isTestnet, submitNotice } from "./disclosure.js";
import { TEST_CREDENTIAL_ATTRIBUTE, isTestCredential } from "./request.js";

/** BN254 scalar field modulus: every circuit input must be below it. */
const FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const HOLDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const notice = (credentialAttribute: bigint, change: { chainId?: number; type?: number } = {}) =>
  submitNotice({
    network: "Base Sepolia",
    chainId: change.chainId ?? 84532,
    issuerHost: "issuer-stg.xochi.fi",
    credential: {
      providerId: 1n,
      submitter: HOLDER,
      credentialType: change.type ?? 1,
      credentialAttribute,
    },
  });

describe("TEST_CREDENTIAL_ATTRIBUTE", () => {
  it("is the field element of ASCII XOCHI_TEST", () => {
    const value = BigInt(TEST_CREDENTIAL_ATTRIBUTE);
    expect(hexToString(numberToHex(value))).toBe("XOCHI_TEST");
    expect(value < FIELD_MODULUS).toBe(true);
    expect(TEST_CREDENTIAL_ATTRIBUTE).toBe("417030391480024482272084");
  });

  it("marks only that attribute as a test credential", () => {
    expect(isTestCredential(BigInt(TEST_CREDENTIAL_ATTRIBUTE))).toBe(true);
    expect(isTestCredential(TEST_CREDENTIAL_ATTRIBUTE)).toBe(true);
    expect(isTestCredential(1n)).toBe(false);
    expect(isTestCredential("0")).toBe(false);
  });
});

describe("submitNotice", () => {
  it("names the chain, permanence, wallet, provider and type, and what is not shared", () => {
    const shown = notice(BigInt(TEST_CREDENTIAL_ATTRIBUTE));
    expect(shown.headline).toBe(
      "Sending this proof creates a public, permanent record on Base Sepolia (testnet).",
    );
    expect(shown.details).toEqual([
      "Public: your wallet 0x7099...79C8, provider 1 (issuer-stg.xochi.fi) and the credential type, basic KYC (type 1).",
      "Test credential: issued to any wallet, with no identity check. It is not KYC.",
      "Not shared: no identity documents, personal details or trades.",
      "It cannot be deleted later. You pay the network fee.",
      "Not now sends nothing. You keep Standard access.",
    ]);
    expect(shown.confirm).toBe("Send proof");
    expect(shown.decline).toBe("Not now");
  });

  it("drops the test line for a credential without the test attribute", () => {
    const shown = notice(1n, { type: 4 });
    expect(shown.details.some((line) => line.startsWith("Test credential"))).toBe(false);
    expect(shown.details[0]).toContain("institutional (type 4)");
  });

  it("labels the chain a testnet only for the testnet chain ids", () => {
    expect(notice(1n, { chainId: 11155111 }).headline).toContain("(testnet)");
    expect(notice(1n, { chainId: 1 }).headline).toBe(
      "Sending this proof creates a public, permanent record on Base Sepolia.",
    );
  });
});

describe("labels", () => {
  it("names the 0x04 credential types", () => {
    expect(credentialTypeLabel(1)).toBe("basic KYC (type 1)");
    expect(credentialTypeLabel(4)).toBe("institutional (type 4)");
    expect(credentialTypeLabel(2)).toBe("type 2");
  });

  it("treats the accepted chains as testnets", () => {
    expect(isTestnet(84532)).toBe(true);
    expect(isTestnet(11155111)).toBe(true);
    expect(isTestnet(8453)).toBe(false);
  });

  it("says nothing was recorded after a decline", () => {
    expect(declinedNote("Base Sepolia")).toBe("Cancelled. Nothing was recorded on Base Sepolia.");
  });
});
