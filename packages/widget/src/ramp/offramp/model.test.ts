// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { atomic, type RampIntent, type RampSnapshot } from "@xochi/client";
import type { MakerEstimate, MakerPhase } from "../peer/index.js";
import {
  approveFailureReport,
  CASH_OUT_SLOW_MS,
  canaryCapError,
  cashOutProgress,
  estimateSecondsLeft,
  formatEstimate,
  maskPayee,
  orderProgress,
  payeeError,
  usdcDecimal,
} from "./model.js";
import {
  listLocalOfframps,
  parseOfframpRecord,
  resumableOfframp,
  upsertLocalOfframp,
  type OfframpActivityItem,
} from "./localOfframps.js";
import { MemoryMaker, memoryOfframpPort } from "../../test/offrampPort.js";
import { peerConfiguration, type UnsignedMakerSDK } from "../peer/index.js";
import { withReferralCode } from "./port.js";

const WALLET = "0x1111111111111111111111111111111111111111";
const row = (over: Partial<OfframpActivityItem> = {}): OfframpActivityItem => ({
  id: "op_1",
  type: "offramp",
  timestamp: 1,
  stage: "deposit",
  status: "open",
  data: { rail: "wise", currency: "USD", amount: "25000000" },
  ...over,
});

afterEach(() => window.localStorage.clear());

describe("payee", () => {
  it("masks after entry and bounds the handle", () => {
    expect(maskPayee("synthetic-handle-42")).toBe("sy••••42");
    expect(maskPayee("abc")).not.toContain("abc");
    expect(payeeError("  ")).toBeDefined();
    expect(payeeError("x".repeat(257))).toBeDefined();
    // The app prefix alone is no handle: Peer would get an empty one.
    expect(payeeError(" @ ")).toBe("Enter your account");
    expect(payeeError("$")).toBe("Enter your account");
    expect(payeeError("a\u0000b")).toBeDefined();
    expect(payeeError("@me")).toBeUndefined();
  });
  it("words an entry that is no Wisetag, for Wise only", () => {
    for (const typed of ["alex@example.com", "ab cd", "@@", "wise.com/pay/me/alex"]) {
      expect(payeeError(typed, "wise")).toBe("Use your Wisetag");
      expect(payeeError(typed, "venmo")).toBeUndefined();
    }
    for (const typed of ["@AlexS12", " AlexS12 "])
      expect(payeeError(typed, "wise")).toBeUndefined();
  });
  it.each([
    "me@example.com",
    "John Smith",
    "(555) 123-0000",
    "@john",
    "$ $john",
    "$$john",
    "https://chime.com/$john",
    "chime.com/john",
    "chime:john",
    "\u212Aate", // Kelvin sign: lowercases to a plain k.
    "\u0430lex", // Cyrillic a.
  ])("refuses %j as a ChimeSign, for Chime only", (typed) => {
    expect(payeeError(typed, "chime")).toBe("Invalid characters");
    expect(payeeError(typed, "venmo")).toBeUndefined();
  });
  it.each(["revolut", "venmo", "cashapp", "zelle", "xmoney", "wise", "chime"])(
    "refuses characters that do not show, for %s",
    (rail) => {
      // Zero-width space and joiner, byte order mark, right-to-left override, C1 control.
      for (const hidden of ["\u200B", "\u200D", "\uFEFF", "\u202E", "\u0085"])
        expect(payeeError(`al${hidden}ex`, rail)).toBe("Invalid characters");
    },
  );
  // Chime's own examples (chime.com/blog/7-tips-for-creating-an-epic-chimesign).
  it.each(["$TaylorS13", "$77Steven77", " taylors13 ", "$taylor-s_13"])(
    "takes %j as a ChimeSign",
    (typed) => expect(payeeError(typed, "chime")).toBeUndefined(),
  );
});

describe("amounts and estimates", () => {
  it("formats without floats and never as an exact payout", () => {
    expect(usdcDecimal("25000000")).toBe("25");
    expect(usdcDecimal("1500001")).toBe("1.500001");
    expect(usdcDecimal("1")).toBe("0.000001");
    expect(formatEstimate("24750000", "USD", 6)).toBe("≈ 24.75 USD");
  });
  it("treats an estimate at its expiry as stale", () => {
    const expires_at = new Date(10_000).toISOString();
    expect(estimateSecondsLeft({ expires_at }, 9_001)).toBe(1);
    expect(estimateSecondsLeft({ expires_at }, 10_000)).toBe(0);
    expect(estimateSecondsLeft({ expires_at: "nope" }, 0)).toBe(0);
  });
});

describe("refused approval", () => {
  it("reports each cause under its own code, at review", () => {
    const code = (c: string | undefined, r?: Parameters<typeof approveFailureReport>[1]) =>
      approveFailureReport(c, r).code;
    expect(approveFailureReport("quote_expired", undefined)).toEqual({
      flow: "cashout",
      stage: "review",
      code: "estimate_expired",
    });
    expect(code("quote_changed")).toBe("estimate_changed");
    expect(code("capability_unavailable", "setup_required")).toBe("setup_required");
    expect(code("capability_unavailable")).toBe("capability_unavailable");
    expect(code("provider_declined")).toBe("provider_declined");
    expect(code("not_a_ramp_code")).toBe("other");
  });
});

describe("canary cap", () => {
  it("applies only when set and only above the cap", () => {
    expect(canaryCapError("25000000", undefined)).toBeUndefined();
    expect(canaryCapError("5000000", "5000000")).toBeUndefined();
    expect(canaryCapError("5000001", "5000000")).toMatch(/Limit:/);
    expect(canaryCapError(undefined, "5000000")).toBeUndefined();
  });
});

describe("referral code", () => {
  it("is attached to deposit creation only when configured", async () => {
    const seen: unknown[] = [];
    const sdk = {
      registerPayeeDetails: async () => ({}),
      prepareCreateDeposit: async (params: unknown) => {
        seen.push(params);
        return {};
      },
      removeFunds: { prepare: async () => ({}) },
      withdrawDeposit: { prepare: async () => ({}) },
    } as unknown as UnsignedMakerSDK;
    const params = { amount: 1n } as unknown as Parameters<
      UnsignedMakerSDK["prepareCreateDeposit"]
    >[0];
    expect(withReferralCode(sdk, undefined)).toBe(sdk);
    await withReferralCode(sdk, undefined).prepareCreateDeposit(params);
    await withReferralCode(sdk, "ABC123").prepareCreateDeposit(params);
    expect(seen).toEqual([{ amount: 1n }, { amount: 1n, referralCode: "ABC123" }]);
  });
});

describe("progress", () => {
  const at = (phase: MakerPhase | undefined, elapsedMs = 0) => {
    const { step, state, label } = cashOutProgress(phase, elapsedMs);
    return [step, state, label];
  };
  it("walks the forward path, keeps returned off it, and never invents an estimate", () => {
    expect(at(undefined)).toEqual([0, "waiting", "Deposit in wallet"]);
    expect(at("awaiting_buyer")).toEqual([1, "running", "Finding a buyer"]);
    expect(at("matched")).toEqual([2, "running", "Buyer is paying you"]);
    expect(at("delivered")).toEqual([3, "done", "Paid"]);
    expect(at("returned")).toEqual([1, "stopped", "Withdrawn"]);
  });
  it("turns slow after 30 minutes without a buyer, and only without one", () => {
    expect(at("awaiting_buyer", CASH_OUT_SLOW_MS - 1)[1]).toBe("running");
    expect(at("awaiting_buyer", CASH_OUT_SLOW_MS)).toEqual([1, "slow", "Still finding a buyer"]);
    expect(at("matched", CASH_OUT_SLOW_MS * 4)[1]).toBe("running");
  });
  it("fills the payment step with what the chain shows as paid", () => {
    expect(
      cashOutProgress("delivering", 0, { deposited: "25000000", filled: "10000000" }),
    ).toMatchObject({ step: 2, label: "10 of 25 paid", fraction: 0.4 });
  });
  it.each([
    ["3900000", "3.90"],
    ["5000000", "5"],
    // Under a cent over: still whole.
    ["5009999", "5"],
    ["4660000", "4.66"],
    ["1234500000", "1,234.50"],
  ])("gives an estimate's cents two digits, a whole one none: %s", (atomic, figure) => {
    for (const currency of ["USD", "EUR", "GBP"])
      expect(formatEstimate(atomic, currency, 6)).toBe(`≈ ${figure} ${currency}`);
  });
  it.each([
    ["EUR", "Now ≈ 20 EUR. Minimum 19.80. Nothing sent."],
    ["GBP", "Now ≈ 20 GBP. Minimum 19.80. Nothing sent."],
    ["USD", "Now ≈ 20 USD. Nothing sent."],
  ])("states the new floor when a %s estimate changes", (currency, detail) => {
    const estimate = {
      receive: { asset: { kind: "fiat", currency, decimals: 6 }, atomic: "20000000" },
    } as MakerEstimate;
    const snapshot = { terminal: false, peer: { state: "action_required" } } as RampSnapshot;
    expect(orderProgress({ snapshot, estimate, elapsedMs: 0 }).detail).toBe(detail);
  });
  it("names no deposit for an order that never reached one", () => {
    const label = (stage: "before_deposit" | "deposit") =>
      orderProgress({
        snapshot: { terminal: false, peer: { state: "in_doubt" } } as RampSnapshot,
        stage,
        elapsedMs: 0,
      }).label;
    expect(label("before_deposit")).toBe("Approval unconfirmed");
    expect(label("deposit")).toBe("Deposit unconfirmed");
  });
  it("says a split order's sums once, on one line", () => {
    const label = (phase: MakerPhase, amounts: Record<string, string>) =>
      cashOutProgress(phase, 0, { deposited: "25000000", filled: "10000000", ...amounts }).label;
    expect(label("delivering", { withdrawable: "10000000" })).toBe(
      "10 of 25 paid · 10 to withdraw",
    );
    expect(label("delivering", { withdrawable: "0", withdrawn: "15000000" })).toBe(
      "10 of 25 paid · 15 withdrawn",
    );
    expect(label("returned", { withdrawn: "15000000" })).toBe("10 of 25 paid");
    expect(label("returned", { filled: "0", withdrawn: "25000000" })).toBe("Withdrawn");
    // Long figures are cut so the line still fits.
    expect(
      label("delivering", {
        deposited: "2500123456",
        filled: "1250500000",
        withdrawable: "1249623456",
      }),
    ).toBe("1.2k of 2.5k paid · 1.2k to withdraw");
  });
});

describe("local summaries", () => {
  it("keeps only the allowlisted shape and drops anything else", () => {
    const tainted = { ...row(), payee: "secret", data: { ...row().data, depositId: "9" } };
    const parsed = parseOfframpRecord(tainted)!;
    expect(JSON.stringify(parsed)).not.toMatch(/secret|depositId/);
    expect(parseOfframpRecord({ ...row(), data: { ...row().data, amount: "1.5" } })).toBeNull();
    expect(parseOfframpRecord({ ...row(), status: "paid" })).toBeNull();
    expect(parseOfframpRecord({ ...row(), id: "has space" })).toBeNull();
  });
  it("updates in place, keeps the first time, and resumes only open orders", () => {
    upsertLocalOfframp(WALLET, row({ timestamp: 5 }));
    upsertLocalOfframp(WALLET, row({ timestamp: 9, status: "delivered", phase: "delivered" }));
    const rows = listLocalOfframps(WALLET);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ timestamp: 5, status: "delivered" });
    expect(resumableOfframp(rows)).toBeUndefined();
    upsertLocalOfframp(WALLET, row({ id: "op_2", timestamp: 7, status: "in_doubt" }));
    expect(resumableOfframp(listLocalOfframps(WALLET))?.id).toBe("op_2");
    expect(listLocalOfframps("0x2222222222222222222222222222222222222222")).toEqual([]);
  });
});

describe("maker capability revision", () => {
  it("does not change with the observation clock", async () => {
    const port = memoryOfframpPort({ account: WALLET });
    const settlement = peerConfiguration().settlement;
    const intent: RampIntent = {
      contract_version: "ramp/1",
      kind: "intent",
      direction: "offramp",
      exact: { side: "crypto", money: { asset: settlement, atomic: atomic("25000000") } },
      fiat: { kind: "fiat", currency: "USD", decimals: 6 },
      crypto: settlement,
      recipient: WALLET,
    };
    const { provider } = await port.runtime(WALLET);
    const revision = async () =>
      provider
        .normalizeCapabilities(await provider.capabilities(intent), intent)
        .find((o) => o.rail.id === "wise")!.capability_revision;
    const first = await revision();
    port.maker.clock.t = Date.now() + 5_000;
    expect(await revision()).toBe(first);
    expect(port.maker).toBeInstanceOf(MemoryMaker);
  });
});
