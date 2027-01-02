// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StealthClaims } from "../../../components/StealthClaims.js";
import { useStealthScanner, type HeldPayment } from "../../../hooks/useStealthScanner.js";
import { HELD_MOVE_OFF } from "../../../lib/heldMove/capabilities.js";
import type { PendingReads } from "../../../lib/heldMove/pending.js";
import { isDust, markSent, sentRecord } from "../../../lib/stealthSent.js";
import type { PrivatePeer } from "../../../ramp/offramp/privateSale.js";
import { StealthFundsSend } from "../StealthFundsSend.js";
import { saleRows, SALE_USDC } from "./cashout/saleRows.js";
import { useStealthSales, type StealthSales } from "./cashout/useStealthSales.js";
import { heldId } from "./rows.js";
import { useSendMarks, type SendMarks } from "./sendMarks.js";
import { useHeldSends } from "./useHeldSends.js";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const config = { chains: [{ id: 8453 }] };
let wallet: string | undefined;
let disconnect: () => void;
vi.mock("../../../wagmi.js", () => ({}));
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: wallet, isConnected: !!wallet }),
  useConfig: () => config,
}));
vi.mock("wagmi/actions", () => ({
  watchAccount: (_: unknown, { onChange }: { onChange: (account: { status: string }) => void }) => {
    disconnect = () => onChange({ status: "disconnected" });
    return () => undefined;
  },
}));
vi.mock("../../../hooks/useCapabilities.js", () => ({ useCapabilities: () => ({}) }));
vi.mock("./useStealthChains.js", () => ({
  useStealthChains: () => ({ reads, tokenInfo: () => SALE_USDC }),
}));

const row: HeldPayment = {
  chainId: 8453,
  address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  source: "0x3333333333333333333333333333333333333333",
  token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  amount: 20_459_842n,
};
const id = heldId(row);
const record = { sale: 40, until: 900, nonce: "3", left: "350000" };
const reads = {
  finalBlock: vi.fn<PendingReads["finalBlock"]>().mockResolvedValue({ number: 60n }),
  block: vi.fn(async () => ({ number: 77n, time: 950 })),
  nonce: vi.fn(async () => 4n),
  opened: vi.fn(async () => ["15443"]),
  balance: vi.fn(async () => 350_000n),
} satisfies PendingReads;
const peer = {
  escrow: "0x0000000000000000000000000000000000000000",
  terms: vi.fn(),
  opened: vi.fn(),
  openSales: vi.fn<PrivatePeer["openSales"]>().mockResolvedValue([]),
  facts: vi.fn(async () => ({
    remaining: "20009842",
    unmatched: "20009842",
    filled: "0",
    withdrawn: "0",
    swept: "0",
    activeIntents: 0,
    stopped: false,
    block: 77n,
  })),
} satisfies PrivatePeer;

beforeEach(() => {
  wallet = A;
  markSent(id, record);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

// Keep the owner of sales and balances mounted as Trade does. Only A's initial scan has a row.
function mount(send = false) {
  let sales: StealthSales;
  let marks: SendMarks;
  const track = vi.fn<StealthSales["track"]>();
  const setBalance = vi.fn<SendMarks["setBalance"]>();
  function Page({ visible, rows }: { visible: boolean; rows: HeldPayment[] }) {
    const { authority } = useStealthScanner({ keys: null });
    const scan = { authority, held: rows, moved: rows };
    sales = useStealthSales({ ...scan, watching: visible, peer });
    marks = useSendMarks();
    const shared = {
      sales: { ...sales, track: track.mockImplementation(sales.track) },
      marks: { ...marks, setBalance: setBalance.mockImplementation(marks.setBalance) },
      flags: HELD_MOVE_OFF,
    };
    const held = useHeldSends({ ...scan, ...shared, watching: visible && !send });
    if (!visible || !wallet) return null;
    if (send)
      return (
        <StealthFundsSend
          {...shared}
          claim={{
            ...scan,
            payments: [],
            settledPayments: new Set(),
            arriving: [],
            keysReady: true,
            hasScanned: true,
            scanError: null,
            getHeldKeys: vi.fn(),
            preparePayout: vi.fn(),
            confirmPayout: vi.fn(),
            discardPayout: vi.fn(),
          }}
          scan={vi.fn()}
          scanning={false}
        />
      );
    return (
      <StealthClaims
        authority={authority}
        walletAddress={wallet}
        payments={[]}
        waiting={[]}
        hasScanned
        isClaiming={false}
        action="scan"
        busy={null}
        error={null}
        scanError={null}
        onAction={vi.fn()}
        onClaim={vi.fn()}
        onClaimAll={vi.fn()}
        held={held.held}
        heldSendable={held.sendable}
        onSendHeld={vi.fn()}
        sales={saleRows(sales.sales, vi.fn())}
      />
    );
  }
  const view = render(<Page visible rows={[row]} />);
  return {
    show(address: string | undefined, visible = true, rows: HeldPayment[] = []) {
      wallet = address;
      view.rerender(<Page visible={visible} rows={rows} />);
    },
    untouched() {
      expect.soft(screen.queryByRole("button", { name: /^View/ })).toBeNull();
      expect.soft(screen.queryByText(/Selling/)).toBeNull();
      expect.soft(track).not.toHaveBeenCalled();
      expect.soft(setBalance).not.toHaveBeenCalled();
      expect.soft(sales.sales).toEqual([]);
      expect.soft(marks.balances.size).toBe(0);
      expect.soft(peer.facts).not.toHaveBeenCalled();
      expect.soft(isDust(id)).toBe(false);
    },
    track,
    setBalance,
  };
}

async function pending(send = false) {
  const opening = Promise.withResolvers<string[]>();
  reads.opened.mockReturnValueOnce(opening.promise);
  const page = mount(send);
  await act(async () => undefined);
  expect(reads.opened).toHaveBeenCalledWith(row, 40n, 60n);
  expect(peer.openSales).toHaveBeenCalledOnce();
  expect(screen.getByText("Sending")).toBeTruthy();
  return { ...page, release: () => act(async () => opening.resolve(["15443"])) };
}

it.each([
  { name: "B on the open list", changes: [B], visible: true },
  { name: "B after leaving and reopening", changes: [B], visible: false },
  { name: "disconnected until after completion", changes: [undefined], visible: false },
  { name: "B reconnected before completion", changes: [undefined, B], visible: false },
  { name: "A reconnected before completion", changes: [undefined, A], visible: false },
])("discards A's late opening with $name", async ({ changes, visible }) => {
  const page = await pending();
  for (const address of changes) page.show(address, visible);
  page.untouched();
  await page.release();
  page.untouched();
  await act(async () => page.show(wallet ?? B));
  page.untouched();
  expect(screen.getByText("No stealth payments found")).toBeTruthy();
  expect(reads.balance).not.toHaveBeenCalled();
  expect(sentRecord(id)).toEqual(record);
});

it("settles only the new check when switching back to A with the same held address", async () => {
  const page = await pending();
  page.show(B);
  const fresh = Promise.withResolvers<string[]>();
  reads.opened.mockReturnValueOnce(fresh.promise);
  const rescanned = { ...row };
  page.show(A, true, [rescanned]);
  await act(async () => undefined);
  expect(reads.opened).toHaveBeenCalledTimes(2);
  await page.release();
  page.untouched();
  expect(sentRecord(id)).toEqual(record);
  await act(async () => fresh.resolve(["15444"]));
  expect(page.track.mock.calls[0][0]).toBe(rescanned);
  expect(peer.facts).toHaveBeenCalledWith({ address: row.address, depositId: "15444" });
  expect(screen.getByRole("button", { name: "View 20.009842 USDC, Base" })).toBeTruthy();
});

it("respects revocation before the provider rerenders", async () => {
  const page = await pending();
  disconnect();
  await page.release();
  page.untouched();
  expect(reads.balance).not.toHaveBeenCalled();
  expect(sentRecord(id)).toEqual(record);
});

it("discards the Send list's pending check after it unmounts and the wallet changes", async () => {
  const page = await pending(true);
  page.show(A, false, [row]);
  page.show(B, false);
  await page.release();
  await act(async () => page.show(B));
  page.untouched();
  expect(reads.balance).not.toHaveBeenCalled();
  expect(sentRecord(id)).toEqual(record);
});

it.each([record, { until: 900 }])(
  "leaves marks alone if the last balance is late (%j)",
  async (mark) => {
    markSent(id, mark);
    const balance = Promise.withResolvers<bigint>();
    reads.balance.mockReturnValueOnce(balance.promise);
    const page = mount();
    await act(async () => undefined);
    expect(reads.balance).toHaveBeenCalledWith(row, 77n);
    page.show(B);
    await act(async () => balance.resolve(350_000n));
    page.untouched();
    expect(sentRecord(id)).toEqual(mark);
  },
);

it("settles for A while away and reads facts only on reopening", async () => {
  const page = await pending();
  page.show(A, false, [row]);
  await page.release();
  expect(page.track).toHaveBeenCalledWith(row, "15443");
  expect(page.setBalance).toHaveBeenCalledWith(row, 350_000n);
  expect(sentRecord(id)).toBeNull();
  expect(isDust(id)).toBe(true);
  expect(peer.facts).not.toHaveBeenCalled();
  page.show(A, true, [row]);
  expect(await screen.findByRole("button", { name: "View 20.009842 USDC, Base" })).toBeTruthy();
  expect(screen.getByText("Base · Selling")).toBeTruthy();
  expect(peer.facts).toHaveBeenCalledOnce();
  expect(reads.opened).toHaveBeenCalledOnce();
});

it("shows an early opening again when a fresh scan finds the same row after reconnect", async () => {
  reads.finalBlock.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  const page = mount();
  const view = { name: "View 20.009842 USDC, Base" };
  expect(await screen.findByRole("button", view)).toBeTruthy();
  page.show(undefined, false);
  page.show(A, true, [{ ...row }]);
  expect(await screen.findByRole("button", view)).toBeTruthy();
  expect(page.track).toHaveBeenCalledTimes(2);
  expect(sentRecord(id)).toEqual(record);
});
