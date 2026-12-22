import { describe, expect, it, vi } from "vitest";
import type { Hex, PublicClient } from "viem";
import { deriveStealthKeys, deriveStealthScheme1Keys } from "@xochi/signer";
import { moveHeld, type MoveDeps } from "./heldMoveFlow.js";
import { privateDestination, type HeldPayment } from "./restealth.js";

const WALLET = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SOURCE = "0x2222222222222222222222222222222222222222";
const GAS_HASH = `0x${"ab".repeat(32)}` as Hex;
const MOVE_HASH = `0x${"cd".repeat(32)}` as Hex;
const keys = deriveStealthKeys(`0x${"1b".repeat(65)}`);

function row(chainId = 8453): HeldPayment {
  return {
    chainId,
    address: privateDestination(keys, SOURCE).toLowerCase(),
    source: SOURCE,
    token: TOKEN,
    amount: 5n,
  };
}

/** A chain where `P''` holds tokens and `heldEth`, the wallet `walletEth`. */
function fakeClient(state: { heldEth: bigint; walletEth?: bigint; pendingNonce?: number }) {
  const receipts = new Map<Hex, () => Promise<{ status: "success" | "reverted" }>>();
  const client = {
    getTransactionCount: vi.fn(async ({ blockTag }: { blockTag: string }) =>
      blockTag === "pending" ? (state.pendingNonce ?? 0) : 0,
    ),
    getBalance: vi.fn(async ({ address }: { address: string }) =>
      address.toLowerCase() === WALLET ? (state.walletEth ?? 10n ** 18n) : state.heldEth,
    ),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "getL1Fee" ? 1_000n : 5n,
    ),
    estimateFeesPerGas: vi.fn(async () => ({ maxFeePerGas: 10n, maxPriorityFeePerGas: 1n })),
    estimateGas: vi.fn(async () => 50_000n),
    sendRawTransaction: vi.fn(async () => MOVE_HASH),
    waitForTransactionReceipt: vi.fn(async ({ hash }: { hash: Hex }) =>
      (receipts.get(hash) ?? (async () => ({ status: "success" as const })))(),
    ),
  };
  return { client, receipts };
}

function deps(client: unknown, overrides: Partial<MoveDeps> = {}) {
  const sendGas = vi.fn(async () => GAS_HASH);
  return {
    sendGas,
    deps: {
      client: client as PublicClient,
      wallet: WALLET,
      walletChainId: 8453,
      switchChain: vi.fn(async () => undefined),
      sendGas,
      isRejection: (error: unknown) => error instanceof Error && error.message === "rejected",
      inFlight: new Map<string, Hex>(),
      ...overrides,
    } satisfies MoveDeps,
  };
}

// gas 60_000 at 10 wei, plus twice the 1_000 wei L1 fee on Base.
const COST = 60_000n * 10n + 2_000n;

describe("moveHeld", () => {
  it("does nothing while the keys are locked", async () => {
    const { client } = fakeClient({ heldEth: 0n });
    const { deps: d, sendGas } = deps(client);
    expect(await moveHeld(row(), null, d)).toEqual({ moved: false, reason: "locked" });
    expect(sendGas).not.toHaveBeenCalled();
  });

  it("puts the Base L1 data fee in the gas it sends", async () => {
    const { client } = fakeClient({ heldEth: 0n });
    const { deps: d, sendGas } = deps(client);
    client.getBalance.mockImplementation(async ({ address }) =>
      address.toLowerCase() === WALLET ? 10n ** 18n : sendGas.mock.calls.length ? COST : 0n,
    );
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: true, txHash: MOVE_HASH });
    expect(sendGas).toHaveBeenCalledWith(row().address, COST);
  });

  it("leaves out the L1 fee off the OP Stack", async () => {
    const { client } = fakeClient({ heldEth: 0n });
    const { deps: d, sendGas } = deps(client, { walletChainId: 42161 });
    client.getBalance.mockImplementation(async ({ address }) =>
      address.toLowerCase() === WALLET ? 10n ** 18n : sendGas.mock.calls.length ? COST : 0n,
    );
    await moveHeld(row(42161), keys, d);
    expect(sendGas).toHaveBeenCalledWith(row().address, 600_000n);
  });

  it("tops up only the shortfall", async () => {
    const { client } = fakeClient({ heldEth: COST - 100n });
    const { deps: d, sendGas } = deps(client);
    client.getBalance.mockImplementation(async ({ address }) =>
      address.toLowerCase() === WALLET
        ? 10n ** 18n
        : sendGas.mock.calls.length
          ? COST
          : COST - 100n,
    );
    expect((await moveHeld(row(), keys, d)).moved).toBe(true);
    expect(sendGas).toHaveBeenCalledWith(row().address, 100n);
  });

  it("sends no gas when P'' already holds it", async () => {
    const { client } = fakeClient({ heldEth: COST });
    const { deps: d, sendGas } = deps(client);
    expect((await moveHeld(row(), keys, d)).moved).toBe(true);
    expect(sendGas).not.toHaveBeenCalled();
  });

  it("refuses a wallet with no ETH for gas", async () => {
    const { client } = fakeClient({ heldEth: 0n, walletEth: COST });
    const { deps: d, sendGas } = deps(client);
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: false, reason: "no_gas" });
    expect(sendGas).not.toHaveBeenCalled();
    expect(client.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("switches a wallet on another chain first", async () => {
    const { client } = fakeClient({ heldEth: COST });
    const { deps: d } = deps(client, { walletChainId: 1 });
    expect((await moveHeld(row(), keys, d)).moved).toBe(true);
    expect(d.switchChain).toHaveBeenCalledWith(8453);
  });

  it.each([
    ["rejected", "declined"],
    ["no such chain", "switch"],
  ] as const)("stops when the switch fails (%s)", async (message, reason) => {
    const { client } = fakeClient({ heldEth: COST });
    const { deps: d } = deps(client, {
      walletChainId: 1,
      switchChain: vi.fn(async () => {
        throw new Error(message);
      }),
    });
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: false, reason });
    expect(client.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("waits on a top-up still unconfirmed instead of sending another", async () => {
    const { client, receipts } = fakeClient({ heldEth: 0n });
    receipts.set(GAS_HASH, async () => {
      throw new Error("timed out");
    });
    const { deps: d, sendGas } = deps(client);
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: false, reason: "pending" });
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: false, reason: "pending" });
    expect(sendGas).toHaveBeenCalledTimes(1);

    receipts.delete(GAS_HASH);
    client.getBalance.mockImplementation(async ({ address }) =>
      address.toLowerCase() === WALLET ? 10n ** 18n : COST,
    );
    expect((await moveHeld(row(), keys, d)).moved).toBe(true);
    expect(sendGas).toHaveBeenCalledTimes(1);
  });

  it("keeps the row when the transfer fails after the gas landed", async () => {
    const { client } = fakeClient({ heldEth: 0n });
    const { deps: d, sendGas } = deps(client);
    client.getBalance.mockImplementation(async ({ address }) =>
      address.toLowerCase() === WALLET ? 10n ** 18n : sendGas.mock.calls.length ? COST : 0n,
    );
    client.sendRawTransaction.mockRejectedValueOnce(new Error("dropped"));
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: false, reason: "failed" });
    expect((await moveHeld(row(), keys, d)).moved).toBe(true);
    expect(sendGas).toHaveBeenCalledTimes(1);
  });

  it("stops while a transfer from P'' is unmined", async () => {
    const { client } = fakeClient({ heldEth: COST, pendingNonce: 1 });
    const { deps: d, sendGas } = deps(client);
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: false, reason: "pending" });
    expect(sendGas).not.toHaveBeenCalled();
  });

  it("reports a declined top-up", async () => {
    const { client } = fakeClient({ heldEth: 0n });
    const { deps: d } = deps(client, {
      sendGas: vi.fn(async () => {
        throw new Error("rejected");
      }),
    });
    expect(await moveHeld(row(), keys, d)).toEqual({ moved: false, reason: "declined" });
  });

  it("moves a passkey identity's row", async () => {
    const passkey = deriveStealthScheme1Keys(new Uint8Array(32).fill(7));
    const { client } = fakeClient({ heldEth: COST });
    const { deps: d } = deps(client);
    const held = { ...row(), address: privateDestination(passkey, SOURCE).toLowerCase() };
    expect((await moveHeld(held, passkey, d)).moved).toBe(true);
    expect(await moveHeld(held, keys, d)).toEqual({ moved: false, reason: "failed" });
  });
});
