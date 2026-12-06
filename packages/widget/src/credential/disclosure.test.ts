import { hexToString, numberToHex } from "viem";
import { baseSepolia, base, sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";

import {
  CONFIRM_WINDOW_SECONDS,
  complianceSubmitNotice,
  credentialTags,
  proofChoiceLabel,
  signersLabel,
  MAX_PROOF_AGE_SECONDS,
  credentialTypeLabel,
  isTestnet,
  jurisdictionLabel,
  proofSendable,
  submitNotice,
  unsentNote,
} from "./disclosure.js";
import { TEST_CREDENTIAL_ATTRIBUTE, isTestCredential } from "./request.js";

/** BN254 scalar field modulus: every circuit input must be below it. */
const FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const HOLDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const TEST = BigInt(TEST_CREDENTIAL_ATTRIBUTE);

const notice = (
  credentialAttribute: bigint,
  change: { testnet?: boolean; type?: number; jurisdictionId?: number } = {},
) =>
  submitNotice({
    network: "Base Sepolia",
    testnet: change.testnet ?? true,
    jurisdictionId: change.jurisdictionId ?? 0,
    proofTimestamp: 1_000,
    sendBy: 3_400,
    formatTime: (seconds) => `t${String(seconds)}`,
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
  it("keeps to one line, with everything else in the details", () => {
    const shown = notice(TEST);
    expect(shown.headline).toBe(
      "Sending this proof creates a public, permanent record on Base Sepolia (testnet).",
    );
    expect(shown.details).toEqual([
      "Public: your wallet 0x7099...79C8, provider 1 and the credential type (type 1, recorded as basic KYC; no KYC was done).",
      "Filed under EU, a label only: no EU rules are checked.",
      "Dated t1000; counts for 24 h once recorded.",
      "The credential root ties your wallet to when provider 1 published it.",
      "Not shared: no identity documents, personal details or trades.",
      "It cannot be deleted. You pay the network fee.",
      "Not now: no proof is recorded and you keep Standard access.",
    ]);
    expect(shown.deadline).toBe("Send by t3400");
    expect(shown.confirm).toBe("Send proof");
    expect(shown.decline).toBe("Not now");
  });

  it("does not name the issuer's host", () => {
    const text = [notice(TEST).headline, ...notice(TEST).details].join(" ");
    expect(text).not.toMatch(/issuer|https?:|\.fi\b/);
  });

  it("names the configured jurisdiction slot", () => {
    expect(notice(TEST, { jurisdictionId: 3 }).details[1]).toBe(
      "Filed under SG, a label only: no SG rules are checked.",
    );
  });

  it("labels a credential without the test attribute by its type only", () => {
    expect(notice(1n).details[0]).toContain("(type 1, basic KYC)");
    expect(notice(1n, { type: 4 }).details[0]).toContain("(type 4, institutional)");
    expect(notice(1n).details.join(" ")).not.toContain("no KYC was done");
  });

  it("marks the chain a testnet only when told so", () => {
    expect(notice(1n, { testnet: false }).headline).toBe(
      "Sending this proof creates a public, permanent record on Base Sepolia.",
    );
  });
});

describe("labels", () => {
  it("uses one phrase for a test credential's type", () => {
    expect(credentialTypeLabel(1, true)).toBe("type 1, recorded as basic KYC; no KYC was done");
    expect(credentialTypeLabel(1, false)).toBe("type 1, basic KYC");
    expect(credentialTypeLabel(2, false)).toBe("type 2");
  });

  it("names jurisdiction slots from the SDK", () => {
    expect(jurisdictionLabel(0)).toBe("EU");
    expect(jurisdictionLabel(4)).toBe("UAE");
    expect(jurisdictionLabel(9)).toBe("jurisdiction 9");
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
  });
});

describe("credentialTags", () => {
  const base = { network: "Base Sepolia", testnet: true };

  it("tags a test credential only when the issuer returned the test attribute", () => {
    expect(credentialTags({ ...base, lastCredential: null })).toEqual(["Base Sepolia testnet"]);
    expect(credentialTags({ ...base, lastCredential: { credentialAttribute: 1n } })).toEqual([
      "Base Sepolia testnet",
    ]);
    expect(credentialTags({ ...base, lastCredential: { credentialAttribute: TEST } })).toEqual([
      "Base Sepolia testnet",
      "Test credential",
    ]);
  });

  it("tags no testnet off one", () => {
    expect(credentialTags({ ...base, testnet: false, lastCredential: null })).toEqual([]);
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
  });

  it("labels the proof choice by M of N", () => {
    expect(proofChoiceLabel(4, 2, 3)).toBe("Credential");
    expect(proofChoiceLabel(9, 2, 3)).toBe("Compliance (2 of 3 providers)");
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
    expect(notice.headline).toBe(
      "Sending this proof creates a public, permanent record on Base Sepolia (testnet).",
    );
    expect(notice.details).toEqual([
      "Public: your wallet 0x14dC...9955 and which providers signed: Providers 1, 2 (2 of 3).",
      "Claims your risk is under the US threshold, signed by at least 2.",
      "Test signals: no screening was done.",
      "Dated t100; counts for 24 h once recorded.",
      "Not shared: scores, identity documents, personal details or trades.",
      "It cannot be deleted. You pay the network fee.",
      "Not now: no proof is recorded.",
    ]);
    expect(notice.deadline).toBe("Send by t200");
  });

  it("says who signed when nothing was sent", () => {
    expect(unsentNote("declined", { signers: [1n, 2n] })).toBe(
      "Cancelled. Providers 1, 2 signed, but no proof was recorded.",
    );
    expect(unsentNote("expired", { signers: [2n] })).toBe(
      "The proof expired before it was sent. Provider 2 signed, but no proof was recorded. Prove again.",
    );
  });
});
