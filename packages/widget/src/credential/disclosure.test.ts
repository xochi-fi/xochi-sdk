import { hexToString, numberToHex } from "viem";
import { baseSepolia, base, sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";

import {
  CONFIRM_WINDOW_SECONDS,
  complianceSubmitNotice,
  chainChip,
  proofChoiceLabel,
  signersLabel,
  signersText,
  MAX_PROOF_AGE_SECONDS,
  credentialTypeLabel,
  isTestnet,
  jurisdictionLabel,
  proofSendable,
  submitNotice,
  unsentNote,
} from "./disclosure.js";
import { choiceThreshold } from "./flow.js";
import { TEST_CREDENTIAL_ATTRIBUTE, isTestCredential } from "./request.js";

/** BN254 scalar field modulus: every circuit input must be below it. */
const FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const HOLDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const TEST = BigInt(TEST_CREDENTIAL_ATTRIBUTE);

const NAMES = { "1": "Xochi test issuer", "2": "Test signer B", "3": "Test signer C" };

const notice = (
  credentialAttribute: bigint,
  change: {
    testnet?: boolean;
    type?: number;
    jurisdictionId?: number;
    providerNames?: Record<string, string>;
    renewal?: boolean;
  } = {},
) =>
  submitNotice({
    network: "Base Sepolia",
    testnet: change.testnet ?? true,
    jurisdictionId: change.jurisdictionId ?? 0,
    proofTimestamp: 1_000,
    sendBy: 3_400,
    formatTime: (seconds) => `t${String(seconds)}`,
    providerNames: change.providerNames,
    renewal: change.renewal,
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
    expect(isTestCredential(TEST)).toBe(true);
    expect(isTestCredential(TEST_CREDENTIAL_ATTRIBUTE)).toBe(true);
    expect(isTestCredential(1n)).toBe(false);
    expect(isTestCredential("0")).toBe(false);
  });
});

describe("submitNotice", () => {
  it("keeps to one line and four reveal lines: public, private, filing, permanence", () => {
    const shown = notice(TEST);
    expect(shown.headline).toBe("Publishes a public, permanent record on Base Sepolia testnet.");
    expect(shown.details).toEqual([
      "Public: wallet 0x7099...79C8, Provider 1, type 1 (test: no KYC done), root.",
      "Private: attribute, expiry, documents, trades.",
      "Filed under EU, a label only; counts 24 h.",
      "Permanent: cannot be deleted; costs gas.",
    ]);
    expect(shown.deadline).toBe("send by t3400");
    expect(shown.confirm).toBe("Send proof");
    expect(shown.decline).toBe("Not now");
  });

  it("does not name the issuer's host", () => {
    const text = [notice(TEST).headline, ...notice(TEST).details].join(" ");
    expect(text).not.toMatch(/issuer|https?:|\.fi\b/);
  });

  it("names the configured jurisdiction slot", () => {
    expect(notice(TEST, { jurisdictionId: 3 }).details[2]).toBe(
      "Filed under SG, a label only; counts 24 h.",
    );
  });

  it("labels a credential without the test attribute by its type only", () => {
    expect(notice(1n).details[0]).toContain("type 1 (basic KYC)");
    expect(notice(1n, { type: 4 }).details[0]).toContain("type 4 (institutional)");
    expect(notice(1n).details.join(" ")).not.toContain("no KYC done");
  });

  it("marks the chain a testnet only when told so", () => {
    expect(notice(1n, { testnet: false }).headline).toBe(
      "Publishes a public, permanent record on Base Sepolia.",
    );
  });
});

describe("labels", () => {
  it("uses one phrase for a test credential's type", () => {
    expect(credentialTypeLabel(1, true)).toBe("type 1 (test: no KYC done)");
    expect(credentialTypeLabel(1, false)).toBe("type 1 (basic KYC)");
    expect(credentialTypeLabel(2, false)).toBe("type 2");
  });

  it("names jurisdiction slots from the SDK", () => {
    expect(jurisdictionLabel(0)).toBe("EU");
    expect(jurisdictionLabel(4)).toBe("UAE");
    expect(jurisdictionLabel(9)).toBe("jurisdiction 9");
  });

  it("names the provider from config, with its id", () => {
    expect(notice(TEST, { providerNames: NAMES }).details[0]).toBe(
      "Public: wallet 0x7099...79C8, Xochi test issuer #1, type 1 (test: no KYC done), root.",
    );
  });

  it("says a renewal adds a record and the old one stays", () => {
    expect(notice(TEST, { renewal: true }).headline).toBe(
      "Renews: a new public, permanent record on Base Sepolia testnet; the old one stays.",
    );
  });

  it("takes testnet from viem's chain definition", () => {
    expect(isTestnet(baseSepolia)).toBe(true);
    expect(isTestnet(sepolia)).toBe(true);
    expect(isTestnet(base)).toBe(false);
    expect(isTestnet(undefined)).toBe(false);
  });

  it("says the provider issued a credential but no proof was recorded", () => {
    expect(unsentNote("declined", 1n)).toBe(
      "Cancelled. Provider 1 issued a credential, but no proof was recorded.",
    );
    expect(unsentNote("expired", 1n)).toBe(
      "The proof expired before it was sent. Provider 1 issued a credential, but no proof was recorded. Prove again.",
    );
    expect(unsentNote("declined", 1n, NAMES)).toBe(
      "Cancelled. Xochi test issuer issued a credential, but no proof was recorded.",
    );
  });
});

describe("chainChip", () => {
  it("names a testnet as such, and the chain alone at 360 px", () => {
    expect(chainChip({ network: "Base Sepolia", testnet: true })).toEqual({
      wide: "Base Sepolia testnet",
      narrow: "Base Sepolia",
    });
    expect(chainChip({ network: "Base", testnet: false })).toEqual({
      wide: "Base",
      narrow: "Base",
    });
  });
});

describe("proofSendable", () => {
  it("leaves the Oracle's MAX_PROOF_AGE margin for the wallet", () => {
    expect(MAX_PROOF_AGE_SECONDS - CONFIRM_WINDOW_SECONDS).toBe(20 * 60);
  });

  it("refuses a proof past the confirm window or dated ahead of the chain", () => {
    expect(proofSendable(1_000, 1_000)).toBe(true);
    expect(proofSendable(1_000, 1_000 + CONFIRM_WINDOW_SECONDS)).toBe(true);
    expect(proofSendable(1_000, 1_001 + CONFIRM_WINDOW_SECONDS)).toBe(false);
    expect(proofSendable(1_000, 999)).toBe(false);
  });
});

describe("0x09 copy", () => {
  it("names the signing providers and N", () => {
    expect(signersLabel([1n, 2n], 3)).toBe("Providers 1, 2 (2 of 3)");
    expect(signersLabel([3n], 3)).toBe("Provider 3 (1 of 3)");
    expect(signersLabel([1n, 2n], 3, NAMES)).toBe("Xochi test issuer, Test signer B (2 of 3)");
    // A provider left unnamed falls back to its id.
    expect(signersText([1n, 3n], { "1": "Xochi test issuer" })).toBe(
      "Xochi test issuer, Provider 3",
    );
  });

  it("labels the proof choice by M of N, fixed across jurisdictions", () => {
    expect(proofChoiceLabel(4, 2, 3)).toBe("Credential");
    expect(proofChoiceLabel(9, 2, 3)).toBe("Compliance 2 of 3");
    // EU's floor is 1, US's 2: the offered set names the highest.
    expect(choiceThreshold([0, 1])).toBe(2);
    expect(choiceThreshold([0, 2])).toBe(1);
  });

  it("reveals the wallet, the signers and the claim before sending", () => {
    const notice = complianceSubmitNotice({
      network: "Base Sepolia",
      testnet: true,
      jurisdictionId: 1,
      proofTimestamp: 100,
      sendBy: 200,
      formatTime: (seconds) => `t${String(seconds)}`,
      submitter: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
      signers: [1n, 2n],
      thresholdM: 2,
      providerCount: 3,
    });
    expect(notice.headline).toBe("Publishes a public, permanent record on Base Sepolia testnet.");
    expect(notice.details).toEqual([
      "Public: wallet 0x14dC...9955, Providers 1, 2; test signals, no screening done.",
      "Private: scores, documents, trades.",
      // Not "a label only": 0x09 proves risk under the threshold.
      "Risk under the US threshold, signed by 2 of 3; counts 24 h.",
      "Permanent: cannot be deleted; costs gas.",
    ]);
    // One pair of parentheses at most per line.
    for (const line of notice.details) expect(line).not.toMatch(/\)[^(]*\(/);
    expect(notice.details.join(" ")).not.toContain("label only");
    expect(notice.deadline).toBe("send by t200");
    const named = complianceSubmitNotice({
      network: "Ethereum Sepolia",
      testnet: true,
      jurisdictionId: 1,
      proofTimestamp: 100,
      sendBy: 200,
      formatTime: (seconds) => `t${String(seconds)}`,
      submitter: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
      signers: [1n, 2n],
      thresholdM: 2,
      providerCount: 3,
      providerNames: NAMES,
      renewal: true,
    });
    expect(named.headline).toBe(
      "Renews: a new public, permanent record on Ethereum Sepolia testnet; the old one stays.",
    );
    expect(named.details[0]).toBe(
      "Public: wallet 0x14dC...9955, Xochi test issuer, Test signer B; test signals, no screening done.",
    );
  });

  it("says who signed when nothing was sent", () => {
    expect(unsentNote("declined", { signers: [1n, 2n] })).toBe(
      "Cancelled. Providers 1, 2 signed, but no proof was recorded.",
    );
    expect(unsentNote("expired", { signers: [2n] })).toBe(
      "The proof expired before it was sent. Provider 2 signed, but no proof was recorded. Prove again.",
    );
    expect(unsentNote("declined", { signers: [2n, 3n] }, NAMES)).toBe(
      "Cancelled. Test signer B, Test signer C signed, but no proof was recorded.",
    );
  });
});
