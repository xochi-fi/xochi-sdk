// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { computeRefundMetaAddressHash } from "@xochi/signer";
import { parseCashoutRails } from "@xochi/client";
import { StealthClaims } from "../../components/StealthClaims.js";
import {
  BASE_USDC,
  TEST_CASHOUT_CONFIG,
  TEST_META,
  TEST_RAILS_REPLY,
  TEST_STEALTH_ADDRESS,
  memoryCashoutPort,
  testStealthPayment,
} from "../../test/cashoutPort.js";
import { StealthCashoutFlow } from "./StealthCashoutRoute.js";
import {
  CASHOUT_COPY,
  cashoutEligible,
  cashoutMinimum,
  cashoutFetch,
  cashoutRailOptions,
  cashoutSource,
  formatMinRate,
  loadCashoutRails,
  parseMinRate,
  type CashoutSource,
} from "./stealthCashout.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const WALLET = "0x" + "ab".repeat(20);
const RAILS = cashoutRailOptions(parseCashoutRails(TEST_RAILS_REPLY), TEST_CASHOUT_CONFIG);
const source = () => cashoutSource(testStealthPayment(), TEST_CASHOUT_CONFIG) as CashoutSource;

describe("cashoutSource", () => {
  it("spends the announced stealth account with its own key", () => {
    expect(source()).toMatchObject({
      originChainId: 8453,
      stealthAddress: TEST_STEALTH_ADDRESS,
      signerAddress: TEST_STEALTH_ADDRESS,
      token: BASE_USDC,
      amount: 76_000_000n,
      account: { kind: "eip7702" },
    });
  });

  it("is offered only for Ethereum or Base USDC at or above the live minimum", () => {
    const c = TEST_CASHOUT_CONFIG;
    expect(cashoutEligible(testStealthPayment(), c, RAILS)).toBe(true);
    expect(cashoutEligible(testStealthPayment(20_000_000n), c, RAILS)).toBe(true);
    expect(cashoutEligible(testStealthPayment(19_999_999n), c, RAILS)).toBe(false);
    expect(cashoutEligible(testStealthPayment(76_000_000n, "0x" + "33".repeat(20)), c, RAILS)).toBe(
      false,
    );
    expect(cashoutEligible({ ...testStealthPayment(), chainId: 10 }, c, RAILS)).toBe(false);
    expect(cashoutEligible(testStealthPayment(), undefined, RAILS)).toBe(false);
    expect(cashoutEligible(testStealthPayment(), c, [])).toBe(false);
  });
});

describe("rail discovery", () => {
  it("uses discovery: bounds as the minimum, the indicative rate for the floor", () => {
    expect(RAILS).toEqual([
      expect.objectContaining({
        rail: "revolut",
        label: "Revolut",
        currency: "USD",
        minimum: 20_000_000n,
        indicativeRate: 98_500_000n,
      }),
      expect.objectContaining({ currency: "EUR", indicativeRate: 91_000_000n }),
    ]);
    expect(cashoutMinimum(RAILS)).toBe(20_000_000n);
    expect(formatMinRate(98_500_000n)).toBe("0.985");
    expect(formatMinRate(100_000_000n)).toBe("1");
  });

  it("falls back to env config only when discovery lists nothing", async () => {
    const fallback = cashoutRailOptions([], TEST_CASHOUT_CONFIG);
    expect(fallback.map((o) => [o.rail, o.currency, o.minimum, o.indicativeRate])).toEqual([
      ["revolut", "USD", 20_000_000n, null],
      ["revolut", "EUR", 20_000_000n, null],
    ]);
    expect(cashoutRailOptions(null, TEST_CASHOUT_CONFIG)).toEqual([]);
    expect(cashoutRailOptions([], undefined)).toEqual([]);
    expect(
      await loadCashoutRails({
        rails: async () => ({ ok: false, code: "feature_disabled", status: 503 }),
      }),
    ).toBe(null);
    expect(
      await loadCashoutRails({ rails: async () => ({ ok: false, code: "service_unavailable" }) }),
    ).toEqual([]);
    expect(
      await loadCashoutRails({ rails: async () => ({ ok: true, data: { rails: "x" } }) }),
    ).toEqual([]);
  });
});

it("parseMinRate reads fiat per USDC to 8 decimals", () => {
  expect(parseMinRate("0.985")).toBe(98_500_000n);
  expect(parseMinRate("1")).toBe(100_000_000n);
  expect(parseMinRate("0")).toBe(null);
  expect(parseMinRate("1.123456789")).toBe(null);
  expect(parseMinRate("abc")).toBe(null);
});

function renderFlow(port = memoryCashoutPort()) {
  const closed: number[] = [];
  render(
    <StealthCashoutFlow
      source={source()}
      refundMetaAddress={TEST_META}
      config={TEST_CASHOUT_CONFIG}
      port={port}
      rails={RAILS}
      onClose={() => closed.push(1)}
    />,
  );
  // The floor is prefilled from the indicative rate.
  expect((screen.getByLabelText(CASHOUT_COPY.minRate) as HTMLInputElement).value).toBe("0.985");
  fireEvent.change(screen.getByLabelText(CASHOUT_COPY.account), { target: { value: " @me " } });
  fireEvent.click(screen.getByRole("button", { name: CASHOUT_COPY.getQuote }));
  return { port, closed };
}

describe("StealthCashoutFlow (from stealth)", () => {
  it("never selects the connected wallet as source; the refund goes to the user's meta-address", async () => {
    const { port } = renderFlow();
    await screen.findByRole("button", { name: CASHOUT_COPY.sign });
    const body = port.prepares[0]!;
    expect(body.stealth_address).toBe(TEST_STEALTH_ADDRESS);
    expect(body.refund_meta_address).toBe(TEST_META);
    expect(body).toMatchObject({ rail: "revolut", currency: "USD", min_rate: "98500000" });
    // Trimmed once; the same string is hashed and sent.
    expect(body.payee_setup).toEqual({ account: "@me" });
    expect(JSON.stringify(port.prepares)).not.toContain(WALLET.slice(2));
  });

  it("renders the linkability warning before the signature", async () => {
    const { port } = renderFlow();
    const sign = await screen.findByRole("button", { name: CASHOUT_COPY.sign });
    const warning = screen.getByTestId("cashout-warning");
    expect(CASHOUT_COPY.warning).toEqual([
      "Buyer sees your payout name.",
      "Not this Stealth address.",
      "Amount and time can hint.",
    ]);
    for (const line of CASHOUT_COPY.warning) expect(warning.textContent).toContain(line);
    expect(warning.compareDocumentPosition(sign) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(port.submits).toEqual([]);
  });

  it("one sign action: approve then execute, distinct keys, then Riddler's status", async () => {
    const { port } = renderFlow();
    fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.sign }));
    await screen.findByText("Paid out");
    expect(port.submits.map((s) => s.phase)).toEqual(["approve", "execute"]);
    const [approve, execute] = port.submits;
    expect(approve!.idempotency_key).not.toBe(execute!.idempotency_key);
    expect(approve!.execute_signature).toBe(execute!.execute_signature);
    expect(approve!.phase === "approve" && approve!.approve.authorization_signature).toMatch(
      /^0x[0-9a-f]{130}$/,
    );
    expect(port.statusReads).toBeGreaterThan(0);
  });

  it("the (i) popover holds the delay and refund notes; Esc and outside click close it", async () => {
    renderFlow();
    await screen.findByRole("button", { name: CASHOUT_COPY.sign });
    const info = screen.getByRole("button", { name: CASHOUT_COPY.info });
    const panel = () => screen.getByText(CASHOUT_COPY.delay[0]).closest("[role=dialog]")!;
    expect(panel().hasAttribute("hidden")).toBe(true);
    fireEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    expect(panel().hasAttribute("hidden")).toBe(false);
    for (const line of [...CASHOUT_COPY.delay, ...CASHOUT_COPY.refund]) {
      expect(panel().textContent).toContain(line);
    }
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(panel().hasAttribute("hidden")).toBe(true));
    fireEvent.click(info);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(info.getAttribute("aria-expanded")).toBe("false"));
  });

  it("refuses a quote for another payout account, and signs nothing", async () => {
    const port = memoryCashoutPort({
      tamper: (m) => {
        m.payeeSetupHash = "0x" + "56".repeat(32);
      },
    });
    renderFlow(port);
    await screen.findByText(CASHOUT_COPY.refused);
    expect(port.submits).toEqual([]);
  });

  it("waits for execution_ready before submitting execute", async () => {
    const { port } = renderFlow();
    fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.sign }));
    await screen.findByText("Paid out");
    // approve, then at least one approval poll, then execute.
    expect(port.submits.map((s) => s.phase)).toEqual(["approve", "execute"]);
    expect(port.statusReads).toBeGreaterThanOrEqual(2);
  });

  it.each(["failed", "closed"] as const)(
    "a %s approval stops with the refusal line and never executes",
    async (approval) => {
      const port = memoryCashoutPort({ approval });
      renderFlow(port);
      fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.sign }));
      await screen.findByText(CASHOUT_COPY.refused);
      expect(port.submits.map((s) => s.phase)).toEqual(["approve"]);
    },
  );

  it("an expired approval reads as an expired quote", async () => {
    const port = memoryCashoutPort({ approval: "expired" });
    renderFlow(port);
    fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.sign }));
    await screen.findByText("Quote expired.");
    expect(port.submits.map((s) => s.phase)).toEqual(["approve"]);
  });

  it("an approval_failed from execute uses the refusal line", async () => {
    const port = memoryCashoutPort();
    const submit = port.submit.bind(port);
    port.submit = async (body) =>
      body.phase === "execute" ? { ok: false, code: "approval_failed", status: 409 } : submit(body);
    renderFlow(port);
    fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.sign }));
    await screen.findByText(CASHOUT_COPY.refused);
  });

  it("refuses a quote that would refund elsewhere, and signs nothing", async () => {
    const port = memoryCashoutPort({
      tamper: (m) => {
        m.refundMetaAddressHash = computeRefundMetaAddressHash("0x" + "02" + "77".repeat(65));
      },
    });
    renderFlow(port);
    await screen.findByText(CASHOUT_COPY.refused);
    expect(screen.queryByRole("button", { name: CASHOUT_COPY.sign })).toBe(null);
    expect(port.submits).toEqual([]);
  });

  it("shows a short server error and keeps the form", async () => {
    const port = memoryCashoutPort();
    port.prepare = async () => ({ ok: false, code: "rail_unavailable", status: 422 });
    renderFlow(port);
    await screen.findByText("Rail unavailable.");
    expect(screen.getByRole("button", { name: CASHOUT_COPY.getQuote })).toBeTruthy();
  });
});

describe("StealthClaims Cash out", () => {
  const props = {
    payments: [testStealthPayment()],
    isClaiming: false,
    action: "scan" as const,
    busy: null,
    onAction: () => {},
    walletAddress: WALLET,
    error: null,
    lastScannedBlock: null,
    hasScanned: true,
    waiting: [],
    onClaim: async () => ({ success: false }),
    onClaimAll: async () => ({ claimed: 0, failed: 0, pending: 0 }),
  };

  it("shows Claim and Cash out for an eligible payment", async () => {
    const picked: unknown[] = [];
    render(
      <StealthClaims
        {...props}
        cashOut={{ eligible: () => true, onCashOut: (p) => picked.push(p) }}
      />,
    );
    expect(screen.getByRole("button", { name: "Claim" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: CASHOUT_COPY.action }));
    await waitFor(() => expect(picked).toEqual([props.payments[0]]));
  });

  it("hides Cash out when the flag is off or the payment is not eligible", () => {
    render(<StealthClaims {...props} />);
    expect(screen.queryByRole("button", { name: CASHOUT_COPY.action })).toBe(null);
    cleanup();
    render(<StealthClaims {...props} cashOut={{ eligible: () => false, onCashOut: () => {} }} />);
    expect(screen.queryByRole("button", { name: CASHOUT_COPY.action })).toBe(null);
  });
});

describe("stealthCashoutConfig (the flag)", () => {
  const base = {
    salt: "0x" + "aa".repeat(32),
    quoteSigners: ["0x2B5AD5c4795c026514f8317c7a215E218DcCD6cF"],
    makers: ["0x" + "43".repeat(20)],
    spenders: { 1: ["0x" + "35".repeat(20)], 8453: ["0x" + "35".repeat(20)] },
    originRecipients: { 1: ["0x" + "43".repeat(20)], 8453: ["0x" + "43".repeat(20)] },
    rails: [{ id: "revolut", label: "Revolut", currencies: ["USD"] }],
    minimumAtomic: "20000000",
  };

  it("is off when unset, and stays off until both the salt and a quote signer are set", async () => {
    const { stealthCashoutConfig } = await import("../../config.js");
    expect(stealthCashoutConfig(undefined)).toBe(undefined);
    expect(stealthCashoutConfig({ ...base, salt: "" })).toBe(undefined);
    expect(stealthCashoutConfig({ ...base, salt: "0x" + "00".repeat(32) })).toBe(undefined);
    expect(stealthCashoutConfig({ ...base, quoteSigners: [] })).toBe(undefined);
    expect(stealthCashoutConfig({ ...base, quoteSigners: ["not-an-address"] })).toBe(undefined);
    // Every pin is required; a missing chain or one malformed entry keeps it off.
    expect(stealthCashoutConfig({ ...base, makers: [] })).toBe(undefined);
    expect(stealthCashoutConfig({ ...base, spenders: { 8453: base.spenders[8453] } })).toBe(
      undefined,
    );
    expect(
      stealthCashoutConfig({
        ...base,
        originRecipients: { ...base.originRecipients, 1: ["0x12"] },
      }),
    ).toBe(undefined);
    expect(stealthCashoutConfig({ ...base, quoteSigners: [...base.quoteSigners, "bad"] })).toBe(
      undefined,
    );
    expect(stealthCashoutConfig({ ...base, minimumAtomic: "" })).toBe(undefined);
    expect(stealthCashoutConfig(base)?.pin).toMatchObject({
      salt: base.salt,
      quoteSigners: [base.quoteSigners[0]!.toLowerCase()],
      destinationToken: BASE_USDC,
    });
  });
});

describe("live port: no session credential (linkability)", () => {
  it("sends no Authorization, omits cookies and never follows a redirect", async () => {
    const seen: RequestInit[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      seen.push(init);
      return new Response(JSON.stringify({ rails: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    // A wallet session is in place; the cash-out call must not carry it.
    localStorage.setItem("xochi:wallet-session", "synthetic");
    await cashoutFetch("/api/stealth/cashout/rails", { method: "GET" }, fetcher);
    await cashoutFetch("/api/stealth/cashout/status", { method: "POST", body: { a: 1 } }, fetcher);
    for (const init of seen) {
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
      expect(init.credentials).toBe("omit");
      expect(init.redirect).toBe("error");
    }
    localStorage.removeItem("xochi:wallet-session");
  });

  it("reads the bare code, and a transport failure as retryable", async () => {
    const reply = (status: number, body: unknown) =>
      (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(
      await cashoutFetch(
        "/x",
        { method: "GET" },
        reply(409, { error: "approval_failed", message: "m" }),
      ),
    ).toEqual({ ok: false, code: "approval_failed", status: 409 });
    expect(
      await cashoutFetch("/x", { method: "GET" }, (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch),
    ).toEqual({ ok: false, code: "service_unavailable" });
    expect(await cashoutFetch("/x", { method: "GET" }, reply(504, null))).toMatchObject({
      code: "service_unavailable",
    });
  });
});

describe("cancel keys", () => {
  it("a renewed cancel challenge gets a new idempotency key; a retry of the same keeps it", async () => {
    const port = memoryCashoutPort();
    // This order never closes, so status polling would spin on an instant sleep.
    port.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20)));
    let cancels = 0;
    port.cancel = async (body) => {
      port.cancels.push(body);
      cancels++;
      return { ok: false, code: "service_unavailable" };
    };
    port.status = async () => ({
      ok: true,
      data: {
        order_id: "0x" + "22".repeat(32),
        status: "awaiting_buyer",
        updated_at: "1",
        cancel_available: true,
        approval_state: "confirmed",
        execution_ready: true,
      },
    });
    renderFlow(port);
    fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.sign }));
    const cancel = await screen.findByRole("button", { name: CASHOUT_COPY.cancel });
    fireEvent.click(cancel);
    await waitFor(() => expect(cancels).toBe(1));
    fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.cancel }));
    await waitFor(() => expect(cancels).toBe(2));
    // Same challenge (no renewal served): same signed body, same key.
    expect(port.cancels[1]).toEqual(port.cancels[0]);
  });
});

describe("Claim while cashing out", () => {
  it("disables Claim for the payment a cash-out is open for", () => {
    const payment = testStealthPayment();
    render(
      <StealthClaims
        payments={[payment]}
        isClaiming={false}
        action="scan"
        busy={null}
        onAction={() => {}}
        walletAddress={WALLET}
        error={null}
        lastScannedBlock={null}
        hasScanned
        waiting={[]}
        onClaim={async () => ({ success: false })}
        onClaimAll={async () => ({ claimed: 0, failed: 0, pending: 0 })}
        cashOut={{ eligible: () => true, onCashOut: () => {}, active: payment }}
      />,
    );
    expect((screen.getByRole("button", { name: "Claim" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("open orders across reload", () => {
  const ORDER = "0x" + "22".repeat(32);
  const KEY = "xochi:stealth-cashout:orders:v1";
  const open = (cancelAvailable = true) => ({
    ok: true as const,
    data: {
      order_id: ORDER,
      status: "awaiting_buyer",
      updated_at: "1",
      cancel_available: cancelAvailable,
      approval_state: "confirmed",
      execution_ready: true,
    },
  });

  afterEach(() => localStorage.clear());

  it("saves only what resume needs, and resumes tracking after a reload", async () => {
    const first = memoryCashoutPort();
    first.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20)));
    const status = first.status.bind(first);
    first.status = async (body) =>
      first.submits.some((s) => s.phase === "execute") ? open() : status(body);
    renderFlow(first);
    fireEvent.click(await screen.findByRole("button", { name: CASHOUT_COPY.sign }));
    await screen.findByRole("button", { name: CASHOUT_COPY.cancel });

    const raw = localStorage.getItem(KEY)!;
    const record = JSON.parse(raw)[ORDER];
    expect(record).toEqual({
      orderId: ORDER,
      statusToken: "test-token",
      paymentRef: source().paymentRef,
      quoteHash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      quoteExpiresAt: expect.stringMatching(/^[0-9]+$/),
      originChainId: 8453,
    });
    // Never the key, the payout account, the stealth address or a wallet.
    expect(raw).not.toContain(source().stealthPrivHex.slice(2));
    expect(raw).not.toContain("@me");
    expect(raw).not.toContain(TEST_STEALTH_ADDRESS.slice(2));

    // Reload: a fresh flow and port, nothing in memory but storage.
    cleanup();
    const second = memoryCashoutPort();
    second.sleep = first.sleep;
    const tokens: string[] = [];
    second.status = async (body) => {
      tokens.push(body.status_token);
      return tokens.length < 2
        ? open()
        : { ...open(), data: { ...open().data, status: "delivered" } };
    };
    render(
      <StealthCashoutFlow
        source={source()}
        refundMetaAddress={TEST_META}
        config={TEST_CASHOUT_CONFIG}
        port={second}
        rails={RAILS}
        onClose={() => {}}
      />,
    );
    // Resumed straight into tracking: no form, no new prepare.
    expect(screen.queryByRole("button", { name: CASHOUT_COPY.getQuote })).toBe(null);
    await screen.findByText("Listed");
    expect(tokens[0]).toBe("test-token");
    expect(second.prepares).toEqual([]);
    // Cancel works from the record (quote hash and expiry) after a reload.
    expect(screen.getByRole("button", { name: CASHOUT_COPY.cancel })).toBeTruthy();
    // Removed at a terminal status.
    await screen.findByText("Paid out");
    await waitFor(() => expect(localStorage.getItem(KEY)).toBe(null));
  });

  it("ignores malformed records and survives storage that throws", async () => {
    const { findCashoutOrder, saveCashoutOrder } = await import("./cashoutOrders.js");
    localStorage.setItem(KEY, JSON.stringify({ [ORDER]: { orderId: ORDER, statusToken: "" } }));
    expect(findCashoutOrder(source().paymentRef)).toBe(null);
    localStorage.setItem(KEY, "{not json");
    expect(findCashoutOrder(source().paymentRef)).toBe(null);
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    try {
      expect(() =>
        saveCashoutOrder({
          orderId: ORDER,
          statusToken: "t",
          paymentRef: source().paymentRef,
          quoteHash: "0x" + "ab".repeat(32),
          quoteExpiresAt: "1",
          originChainId: 8453,
        }),
      ).not.toThrow();
    } finally {
      Storage.prototype.setItem = set;
    }
  });
});
