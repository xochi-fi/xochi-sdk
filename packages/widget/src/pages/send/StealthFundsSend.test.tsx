// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress, type Address } from "viem";
import {
  computeMetaAddressFromKeys,
  deriveStealthKeys,
  deriveStealthScheme1Keys,
  encodeMetaAddress,
  ERC5564_NATIVE_TOKEN,
} from "@xochi/signer";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";
import { HOLD_MS } from "../../components/HoldButton.js";
import { CONFIRM_GUARD_MS } from "./stealth/HoldToSend.js";
import { privateDestination, type HeldPayment } from "../../lib/restealth.js";
import { markStealthClaim } from "../../lib/stealthClaimMarks.js";
import { heldMoveStub, type StubOptions } from "../../test/heldMoveStub.js";
import type { HeldMoveFlags } from "../../lib/heldMove/capabilities.js";
import { markSent } from "../../lib/stealthSent.js";
import { heldId } from "./stealth/rows.js";
import { StealthFundsSend, type StealthFundsSendProps } from "./StealthFundsSend.js";

const rpc = vi.hoisted(() => ({ mainnetClient: {}, clientFor: () => undefined }));
const resolve = vi.hoisted(() => vi.fn());
const balance = vi.hoisted(() => ({ value: 0n }));
const chain = vi.hoisted(() => ({ time: 0n, nonce: 0n }));
const CONFIG = vi.hoisted(() => ({
  chains: [{ id: 8453, nativeCurrency: { symbol: "ETH", decimals: 18 } }],
}));

vi.mock("../../lib/recipient/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/recipient/index.js")>()),
  resolveRecipient: resolve,
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({ isConnected: true, address: WALLET }),
  useConfig: () => CONFIG,
}));
vi.mock("@wagmi/core", () => ({
  getPublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "getNonce" ? chain.nonce : balance.value,
    getBalance: async () => balance.value,
    getBlock: async () => ({ number: 100n, timestamp: chain.time }),
  }),
}));
vi.mock("./useSendRecipient.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useSendRecipient.js")>()),
  useRecipientDeps: () => rpc,
}));

const WALLET: Address = "0x7be4c09f000000000000000000000000d35a21c8";
const FRIEND: Address = "0x52c1a7d000000000000000000000000061d29a0e";
const SOURCE = "0x2222222222222222222222222222222222222222";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const keys = deriveStealthKeys(`0x${"1b".repeat(65)}`);
const meta = encodeMetaAddress(
  computeMetaAddressFromKeys(deriveStealthScheme1Keys(new Uint8Array(32).fill(9)), 1),
);
const held: HeldPayment = {
  chainId: 8453,
  address: privateDestination(keys, SOURCE).toLowerCase(),
  source: SOURCE,
  token: USDC,
  amount: 20_000_000n,
};
const payment: ChainStealthPayment = {
  chainId: 8453,
  tokenAddress: USDC,
  amount: "1250000",
  stealthPrivKey: new Uint8Array(),
  announcement: {
    schemeId: 1,
    stealthAddress: SOURCE,
    caller: SOURCE,
    ephemeralPubKey: "0x",
    metadata: "0x",
    blockNumber: 1,
    txHash: "0x1234",
    logIndex: 0,
  },
};

const named = (name: string, address?: Address, stealth?: string) => ({
  status: "resolved",
  recipient: {
    kind: stealth && !address ? "stealth_meta" : "ens",
    input: name,
    ...(address && { name, address }),
    ...(stealth && { stealthMetaAddress: stealth }),
  },
});

function claimOf(overrides: Partial<StealthFundsSendProps["claim"]> = {}) {
  return {
    payments: [],
    settledPayments: new Set<ChainStealthPayment>(),
    held: [held],
    moved: [],
    arriving: [],
    getHeldKeys: () => keys,
    authority: { revoked: false },
    keysReady: true,
    hasScanned: true,
    scanError: null,
    preparePayout: vi.fn(),
    confirmPayout: vi.fn(),
    discardPayout: vi.fn(),
    ...overrides,
  } satisfies StealthFundsSendProps["claim"];
}

const ON: HeldMoveFlags = {
  heldMove: true,
  heldMoveAnnouncement: true,
  claimAnnouncement: true,
  heldCashout: false,
  heldCashoutWithdraw: false,
  cashoutTerms: null,
  withdrawTerms: null,
};

function mount(stub: Partial<StubOptions> = {}, claim = claimOf(), flags = ON) {
  balance.value = held.amount;
  const riddler = heldMoveStub({ balance: held.amount, ...stub });
  const scan = vi.fn();
  const onShare = vi.fn();
  const view = render(
    <StealthFundsSend
      claim={claim}
      scan={scan}
      scanning={false}
      onShare={onShare}
      flags={flags}
      heldPost={riddler.post}
    />,
  );
  return { riddler, scan, onShare, claim, view };
}

const openSend = (name = /^Send 20 USDC/) => fireEvent.click(screen.getByRole("button", { name }));
const type = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Name or address" }), { target: { value } });
const sendButton = () => screen.getByRole("button", { name: "Send" });

beforeEach(() => {
  localStorage.clear();
  chain.time = 0n;
  chain.nonce = 0n;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("list", () => {
  it("lists held and claimable payments in one list, with arriving ones", () => {
    mount(
      {},
      claimOf({
        payments: [payment],
        arriving: [
          {
            chainId: 8453,
            token: USDC,
            amount: "12123456",
            id: "pending",
            status: "waiting",
            checkedAt: Date.now(),
          },
        ],
      }),
    );
    expect(screen.queryByText("Separate from your wallet.")).toBeNull();
    expect(screen.getByRole("heading", { name: "Stealth" }).className).toBe("sr-only");
    expect(screen.getByRole("button", { name: "Send 20 USDC, Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send 1.25 USDC, Base" })).toBeTruthy();
    expect(screen.getByText("12.123456 USDC")).toBeTruthy();
    expect(screen.getByText("Waiting for confirmation")).toBeTruthy();
    expect(screen.queryByText(/Ethereum/)).toBeNull();
  });

  it("keeps a failed check read-only and retryable without unlocking other payments", () => {
    const { scan } = mount(
      {},
      claimOf({
        hasScanned: false,
        scanError: "Scan incomplete",
        payments: [payment],
        arriving: [
          { id: "pending", chainId: 42161, status: "failed", checkedAt: Date.now() - 120000 },
        ],
      }),
    );
    expect(screen.getByText("Couldn’t check status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(scan).toHaveBeenCalledOnce();
  });

  it.each([
    { reason: "a different network failed", scanError: "Arbitrum unavailable" },
    { reason: "only history was scanned", scanError: null },
  ])("explains the complete-scan gate when $reason", ({ scanError }) => {
    const { scan } = mount(
      {},
      claimOf({
        hasScanned: false,
        scanError,
        payments: [payment],
        arrivalFor: () => ({
          id: "payout",
          chainId: 8453,
          token: USDC,
          amount: payment.amount,
          status: "ready",
          checkedAt: Date.now(),
        }),
      }),
    );
    expect(screen.getByText("Balance verified")).toBeTruthy();
    expect(screen.getByText(/Send needs a complete scan/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(scan).toHaveBeenCalledOnce();
  });

  it("opens the Send form only for an eligible arrival", () => {
    mount(
      {},
      claimOf({
        held: [],
        payments: [payment],
        arrivalFor: () => ({
          id: "payout",
          chainId: 8453,
          token: USDC,
          amount: payment.amount,
          status: "ready",
          checkedAt: Date.now(),
        }),
      }),
    );
    expect(screen.getByText("Ready to send")).toBeTruthy();
    fireEvent.click(sendButton());
    expect(screen.getByRole("textbox", { name: "Name or address" })).toBeTruthy();
  });

  it("asks to unlock, then scans", () => {
    const { scan } = mount({}, claimOf({ keysReady: false }));
    expect(screen.getByText("Sign to unlock. Free.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(scan).toHaveBeenCalledOnce();
  });

  it("offers the address when there is nothing to send", () => {
    const { onShare } = mount({}, claimOf({ held: [] }));
    expect(screen.getByText("No payments yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Share address" }));
    expect(onShare).toHaveBeenCalledOnce();
  });
});

describe("a held payment picked in Claims", () => {
  const pick = (claim = claimOf(), flags = ON) => {
    const shown = vi.fn();
    const onReturn = vi.fn();
    render(
      <StealthFundsSend
        claim={claim}
        scan={vi.fn()}
        scanning={false}
        flags={flags}
        heldPost={heldMoveStub({ balance: held.amount }).post}
        selected={held}
        onSelectedShown={shown}
        onReturn={onReturn}
      />,
    );
    expect(shown).toHaveBeenCalledOnce();
    return { onReturn };
  };

  it("opens its Send screen", () => {
    pick(claimOf({ held: [{ ...held, address: FRIEND, amount: 7_000_000n }, held] }));
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Send 20 USDC, Base" }),
    );
  });

  it("opens its Send screen after an incomplete or older-payments scan", () => {
    pick(claimOf({ hasScanned: false }));
    expect(screen.getByRole("heading", { name: "Send 20 USDC, Base" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Unlock" })).toBeNull();
  });

  it("goes back to Claims, but a payment opened from the list goes back to the list", () => {
    const { onReturn } = pick();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onReturn).toHaveBeenCalledOnce();
    cleanup();
    mount();
    openSend();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Send 20 USDC, Base" })).toBeTruthy();
  });

  it("stays on the list, with focus on its title, while it is being sent", () => {
    markSent(heldId(held), {});
    pick();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Stealth" }));
    expect(screen.getByText("Sending")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("stays on the list when held moves are off or the keys are locked", () => {
    pick(claimOf(), { ...ON, heldMove: false });
    expect(screen.getByText("Try later.")).toBeTruthy();
    cleanup();
    pick(claimOf({ keysReady: false }));
    expect(screen.getByRole("button", { name: "Unlock" })).toBeTruthy();
  });
});

describe("send", () => {
  it("keeps Send disabled until the address and fee are known, then sends", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const { riddler } = mount();
    openSend();
    expect(sendButton()).toHaveProperty("disabled", true);
    type("alice.eth");
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
    expect(screen.getByText("0.01 USDC")).toBeTruthy();
    expect(screen.getByText("19.99 USDC")).toBeTruthy();
    expect(screen.getByText("Must accept USDC on Base.")).toBeTruthy();
    expect(riddler.requests.prepare[0]?.announcement).toBeUndefined();
    balance.value = 4_000n;
    fireEvent.click(sendButton());
    expect(await screen.findByText("Sent 19.99 USDC")).toBeTruthy();
    expect(screen.getByText("To alice.eth")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View" })).toBeTruthy();
    expect(riddler.requests.submit).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByText("0.004 USDC")).toBeTruthy();
    expect(screen.getByText("Too small")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send 0\.004 USDC/ })).toBeNull();
  });

  it("says when no wallet is found", async () => {
    resolve.mockResolvedValue({ status: "not_found", reason: "x" });
    mount();
    openSend();
    type("alise.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("No wallet found.");
    expect(
      screen.getByRole("textbox", { name: "Name or address" }).getAttribute("aria-invalid"),
    ).toBe("true");
    expect(sendButton()).toHaveProperty("disabled", true);
  });

  it("pays a new one-time address when the recipient has Stealth", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const { riddler } = mount();
    openSend();
    type("alice.eth");
    expect(await screen.findByText("New address each time")).toBeTruthy();
    expect(screen.queryByRole("button", { name: getAddress(FRIEND) })).toBeNull();
    const [request] = riddler.requests.prepare;
    expect(request?.announcement).toBeDefined();
    expect(request?.destination).not.toBe(FRIEND.toLowerCase());
    fireEvent.click(sendButton());
    expect(await screen.findByText("Sent 19.99 USDC")).toBeTruthy();
  });

  it.each(["recipient_cannot_move_token", "chain_unsupported", "announcement_invalid"] as const)(
    "never falls back to the public address when Riddler refuses a new one (%s)",
    async (code) => {
      resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
      const { riddler } = mount({ refuseAnnounced: code });
      openSend();
      type("alice.eth");
      expect((await screen.findByRole("alert")).textContent).toBe("Can't pay this address.");
      expect(sendButton()).toHaveProperty("disabled", true);
      expect(screen.queryByRole("button", { name: getAddress(FRIEND) })).toBeNull();
      expect(riddler.requests.prepare).toHaveLength(1);
      expect(riddler.requests.prepare[0]?.destination).not.toBe(FRIEND.toLowerCase());
    },
  );

  it("says a pasted Stealth address can't be paid when no new address is possible", async () => {
    resolve.mockResolvedValue(named(meta, undefined, meta));
    mount({ refuseAnnounced: "recipient_cannot_move_token" });
    openSend();
    type(meta);
    expect((await screen.findByRole("alert")).textContent).toBe("Can't pay this address.");
    expect(sendButton()).toHaveProperty("disabled", true);
  });

  it("warns that an address paid before links both, with an invite and hold to send", async () => {
    markStealthClaim(FRIEND);
    resolve.mockResolvedValue(named("bob.eth", FRIEND));
    mount();
    openSend();
    type("bob.eth");
    expect(await screen.findByText("Links to last payment.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invite a friend" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hold to send" })).toBeTruthy();
  });

  it("uses the refusal words and remembers them on the list", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ refuse: { code: "daily_budget_exhausted", retryAfter: 3600 } });
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Try tomorrow.");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Try tomorrow")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send 20 USDC/ })).toBeNull();
  });

  it("lets Try tomorrow expire at 00:00 UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 23, 23, 59, 59, 800) });
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ refuse: { code: "daily_budget_exhausted", retryAfter: 60 } });
    openSend();
    type("alice.eth");
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Try tomorrow")).toBeTruthy();
    vi.setSystemTime(Date.UTC(2026, 11, 24, 0, 0, 1));
    expect(
      await screen.findByRole("button", { name: /^Send 20 USDC/ }, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByText("Try tomorrow")).toBeNull();
  });

  it("does not turn Fees are high into Too small on the list", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ refuse: { code: "fee_too_high" } });
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Fees are high. Try later.");
    // A high fee may pass: Send is Try again, and pressing it keeps the keyboard's place.
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name or address" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByText("Too small")).toBeNull();
    expect(screen.getByRole("button", { name: /^Send 20 USDC/ })).toBeTruthy();
  });

  it("turns Send into Try again for a refusal that may pass, and says Offline.", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const { riddler } = mount({ refuse: { code: "rate_limited" } });
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Try later.");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(riddler.requests.prepare).toHaveLength(2));
  });

  it("keeps the payment and names the fee taken when the move fails on-chain", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ outcomes: [{ status: "reverted", feeCharged: 12_000n }] });
    openSend();
    type("alice.eth");
    await screen.findByRole("button", { name: getAddress(FRIEND) });
    fireEvent.click(sendButton());
    expect((await screen.findByRole("alert")).textContent).toBe("Still here, minus 0.012 USDC.");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Not sent" })),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    // The recipient is kept.
    expect(screen.getByRole("textbox", { name: "Name or address" })).toHaveProperty(
      "value",
      "alice.eth",
    );
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
  });

  it("says offline after Send and keeps the row Sending across a reload", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const { view, claim } = mount({ offline: "submit" });
    openSend();
    type("alice.eth");
    await screen.findByRole("button", { name: getAddress(FRIEND) });
    fireEvent.click(sendButton());
    expect((await screen.findByRole("status")).textContent).toBe("Offline. Don't send again.");
    view.unmount();
    const reload = () =>
      render(<StealthFundsSend claim={claim} scan={vi.fn()} scanning={false} flags={ON} />);
    const again = reload();
    expect(screen.getByText("Sending")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send 20 USDC/ })).toBeNull();
    chain.time = 1_766_000_300n;
    again.unmount();
    reload();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Sending")).toBeTruthy();
    cleanup();
    chain.time = 1_766_000_301n;
    reload();
    expect(await screen.findByRole("button", { name: /^Send 20 USDC/ })).toBeTruthy();
    expect(screen.queryByText("Sending")).toBeNull();
  });

  it("shows Not sent when the op was never broadcast", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ serveSubmit: () => ({ status: 422, body: { error: { code: "bundler_refused" } } }) });
    openSend();
    type("alice.eth");
    await screen.findByRole("button", { name: getAddress(FRIEND) });
    fireEvent.click(sendButton());
    expect((await screen.findByRole("alert")).textContent).toBe("Your payment is still here.");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: /^Send 20 USDC/ })).toBeTruthy();
  });

  it("keeps Sending after a 410 until validUntil passes", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const { view, claim } = mount({
      serveSubmit: () => ({ status: 410, body: { error: { code: "prepare_expired" } } }),
    });
    openSend();
    type("alice.eth");
    await screen.findByRole("button", { name: getAddress(FRIEND) });
    fireEvent.click(sendButton());
    expect((await screen.findByRole("status")).textContent).toBe("Don't send again.");
    view.unmount();
    chain.time = 1_766_000_301n;
    render(<StealthFundsSend claim={claim} scan={vi.fn()} scanning={false} flags={ON} />);
    expect(await screen.findByRole("button", { name: /^Send 20 USDC/ })).toBeTruthy();
  });

  it("keeps a native move Sending until the EntryPoint nonce moves", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const native = {
      ...held,
      token: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      amount: 10n ** 16n,
    };
    const { view, claim } = mount(
      { mode: "native", feeCap: 10n ** 14n, balance: native.amount, offline: "submit" },
      claimOf({ held: [native] }),
    );
    balance.value = native.amount;
    openSend(/^Send 0\.01 ETH/);
    type("alice.eth");
    await screen.findByRole("button", { name: getAddress(FRIEND) });
    fireEvent.click(sendButton());
    await screen.findByText("Offline. Don't send again.");
    view.unmount();
    chain.time = 2_000_000_000n;
    const reload = () =>
      render(<StealthFundsSend claim={claim} scan={vi.fn()} scanning={false} flags={ON} />);
    reload();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Sending")).toBeTruthy();
    cleanup();
    chain.nonce = 1n;
    reload();
    expect(await screen.findByRole("button", { name: /^Send 0\.01 ETH/ })).toBeTruthy();
  });

  it("offers no Send for a held row worth less than a move costs", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const small = {
      ...held,
      address: privateDestination(keys, FRIEND).toLowerCase(),
      amount: 150_000n,
    };
    mount({}, claimOf({ held: [held, small] }));
    expect(screen.getByRole("button", { name: "Send 0.15 USDC, Base" })).toBeTruthy();
    openSend();
    type("alice.eth");
    await screen.findByText("0.01 USDC");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Too small")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send 0.15 USDC, Base" })).toBeNull();
  });

  it("sends a claimable payment to a plain address through the payout claim", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const review = {
      destination: getAddress(FRIEND),
      chainId: 8453,
      token: USDC,
      amount: 1_250_000n,
      fee: 0n,
      expiresAt: Date.now() + 60_000,
    };
    const claim = claimOf({
      held: [],
      payments: [payment],
      preparePayout: vi.fn(async () => ({ success: true as const, data: review })),
      confirmPayout: vi.fn(async () => ({ success: true, txHash: `0x${"ef".repeat(32)}` })),
    });
    mount({}, claim);
    openSend(/^Send 1\.25 USDC/);
    type("alice.eth");
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
    expect(screen.getByText("Free")).toBeTruthy();
    // A free send arrives whole: no Arrives line.
    expect(screen.queryByText("Arrives")).toBeNull();
    fireEvent.click(sendButton());
    expect(await screen.findByText("Sent 1.25 USDC")).toBeTruthy();
    expect(claim.confirmPayout).toHaveBeenCalledExactlyOnceWith(
      review,
      payment,
      getAddress(FRIEND),
    );
  });
});

describe("sponsoring off (production starts self-pay only)", () => {
  it("quotes a held USDC row as a self-pay move, the fee from the payment, and offers Send", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const { riddler } = mount({ mode: "self_pay", feeCap: 10_000n });
    openSend();
    type("alice.eth");
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
    expect(screen.getByText("Arrives")).toBeTruthy();
    expect(screen.getByText("19.99 USDC")).toBeTruthy();
    expect(sendButton()).toHaveProperty("disabled", false);
    expect(riddler.requests.prepare).toHaveLength(1);
    expect(riddler.requests.prepare[0]).toMatchObject({ chainId: 8453, token: USDC.toLowerCase() });
  });

  it("refuses a token that cannot pay its own fee with Can't be sent. and no Send", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    const { riddler } = mount({ refuse: { code: "sponsorship_unavailable" } });
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Can't be sent.");
    expect(sendButton()).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText(/public/i)).toBeNull();
    expect(riddler.requests.submit).toHaveLength(0);
  });
});

describe("second critique", () => {
  it("ignores a held Enter's repeats on the confirm step", async () => {
    resolve.mockResolvedValue(named(WALLET, WALLET));
    mount();
    openSend();
    fireEvent.click(screen.getByRole("button", { name: "My wallet" }));
    await screen.findByText("Publicly links wallet.");
    fireEvent.click(screen.getByRole("button", { name: "Hold to send" }));
    const confirm = screen.getByRole("button", { name: "Send" });
    // fireEvent returns false when the press was cancelled.
    expect(fireEvent.keyDown(confirm, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(confirm, { key: "Enter" })).toBe(true);
  });

  it("can't pay a recipient whose Stealth registration can't be read", async () => {
    resolve.mockResolvedValue({
      status: "resolved",
      recipient: {
        kind: "ens",
        input: "alice.eth",
        name: "alice.eth",
        address: FRIEND,
        stealthUnreadable: true,
      },
    });
    const { riddler } = mount();
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Can't pay this address.");
    expect(sendButton()).toHaveProperty("disabled", true);
    expect(riddler.requests.prepare).toHaveLength(0);
  });

  it("says Try later. when the lookup fails outright", async () => {
    resolve.mockResolvedValue({ status: "unavailable", reason: "x" });
    mount();
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Try later.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows a pasted Stealth address on Sent, whole on tap", async () => {
    resolve.mockResolvedValue(named(meta, undefined, meta));
    mount();
    openSend();
    type(meta);
    await screen.findByText("New address each time");
    fireEvent.click(sendButton());
    const sent = await screen.findByRole("button", { name: meta });
    expect(sent.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(sent);
    expect(sent.textContent).toBe(meta);
  });
});

describe("focus, progress and amounts", () => {
  it("moves focus to each new screen's heading, not on first render", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount();
    expect(document.activeElement).toBe(document.body);
    openSend();
    expect(document.activeElement?.tagName).toBe("H2");
    expect(document.activeElement?.textContent).toMatch(/^Send 20 USDC/);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Stealth" }));
  });

  it("shows a progress bar, named for screen readers, while it looks up", async () => {
    let answer: (value: unknown) => void = () => undefined;
    resolve.mockReturnValue(new Promise((done) => (answer = done)));
    mount();
    openSend();
    type("alice.eth");
    const bar = await screen.findByRole("progressbar");
    expect(bar.getAttribute("aria-labelledby")).toBe(
      screen.getByRole("textbox", { name: "Name or address" }).id,
    );
    answer(named("alice.eth", FRIEND));
    await screen.findByRole("button", { name: getAddress(FRIEND) });
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("says Offline. when the lookup can't reach the network", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ offline: true });
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Offline.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shortens a long amount to 6 significant digits, whole on tap", () => {
    const eth: HeldPayment = {
      ...held,
      token: ERC5564_NATIVE_TOKEN,
      amount: 1_234_567_890_123_456_789n,
    };
    balance.value = eth.amount;
    render(
      <StealthFundsSend
        claim={claimOf({ held: [eth] })}
        scan={vi.fn()}
        scanning={false}
        flags={ON}
        heldPost={heldMoveStub({ balance: eth.amount }).post}
      />,
    );
    const amount = screen.getByRole("button", { name: "1.234567890123456789 ETH" });
    expect(amount.textContent).toBe("1.23456 ETH");
    fireEvent.click(amount);
    expect(amount.textContent).toBe("1.234567890123456789 ETH");
    expect(
      screen.getByRole("button", { name: "Send 1.234567890123456789 ETH, Base" }),
    ).toBeTruthy();
  });
});

describe("claimable payout to a Stealth recipient", () => {
  const reviewFor = (destination: Address) => ({
    destination,
    chainId: 8453,
    token: USDC,
    amount: 1_250_000n,
    fee: 0n,
    expiresAt: Date.now() + 60_000,
  });
  const payoutClaim = (
    prepare: (
      destination: Address,
      announcement?: { ephemeralPubKey: string; viewTag: number },
    ) => Awaited<ReturnType<StealthFundsSendProps["claim"]["preparePayout"]>>,
  ) =>
    claimOf({
      held: [],
      payments: [payment],
      preparePayout: vi.fn(async (_payment, destination, announcement) =>
        prepare(destination, announcement),
      ),
      confirmPayout: vi.fn(async () => ({ success: true, txHash: `0x${"ef".repeat(32)}` })),
    });
  const refusedWith = (errorCategory: string) => ({
    success: false as const,
    error: "refused",
    errorCategory,
  });

  it("pays a new one-time address and announces it", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const claim = payoutClaim((destination) => ({ success: true, data: reviewFor(destination) }));
    mount({}, claim);
    openSend(/^Send 1\.25 USDC/);
    type("alice.eth");
    expect(await screen.findByText("New address each time")).toBeTruthy();
    const [[, destination, announcement]] = vi.mocked(claim.preparePayout).mock.calls as [
      [ChainStealthPayment, Address, { ephemeralPubKey: string; viewTag: number }],
    ];
    expect(destination.toLowerCase()).not.toBe(FRIEND.toLowerCase());
    expect(announcement.ephemeralPubKey).toMatch(/^0x0[23][0-9a-f]{64}$/u);
    expect(announcement.viewTag).toBeGreaterThanOrEqual(0);
    fireEvent.click(sendButton());
    expect(await screen.findByText("Sent 1.25 USDC")).toBeTruthy();
    expect(claim.confirmPayout).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ destination }),
      payment,
      destination,
    );
  });

  it.each(["chain_unsupported", "recipient_cannot_move_token", "announcement_invalid"])(
    "never falls back to the public address when the claim can't announce (%s)",
    async (reason) => {
      resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
      const claim = payoutClaim((destination, announcement) =>
        announcement ? refusedWith(reason) : { success: true, data: reviewFor(destination) },
      );
      mount({}, claim);
      openSend(/^Send 1\.25 USDC/);
      type("alice.eth");
      expect((await screen.findByRole("alert")).textContent).toBe("Can't pay this address.");
      expect(sendButton()).toHaveProperty("disabled", true);
      expect(claim.preparePayout).toHaveBeenCalledTimes(1);
    },
  );

  it.each([["announcement_unchecked", "Try later."]])(
    "says %s in the held move's words",
    async (reason, words) => {
      resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
      const claim = payoutClaim(() => refusedWith(reason));
      mount({}, claim);
      openSend(/^Send 1\.25 USDC/);
      type("alice.eth");
      expect((await screen.findByRole("alert")).textContent).toBe(words);
      expect(claim.preparePayout).toHaveBeenCalledTimes(1);
    },
  );

  it("can't pay a Stealth recipient until Riddler says claimAnnouncement", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const claim = payoutClaim((destination) => ({ success: true, data: reviewFor(destination) }));
    mount({}, claim, { ...ON, claimAnnouncement: false });
    openSend(/^Send 1\.25 USDC/);
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Can't pay this address.");
    expect(sendButton()).toHaveProperty("disabled", true);
    expect(claim.preparePayout).not.toHaveBeenCalled();
  });
});

describe("capabilities", () => {
  it("offers no held move until Riddler says heldMove", () => {
    mount({}, claimOf(), { ...ON, heldMove: false });
    expect(screen.getByText("Try later.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send 20 USDC/ })).toBeNull();
  });

  it("can't pay a Stealth recipient until Riddler says heldMoveAnnouncement", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const { riddler } = mount({}, claimOf(), { ...ON, heldMoveAnnouncement: false });
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe("Can't pay this address.");
    expect(sendButton()).toHaveProperty("disabled", true);
    expect(riddler.requests.prepare).toHaveLength(0);
  });

  it("says a pasted Stealth address can't be paid without heldMoveAnnouncement", async () => {
    resolve.mockResolvedValue(named(meta, undefined, meta));
    mount({}, claimOf(), { ...ON, heldMoveAnnouncement: false });
    openSend();
    type(meta);
    expect((await screen.findByRole("alert")).textContent).toBe("Can't pay this address.");
  });
});

describe("own wallet", () => {
  async function toMyWallet(stub: Partial<StubOptions> = {}) {
    const mounted = mount(stub);
    openSend();
    fireEvent.click(screen.getByRole("button", { name: "My wallet" }));
    expect(await screen.findByText("Publicly links wallet.")).toBeTruthy();
    const field = screen.getByRole("textbox", { name: "Name or address" });
    expect(field).toHaveProperty("value", "My wallet");
    expect(document.activeElement).toBe(field);
    return mounted;
  }

  it("clears My wallet whole on the first edit", async () => {
    await toMyWallet();
    const field = screen.getByRole("textbox", { name: "Name or address" });
    fireEvent.change(field, { target: { value: "My walle" } });
    expect(field).toHaveProperty("value", "");
    expect(screen.queryByText("No wallet found.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "My wallet" }));
    await screen.findByText("Publicly links wallet.");
    fireEvent.change(field, { target: { value: "My walleta" } });
    expect(field).toHaveProperty("value", "a");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "My wallet" }));
    await screen.findByText("Publicly links wallet.");
    // Typed with the cursor at the start.
    fireEvent.change(field, { target: { value: "bMy wallet" } });
    expect(field).toHaveProperty("value", "b");
  });

  it("checks the final address: a typed own address gets the warning too", async () => {
    resolve.mockResolvedValue(named(WALLET, WALLET));
    mount();
    openSend();
    type(WALLET);
    expect(await screen.findByText("Publicly links wallet.")).toBeTruthy();
  });

  it("gives keyboard and screen-reader users a confirm step", async () => {
    const { riddler } = await toMyWallet();
    fireEvent.click(screen.getByRole("button", { name: "Hold to send" }));
    expect(riddler.requests.submit).toHaveLength(0);
    const confirm = screen.getByRole("button", { name: "Send" });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(confirm, { key: "Escape" });
    vi.useFakeTimers({ toFake: ["performance"] });
    fireEvent.click(screen.getByRole("button", { name: "Hold to send" }));
    // A double tap: the second lands on the confirm button within 0.5 s and is ignored.
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(riddler.requests.submit).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Send" }).className).toContain("send-secondary");
    vi.advanceTimersByTime(CONFIRM_GUARD_MS);
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Sent 19.99 USDC")).toBeTruthy();
    expect(screen.getByText("To My wallet")).toBeTruthy();
    // Focus moves in an effect after the Sent screen renders.
    await waitFor(() =>
      expect(document.activeElement).toBe(document.getElementById("stealth-sent-title")),
    );
  });

  it("sends nothing for a press that began before the quote", async () => {
    resolve.mockResolvedValue(named(WALLET, WALLET));
    const { riddler } = mount();
    openSend();
    fireEvent.click(screen.getByRole("button", { name: "My wallet" }));
    // Until the quote there is no hold, only an inactive Send.
    expect(screen.queryByRole("button", { name: "Hold to send" })).toBeNull();
    expect(sendButton()).toHaveProperty("disabled", true);
    fireEvent.pointerDown(sendButton(), { button: 0, pointerId: 1 });
    const hold = await screen.findByRole("button", { name: "Hold to send" });
    fireEvent.pointerUp(hold, { pointerId: 1 });
    fireEvent.click(hold);
    // At most the confirm step, which asks for its own click.
    screen.getByRole("button", { name: "Send" });
    expect(riddler.requests.submit).toHaveLength(0);
  });

  it("sends on a full hold and cancels when let go early", async () => {
    const { riddler } = await toMyWallet();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const hold = screen.getByRole("button", { name: "Hold to send" });
    fireEvent.pointerDown(hold, { button: 0, pointerId: 1 });
    expect(hold.textContent).toBe("Keep holding");
    act(() => vi.advanceTimersByTime(HOLD_MS / 2));
    fireEvent.pointerUp(hold, { pointerId: 1 });
    fireEvent.click(hold);
    expect(hold.textContent).toBe("Hold to send");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(riddler.requests.submit).toHaveLength(0);
    fireEvent.pointerDown(hold, { button: 0, pointerId: 1 });
    act(() => vi.advanceTimersByTime(HOLD_MS));
    vi.useRealTimers();
    expect(await screen.findByText("Sent 19.99 USDC")).toBeTruthy();
    expect(riddler.requests.submit).toHaveLength(1);
  });
});
