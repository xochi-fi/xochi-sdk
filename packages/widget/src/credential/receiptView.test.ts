import { describe, expect, it } from "vitest";

import type { CredentialStatus } from "./flow.js";
import type { ReceiptRecord } from "./receipt.js";
import {
  claimLabel,
  formatLeft,
  providerName,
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
  renewDue,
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
  providerNames: {},
  unlocks: null,
  trustEconomicsLive: false,
  formatTime: (seconds) => `t${String(seconds)}`,
};

const view = (change: Partial<ReceiptInput> = {}) => receiptView({ ...base, ...change });
const lineText = (change: Partial<ReceiptInput> = {}): string => {
  const { line } = view(change);
  if (line === null) return "";
  return [line.mark, line.subject.join(" - "), line.tail].filter((part) => part !== null).join(" ");
};

describe("receipt line", () => {
  it("is one line for a valid proof: claim, provider, chain, time left", () => {
    expect(lineText()).toBe("[ok] KYC basic (test) - Provider 1 - Base Sepolia 23h 59m");
    expect(view().line?.tone).toBe("ok");
  });

  it("names the provider from config when it can", () => {
    expect(lineText({ providerNames: { "1": "Xochi test issuer" } })).toBe(
      "[ok] KYC basic (test) - Xochi test issuer - Base Sepolia 23h 59m",
    );
  });

  it("says nothing it cannot read: no provider or type without the recording tx", () => {
    expect(lineText({ record: null })).toBe("[ok] Credential (test) - Base Sepolia 23h 59m");
  });

  it("drops (test) off a testnet", () => {
    expect(view({ testnet: false }).line?.subject).toEqual([
      "KYC basic",
      "Provider 1",
      "Base Sepolia",
    ]);
  });

  it("warns inside the renew window", () => {
    const soon = view({
      status: valid(true),
      checkedAt: RECORDED + DAY - 2 * 3600 + 1,
    }).line;
    expect(soon).toMatchObject({ mark: "[!]", tone: "warn", tail: "expires in 1h 59m" });
  });

  it("ends as expired, withdrawn or invalidated", () => {
    const ended = (state: "expired" | "revoked" | "invalid") =>
      view({
        status: { state, recordedAt: RECORDED, expiresAt: RECORDED + DAY, publicInputsHash: PIH },
      }).line;
    expect(ended("expired")).toMatchObject({ mark: "[x]", tone: "bad", tail: "expired" });
    expect(ended("revoked")).toMatchObject({ mark: "[x]", tail: "withdrawn" });
    expect(ended("invalid")).toMatchObject({ mark: "[x]", tail: "invalidated" });
  });

  it("counts proving seconds live, keeping the card of an earlier proof", () => {
    const proving = view({ phase: "proving", phaseElapsedMs: 4_120 });
    expect(proving.line).toEqual({
      mark: "[..]",
      tone: "busy",
      subject: ["proving"],
      tail: "4.1 s",
    });
    expect(proving.card).not.toBeNull();
    expect(view({ phase: "submitting" }).line).toMatchObject({
      subject: ["recording on chain"],
      tail: null,
    });
  });

  it("reads No proof before the first one, with no card", () => {
    expect(view({ status: { state: "none" } })).toEqual({
      line: { mark: "[ ]", tone: "idle", subject: ["No proof", "Base Sepolia"], tail: null },
      card: null,
    });
  });

  it("shows no line while the status is unknown (the summary says why)", () => {
    expect(view({ status: undefined })).toEqual({ line: null, card: null });
  });
});

describe("receipt card", () => {
  it("is honest about a test credential", () => {
    expect(view().card?.proven).toBe(
      "KYC basic (test): type 1, recorded as basic KYC; no KYC was done",
    );
    expect(view({ record: null }).card?.proven).toBe("a test credential; no KYC was done");
  });

  it("names who proved it and the root", () => {
    expect(view({ providerNames: { "1": "Xochi test issuer" } }).card?.by).toEqual({
      provider: "Xochi test issuer (provider 1)",
      root: "0x0c11..671e",
    });
    expect(view({ record: null }).card?.by).toEqual({
      provider: "Unknown: the transaction is not on this device",
      root: null,
    });
  });

  it("links the Oracle and the tx on the explorer", () => {
    expect(view().card?.on).toEqual({
      network: "Base Sepolia",
      oracle: {
        text: "0xC07a..8386",
        href: `https://sepolia.basescan.org/address/${ORACLE}`,
      },
      tx: { text: "0x6055..22f5", href: `https://sepolia.basescan.org/tx/${TX}` },
    });
    expect(view({ explorerUrl: null }).card?.on.tx).toEqual({ text: "0x6055..22f5", href: null });
    expect(view({ record: null }).card?.on.tx).toBeNull();
  });

  it("splits public from private as the confirm step does", () => {
    expect(view().card?.shared).toEqual({
      public: "wallet, provider, type, jurisdiction slot, proof time, credential root",
      private: "credential attribute and expiry, tree position, documents, trades",
    });
  });

  it("shows expiry, time left and the share of the lifetime left", () => {
    const half = view({ checkedAt: RECORDED + DAY / 2 }).card?.expires;
    expect(half).toEqual({
      at: `t${String(RECORDED + DAY)}`,
      left: "12h 0m",
      fraction: 0.5,
      note: null,
    });
  });

  it("explains each end state", () => {
    const card = (state: "expired" | "revoked" | "invalid") =>
      view({
        status: { state, recordedAt: RECORDED, expiresAt: RECORDED + DAY, publicInputsHash: PIH },
      }).card?.expires;
    expect(card("expired")).toMatchObject({
      left: "expired",
      fraction: 0,
      note: "The old record stays on Base Sepolia.",
    });
    expect(card("revoked")?.note).toBe(
      "Withdrawn on chain, e.g. a retired key. Nothing is wrong with your wallet.",
    );
    expect(card("invalid")?.note).toBe("This proof no longer counts.");
  });

  it("lists unlocks when the server does, else says nothing changes", () => {
    expect(view().card?.unlocks).toBe("Nothing yet. Does not change fees or privacy.");
    expect(view({ trustEconomicsLive: true }).card?.unlocks).toBe("Nothing yet.");
    expect(view({ unlocks: ["Private settlement", "Verified fee"] }).card?.unlocks).toBe(
      "Private settlement, Verified fee",
    );
    expect(
      view({
        unlocks: ["Private settlement"],
        status: {
          state: "expired",
          recordedAt: RECORDED,
          expiresAt: RECORDED + DAY,
          publicInputsHash: PIH,
        },
      }).card?.unlocks,
    ).toBe("Nothing while the proof does not count. Does not change fees or privacy.");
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

  it("labels each claim", () => {
    expect(claimLabel(1, false)).toBe("KYC basic");
    expect(claimLabel(4, true)).toBe("Institutional (test)");
    expect(claimLabel(7, false)).toBe("Type 7");
    expect(claimLabel(null, false)).toBe("Credential");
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
