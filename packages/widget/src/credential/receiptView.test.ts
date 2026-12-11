import { describe, expect, it } from "vitest";

import type { CredentialStatus } from "./flow.js";
import type { ReceiptRecord } from "./receipt.js";
import {
  claimLabel,
  formatLeft,
  providerName,
  provenText,
  receiptView,
  shortHex,
  type ReceiptInput,
} from "./receiptView.js";

const PIH = `0x${"ab".repeat(32)}` as const;
const ORACLE = "0xC07a5D2b0c1E3c1dA3f6b8e1D1E2a4B5c6d78386";
const TX = `0x6055${"0".repeat(56)}22f5` as const;
const ROOT = `0x0c11${"0".repeat(56)}671e` as const;
const RECORDED = 1_000_000;
const DAY = 86_400;

const record: ReceiptRecord = {
  proofType: 4,
  txHash: TX,
  providerId: 1n,
  credentialType: 1,
  credentialRoot: ROOT,
};

const valid = (renewDue = false): CredentialStatus => ({
  state: "valid",
  recordedAt: RECORDED,
  expiresAt: RECORDED + DAY,
  publicInputsHash: PIH,
  proofHash: PIH,
  renewDue,
});

const ended = (state: "expired" | "revoked" | "invalid"): CredentialStatus => ({
  state,
  recordedAt: RECORDED,
  expiresAt: RECORDED + DAY,
  publicInputsHash: PIH,
  proofHash: PIH,
});

const base: ReceiptInput = {
  status: valid(),
  phase: "idle",
  phaseElapsedMs: 0,
  checkedAt: RECORDED + 60,
  network: "Base Sepolia",
  testnet: true,
  oracle: ORACLE,
  explorerUrl: "https://sepolia.basescan.org",
  record,
  recordError: false,
  providerNames: {},
  unlocks: null,
  trustEconomicsLive: false,
  formatTime: (seconds) => `t${String(seconds)}`,
};

const view = (change: Partial<ReceiptInput> = {}) => receiptView({ ...base, ...change });
const lineText = (change: Partial<ReceiptInput> = {}): string => {
  const { line } = view(change);
  if (line === null) return "";
  const subject = line.provider === null ? line.claim : `${line.claim} - ${line.provider}`;
  return [line.mark, subject, line.tail].filter((part) => part !== null).join(" ");
};

describe("receipt line", () => {
  it("is one line for a valid proof: claim, provider, time left (the chain is the header chip)", () => {
    expect(lineText()).toBe("[ok] KYC basic (test) - Provider 1 23h 59m");
    expect(view().line?.tone).toBe("ok");
  });

  it("names the provider from config when it can", () => {
    expect(view({ providerNames: { "1": "Xochi test issuer" } }).line).toMatchObject({
      claim: "KYC basic (test)",
      provider: "Xochi test issuer",
    });
  });

  it("says nothing it cannot read: no provider or type without the recording tx", () => {
    expect(lineText({ record: null })).toBe("[ok] Credential (test) 23h 59m");
  });

  it("warns inside the renew window", () => {
    const soon = view({ status: valid(true), checkedAt: RECORDED + DAY - 2 * 3600 + 1 }).line;
    expect(soon).toMatchObject({ mark: "[!]", tone: "warn", tail: "expires in 1h 59m" });
  });

  it("ends as expired, withdrawn or invalidated", () => {
    expect(view({ status: ended("expired") }).line).toMatchObject({ mark: "[x]", tail: "expired" });
    expect(view({ status: ended("revoked") }).line?.tail).toBe("withdrawn");
    expect(view({ status: ended("invalid") }).line?.tail).toBe("invalidated");
  });

  it("keeps the chain's receipt on the line while confirming; the confirm card says the rest", () => {
    const confirming = view({ phase: "confirming" });
    expect(confirming.line).toMatchObject({ mark: "[ok]", tail: "23h 59m" });
    expect(confirming.line?.announce).toBe("Proof ready: review it, then send.");
  });

  it("says the proof is ready while confirming a first proof, never 'No credential proof'", () => {
    const confirming = view({ phase: "confirming", status: { state: "none" } });
    expect(confirming.line).toMatchObject({
      mark: "[..]",
      tone: "busy",
      claim: "proof ready: review, then send",
    });
    expect(confirming.line?.claim).not.toMatch(/No credential proof/);
  });

  it("counts proving seconds live, keeping the card of an earlier proof", () => {
    const proving = view({ phase: "proving", phaseElapsedMs: 4_120 });
    expect(proving.line).toMatchObject({
      mark: "[..]",
      claim: "proving",
      provider: null,
      tail: "4.1 s",
    });
    expect(proving.card).not.toBeNull();
  });

  it("reads No credential proof before the first one, with no card", () => {
    const none = view({ status: { state: "none" } });
    expect(none.line).toMatchObject({ claim: "No credential proof", provider: null });
    expect(none.card).toBeNull();
    expect(none.record).toBeNull();
  });

  it("shows no line while the status is unknown (the summary says why)", () => {
    expect(view({ status: undefined })).toEqual({ line: null, card: null, record: null });
  });
});

describe("receipt announcements", () => {
  it("say each state once, without the ticking seconds or minutes", () => {
    expect(view({ phase: "proving", phaseElapsedMs: 1_000 }).line?.announce).toBe(
      view({ phase: "proving", phaseElapsedMs: 9_000 }).line?.announce,
    );
    expect(view({ checkedAt: RECORDED + 60 }).line?.announce).toBe(
      view({ checkedAt: RECORDED + 7_200 }).line?.announce,
    );
  });

  it.each([
    [{ phase: "proving" as const }, "Proving in your browser."],
    [{ phase: "submitting" as const }, "Recording the proof on chain."],
    [{ status: { state: "none" as const } }, "No credential proof on Base Sepolia."],
    [{}, `Credential proof recorded on Base Sepolia, valid until t${String(RECORDED + DAY)}.`],
    [
      { status: valid(true) },
      `Credential proof expires soon, at t${String(RECORDED + DAY)}. Renew to stay verified.`,
    ],
    [{ status: ended("expired") }, "Credential proof expired. The old record stays on chain."],
    [
      { status: ended("revoked") },
      "Credential proof withdrawn on chain, for example a retired key. Nothing is wrong with your wallet.",
    ],
    [{ status: ended("invalid") }, "Credential proof no longer counts."],
  ])("announces %o", (change, text) => {
    expect(view(change).line?.announce).toBe(text);
  });
});

describe("receipt card", () => {
  it("states the type without repeating the line, honest about a test credential", () => {
    expect(view().card?.proven).toBe("type 1 (basic KYC); no KYC done");
    expect(view({ record: null }).card?.proven).toBe("test credential; no KYC done");
    expect(view({ testnet: false }).card?.proven).toBe("type 1, basic KYC");
  });

  it("names who proved it and the root", () => {
    expect(view({ providerNames: { "1": "Xochi test issuer" } }).card?.by).toEqual({
      provider: "Xochi test issuer #1",
      root: "0x0c11..671e",
    });
  });

  it("says the tx is not on this device once, and only in ON", () => {
    const card = view({ record: null }).card;
    expect(card?.by).toEqual({ provider: "unknown", root: null });
    expect(card?.on.tx).toBe("missing");
    expect(JSON.stringify(card).match(/this device/g)).toBeNull();
  });

  it("shows an RPC read failure as retryable, not as a missing tx", () => {
    expect(view({ record: null, recordError: true }).card?.on.tx).toBe("read-failed");
  });

  it("links the Oracle and the tx on the explorer", () => {
    expect(view().card?.on).toEqual({
      oracle: { text: "0xC07a..8386", href: `https://sepolia.basescan.org/address/${ORACLE}` },
      tx: { text: "0x6055..22f5", href: `https://sepolia.basescan.org/tx/${TX}` },
    });
    expect(view({ explorerUrl: null }).card?.on.tx).toEqual({ text: "0x6055..22f5", href: null });
  });

  it("splits public from private as the confirm step does", () => {
    expect(view().card?.shared).toEqual({
      public: "wallet, provider, type, root, rules, time",
      private: "attribute, expiry, docs, trades",
    });
  });

  it("shows expiry with time left or the end state, and the share left", () => {
    expect(view({ checkedAt: RECORDED + DAY / 2 }).card?.expires).toEqual({
      left: "12h 0m left",
      at: `t${String(RECORDED + DAY)}`,
      fraction: 0.5,
    });
    expect(view({ status: ended("revoked") }).card?.expires).toEqual({
      left: "withdrawn",
      at: `t${String(RECORDED + DAY)}`,
      fraction: 0,
    });
  });

  it("keeps UNLOCKS to one short line in every state", () => {
    expect(view().card?.unlocks).toBe("nothing yet; fees unchanged");
    expect(view({ trustEconomicsLive: true }).card?.unlocks).toBe("nothing yet");
    expect(view({ unlocks: ["Private settlement", "Verified fee"] }).card?.unlocks).toBe(
      "Private settlement, Verified fee",
    );
    for (const state of ["expired", "revoked", "invalid"] as const) {
      expect(view({ unlocks: ["Verified fee"], status: ended(state) }).card?.unlocks).toBe(
        "nothing (proof not live)",
      );
    }
  });

  it("keeps every text row within 34 characters (one line at 390 px), Public within 41", () => {
    const named = { "1": "Xochi test issuer" };
    for (const change of [
      {},
      { record: null },
      { providerNames: named },
      { status: valid(true) },
      { status: ended("revoked") },
      { status: ended("invalid") },
    ]) {
      const card = view(change).card;
      for (const text of [card?.proven, card?.shared.private, card?.unlocks]) {
        expect(text?.length ?? 0).toBeLessThanOrEqual(34);
      }
      // Six public fields, the jurisdiction (rules) among them: the row wraps
      // rather than cut one (`credential-receipt-text--wrap`).
      expect(card?.shared.public.length ?? 0).toBeLessThanOrEqual(41);
    }
  });
});

describe("formatting", () => {
  it.each([
    [DAY - 60, "23h 59m"],
    [3_600, "1h 0m"],
    [720, "12m"],
    [59, "<1m"],
    [0, "0m"],
    [-5, "0m"],
  ])("formatLeft(%i) is %s", (seconds, text) => {
    expect(formatLeft(seconds)).toBe(text);
  });

  it("labels each claim and type", () => {
    expect(claimLabel(1, false)).toBe("KYC basic");
    expect(claimLabel(4, true)).toBe("Institutional (test)");
    expect(claimLabel(null, false)).toBe("Credential");
    expect(provenText(4, false)).toBe("type 4, institutional");
    expect(provenText(7, false)).toBe("type 7");
    expect(provenText(null, false)).toBe("type unknown");
  });

  it("shortens hex to six and four", () => {
    expect(shortHex(ORACLE)).toBe("0xC07a..8386");
  });

  it("falls back to the provider id", () => {
    expect(providerName(2n, { "1": "Xochi test issuer" })).toEqual({
      short: "Provider 2",
      long: "Provider 2",
    });
  });
});

describe("record line", () => {
  it("says in one line what the Oracle record makes public, once there is a card", () => {
    expect(view().record).toBe("Oracle record: wallet and provider public, credential private.");
    expect(view({ phase: "proving" }).record).toBe(view().record);
  });
});

describe("0x09 receipt", () => {
  const multi: Partial<ReceiptInput> = {
    proofType: 9,
    jurisdictionId: 1,
    providerCount: 3,
    record: { proofType: 9, txHash: TX, signers: [1n, 2n], thresholdM: 2 },
  };

  it("names the claim and the signers on the line", () => {
    expect(lineText(multi)).toBe("[ok] Compliance US (test) - Providers 1, 2 23h 59m");
    expect(view(multi).line?.announce).toBe(
      "Compliance proof recorded on Base Sepolia, valid until t1086400.",
    );
  });

  it("shows the signers as BY, of N, and what is public", () => {
    const card = view(multi).card;
    expect(card?.by).toEqual({ provider: "Providers 1, 2 (2 of 3)", root: null });
    expect(card?.proven).toBe("2 of 3: risk under US threshold; test signals");
    expect(view(multi).record).toBe("Oracle record: wallet and providers public, scores private.");
    expect(card?.shared).toEqual({
      public: "wallet, providers, signer count, rules, time",
      private: "scores, docs, trades",
    });
  });

  it("names the signers from config, falling back to the id", () => {
    const named = { ...multi, providerNames: { "1": "Xochi test issuer", "2": "Test signer B" } };
    expect(lineText(named)).toBe(
      "[ok] Compliance US (test) - Xochi test issuer, Test signer B 23h 59m",
    );
    expect(view(named).card?.by.provider).toBe("Xochi test issuer, Test signer B (2 of 3)");
    expect(view({ ...multi, providerNames: { "2": "Test signer B" } }).card?.by.provider).toBe(
      "Provider 1, Test signer B (2 of 3)",
    );
  });

  it("does not guess the signers without the tx", () => {
    const card = view({ ...multi, record: null }).card;
    expect(card?.by.provider).toBe("unknown");
    expect(lineText({ ...multi, record: null })).toBe("[ok] Compliance US (test) 23h 59m");
  });

  it("shows the chosen jurisdiction's own M of N in the card, from its floor without the tx", () => {
    const eu = view({ ...multi, jurisdictionId: 0, thresholdM: 1, record: null }).card;
    expect(eu?.proven).toBe("1 of 3: risk under EU threshold; test signals");
  });
});
