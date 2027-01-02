import { describe, expect, it, vi } from "vitest";
import type { HeldPayment } from "../restealth.js";
import { pendingReads } from "./deps.js";
import { saleSettled, sentRecordFor, sentSettled, type PendingReads } from "./pending.js";

const row: HeldPayment = {
  chainId: 8453,
  address: "0x1111111111111111111111111111111111111111",
  source: "0x2222222222222222222222222222222222222222",
  token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  amount: 1_000_000n,
};

const reads = (time: number, nonce: bigint, balance: bigint): PendingReads => ({
  block: vi.fn(async () => ({ number: 77n, time })),
  finalBlock: vi.fn(async () => null),
  opened: vi.fn(async () => []),
  nonce: vi.fn(async () => nonce),
  balance: vi.fn(async () => balance),
});

describe("sent held moves", () => {
  it("remembers validUntil when set, and always the nonce and balance", () => {
    const op = { nonce: "0x1f" };
    expect(sentRecordFor({ validUntil: 900, userOperation: op }, 5n)).toEqual({
      until: 900,
      nonce: "31",
      balance: "5",
    });
    expect(sentRecordFor({ validUntil: null, userOperation: op }, 5n)).toEqual({
      nonce: "31",
      balance: "5",
    });
    expect(sentRecordFor({ userOperation: {} }, 5n)).toEqual({});
  });

  it("never settles a null validUntil by time", async () => {
    const record = { nonce: "3", balance: "1000000" };
    const late = reads(2 ** 40, 3n, 1_000_000n);
    expect(await sentSettled(record, row, late)).toEqual({ settled: false });
    expect(late.nonce).toHaveBeenCalledWith(8453, row.address, 77n);
    expect(late.balance).toHaveBeenCalledWith(row, 77n);
  });

  it("settles a windowed move early when its nonce moves", async () => {
    const record = { until: 900, nonce: "3", balance: "1000000" };
    expect(await sentSettled(record, row, reads(10, 3n, 1_000_000n))).toEqual({ settled: false });
    expect(await sentSettled(record, row, reads(10, 4n, 4_000n))).toEqual({
      settled: true,
      balance: 4_000n,
    });
  });

  it("settles a windowed move only after the chain's time passes validUntil", async () => {
    const early = reads(900, 0n, 1_000_000n);
    expect(await sentSettled({ until: 900 }, row, early)).toEqual({ settled: false });
    expect(early.balance).not.toHaveBeenCalled();
    expect(await sentSettled({ until: 900 }, row, reads(901, 0n, 4_000n))).toEqual({
      settled: true,
      balance: 4_000n,
    });
  });

  it("settles a native move when the nonce moves or the balance changes", async () => {
    const record = { nonce: "3", balance: "1000000" };
    expect(await sentSettled(record, row, reads(0, 3n, 1_000_000n))).toEqual({ settled: false });
    expect(await sentSettled(record, row, reads(0, 4n, 1_000_000n))).toEqual({
      settled: true,
      balance: 1_000_000n,
    });
    expect(await sentSettled(record, row, reads(0, 3n, 0n))).toEqual({
      settled: true,
      balance: 0n,
    });
  });

  it("leaves a mark with nothing to check to the outer bound", async () => {
    expect(await sentSettled({}, row, reads(10 ** 12, 9n, 0n))).toEqual({ settled: false });
  });
});

describe("cash-outs whose answer was lost", () => {
  const record = { until: 900, nonce: "3", balance: "1000000", sale: 40 };
  const chain = (change: Partial<PendingReads>) => ({ ...reads(950, 4n, 9n), ...change });

  it("a moved nonce alone settles nothing", async () => {
    const moved = chain({});
    expect(await saleSettled(record, row, moved)).toBeNull();
    expect(moved.opened).toHaveBeenCalledWith(row, 40n, 77n);
  });

  it("shows a sale found early, but not as final", async () => {
    const found = chain({ opened: async () => ["123"] });
    expect(await saleSettled(record, row, found)).toEqual({
      final: false,
      opened: ["123"],
      balance: 9n,
    });
  });

  it.each([[[]], [["123"]]])(
    "is decided by the events from the prepare through the final block: %j",
    async (ids: string[]) => {
      const opened = vi.fn(async () => ids);
      const decided = chain({ finalBlock: async () => ({ number: 60n }), opened });
      expect(await saleSettled(record, row, decided)).toEqual({
        final: true,
        opened: ids,
        balance: 9n,
      });
      expect(opened.mock.calls).toEqual([[row, 40n, 60n]]);
    },
  );

  it("stays unknown when the events can't be read, or without an end", async () => {
    const down = chain({
      finalBlock: async () => ({ number: 60n }),
      opened: async () => Promise.reject(new Error("down")),
    });
    await expect(saleSettled(record, row, down)).rejects.toThrow();
    const { until: _until, ...endless } = record;
    expect(await saleSettled(endless, row, chain({}))).toBeNull();
  });

  it("decides on a finalized block past the end, never the latest", async () => {
    // Block n is at 2n seconds.
    const finalized = { number: 450n };
    const getBlock = vi.fn(async (at: { blockTag?: string; blockNumber?: bigint } = {}) => {
      const number =
        at.blockNumber ?? (at.blockTag === "finalized" ? finalized.number : 2_000_000n);
      return { number, timestamp: number * 2n };
    });
    const { finalBlock } = pendingReads(
      () => ({ getBlock }) as never,
      async () => [],
    );
    expect(await finalBlock(8453, 900, 40n)).toBeNull();
    finalized.number = 451n;
    expect(await finalBlock(8453, 900, 40n)).toEqual({ number: 451n });
    // Days later: still past the end, and close to it.
    finalized.number = 1_000_000n;
    const { number } = (await finalBlock(8453, 900, 40n))!;
    expect(number * 2n).toBeGreaterThan(900n);
    expect(number * 2n).toBeLessThanOrEqual(2_700n);
    for (const [at] of getBlock.mock.calls)
      expect(at?.blockTag === "finalized" || at!.blockNumber! < 1_000_000n).toBe(true);
  });
});
