// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress, type Address } from "viem";
import {
  computeMetaAddressFromKeys,
  deriveStealthKeys,
  deriveStealthScheme1Keys,
  encodeMetaAddress,
} from "@xochi/signer";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";
import { HOLD_MS } from "../../components/HoldButton.js";
import { privateDestination, type HeldPayment } from "../../lib/restealth.js";
import { markStealthClaim } from "../../lib/stealthClaimMarks.js";
import { heldMoveStub, type StubOptions } from "../../test/heldMoveStub.js";
import type { HeldMoveFlags } from "../../lib/heldMove/capabilities.js";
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
    getBlock: async () => ({ timestamp: chain.time }),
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
    arriving: [],
    getHeldKeys: () => keys,
    authority: {},
    keysReady: true,
    hasScanned: true,
    scanError: null,
    preparePayout: vi.fn(),
    confirmPayout: vi.fn(),
    discardPayout: vi.fn(),
    ...overrides,
  } satisfies StealthFundsSendProps["claim"];
}

const ON: HeldMoveFlags = { heldMove: true, heldMoveAnnouncement: true, claimAnnouncement: true };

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
        arriving: [{ chainId: 8453, token: USDC, amount: "12000000" }],
      }),
    );
    expect(screen.getByText("Separate from your wallet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send 20 USDC, Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send 1.25 USDC, Base" })).toBeTruthy();
    expect(screen.getByText("12 USDC")).toBeTruthy();
    expect(screen.getByText("Arriving")).toBeTruthy();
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

  it("shows the normal address when Riddler refuses a new one", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const { riddler } = mount({ refuseAnnounced: "recipient_cannot_move_token" });
    openSend();
    type("alice.eth");
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
    expect(screen.queryByText("New address each time")).toBeNull();
    expect(riddler.requests.prepare.map((request) => request.destination)).toContain(
      FRIEND.toLowerCase(),
    );
  });

  it("says a pasted Stealth address can't be sent when no new address is possible", async () => {
    resolve.mockResolvedValue(named(meta, undefined, meta));
    mount({ refuseAnnounced: "recipient_cannot_move_token" });
    openSend();
    type(meta);
    expect((await screen.findByRole("alert")).textContent).toBe("Can't be sent.");
    expect(sendButton()).toHaveProperty("disabled", true);
  });

  it("warns that an address paid before links both, with an invite and hold to send", async () => {
    markStealthClaim(FRIEND);
    resolve.mockResolvedValue(named("bob.eth", FRIEND));
    mount();
    openSend();
    type("bob.eth");
    expect(await screen.findByText("Links to your last payment.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invite to Stealth" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hold to send" })).toBeTruthy();
  });

  it("uses the refusal words and remembers them on the list", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ refuse: { code: "daily_budget_exhausted", retryAfter: 3600 } });
    openSend();
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Try tomorrow (limit resets at 00:00 UTC)",
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Try tomorrow")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send 20 USDC/ })).toBeNull();
  });

  it("keeps the payment and names the fee taken when the move fails on-chain", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND));
    mount({ outcomes: [{ status: "reverted", feeCharged: 12_000n }] });
    openSend();
    type("alice.eth");
    await screen.findByRole("button", { name: getAddress(FRIEND) });
    fireEvent.click(sendButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Your payment is still here. Fee taken: 0.012 USDC",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("textbox", { name: "Name or address" })).toBeTruthy();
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
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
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
    mount({}, claim, { ...ON, claimAnnouncement: false });
    openSend(/^Send 1\.25 USDC/);
    type("alice.eth");
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
    expect(screen.getByText("Free")).toBeTruthy();
    fireEvent.click(sendButton());
    expect(await screen.findByText("Sent 1.25 USDC")).toBeTruthy();
    expect(claim.confirmPayout).toHaveBeenCalledExactlyOnceWith(
      review,
      payment,
      getAddress(FRIEND),
    );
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

  it.each(["chain_unsupported", "recipient_cannot_move_token"])(
    "shows the normal address when the claim can't announce (%s)",
    async (reason) => {
      resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
      const claim = payoutClaim((destination, announcement) =>
        announcement ? refusedWith(reason) : { success: true, data: reviewFor(destination) },
      );
      mount({}, claim);
      openSend(/^Send 1\.25 USDC/);
      type("alice.eth");
      expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
      expect(screen.queryByText("New address each time")).toBeNull();
      expect(vi.mocked(claim.preparePayout).mock.calls.at(-1)?.slice(1)).toEqual([
        getAddress(FRIEND),
      ]);
    },
  );

  it.each([
    ["announcement_invalid", "Can't be sent."],
    ["announcement_unchecked", "Try later."],
  ])("says %s in the held move's words", async (reason, words) => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const claim = payoutClaim(() => refusedWith(reason));
    mount({}, claim);
    openSend(/^Send 1\.25 USDC/);
    type("alice.eth");
    expect((await screen.findByRole("alert")).textContent).toBe(words);
    expect(claim.preparePayout).toHaveBeenCalledTimes(1);
  });

  it("pays the normal address, shown, until Riddler says claimAnnouncement", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const claim = payoutClaim((destination) => ({ success: true, data: reviewFor(destination) }));
    mount({}, claim, { ...ON, claimAnnouncement: false });
    openSend(/^Send 1\.25 USDC/);
    type("alice.eth");
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
    expect(screen.queryByText("New address each time")).toBeNull();
    expect(vi.mocked(claim.preparePayout).mock.calls.every((call) => call.length === 2)).toBe(true);
  });
});

describe("capabilities", () => {
  it("offers no held move until Riddler says heldMove", () => {
    mount({}, claimOf(), { ...ON, heldMove: false });
    expect(screen.getByText("Can't be sent.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send 20 USDC/ })).toBeNull();
  });

  it("pays the normal address, shown, until Riddler says heldMoveAnnouncement", async () => {
    resolve.mockResolvedValue(named("alice.eth", FRIEND, meta));
    const { riddler } = mount({}, claimOf(), { ...ON, heldMoveAnnouncement: false });
    openSend();
    type("alice.eth");
    expect(await screen.findByRole("button", { name: getAddress(FRIEND) })).toBeTruthy();
    expect(screen.queryByText("New address each time")).toBeNull();
    expect(riddler.requests.prepare.every((request) => !request.announcement)).toBe(true);
  });

  it("says a pasted Stealth address can't be sent without heldMoveAnnouncement", async () => {
    resolve.mockResolvedValue(named(meta, undefined, meta));
    mount({}, claimOf(), { ...ON, heldMoveAnnouncement: false });
    openSend();
    type(meta);
    expect((await screen.findByRole("alert")).textContent).toBe("Can't be sent.");
  });
});

describe("own wallet", () => {
  async function toMyWallet(stub: Partial<StubOptions> = {}) {
    const mounted = mount(stub);
    openSend();
    fireEvent.click(screen.getByRole("button", { name: "My wallet" }));
    expect(await screen.findByText("Publicly links your wallet.")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Name or address" })).toHaveProperty(
      "value",
      "My wallet",
    );
    return mounted;
  }

  it("checks the final address: a typed own address gets the warning too", async () => {
    resolve.mockResolvedValue(named(WALLET, WALLET));
    mount();
    openSend();
    type(WALLET);
    expect(await screen.findByText("Publicly links your wallet.")).toBeTruthy();
  });

  it("gives keyboard and screen-reader users a confirm step", async () => {
    const { riddler } = await toMyWallet();
    fireEvent.click(screen.getByRole("button", { name: "Hold to send" }));
    expect(riddler.requests.submit).toHaveLength(0);
    const confirm = screen.getByRole("button", { name: "Send" });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(confirm, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Hold to send" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Sent 19.99 USDC")).toBeTruthy();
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
