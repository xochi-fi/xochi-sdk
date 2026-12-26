import { describe, expect, it, vi } from "vitest";
import type { HeldPayment } from "../restealth.js";
import { sentRecordFor, sentSettled, type PendingReads } from "./pending.js";

const row: HeldPayment = {
  chainId: 8453,
  address: "0x1111111111111111111111111111111111111111",
  source: "0x2222222222222222222222222222222222222222",
  token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  amount: 1_000_000n,
};

const reads = (time: number, nonce: bigint, balance: bigint): PendingReads => ({
  block: vi.fn(async () => ({ number: 77n, time })),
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
      landed: true,
      balance: 4_000n,
    });
  });

  it("settles a windowed move only after the chain's time passes validUntil", async () => {
    const early = reads(900, 0n, 1_000_000n);
    expect(await sentSettled({ until: 900 }, row, early)).toEqual({ settled: false });
    expect(early.balance).not.toHaveBeenCalled();
    expect(await sentSettled({ until: 900 }, row, reads(901, 0n, 4_000n))).toEqual({
      settled: true,
      landed: false,
      balance: 4_000n,
    });
  });

  it("settles a native move when the nonce moves or the balance changes", async () => {
    const record = { nonce: "3", balance: "1000000" };
    expect(await sentSettled(record, row, reads(0, 3n, 1_000_000n))).toEqual({ settled: false });
    expect(await sentSettled(record, row, reads(0, 4n, 1_000_000n))).toEqual({
      settled: true,
      landed: true,
      balance: 1_000_000n,
    });
    expect(await sentSettled(record, row, reads(0, 3n, 0n))).toEqual({
      settled: true,
      landed: false,
      balance: 0n,
    });
  });

  it("settles a cash-out by its nonce or its end, never by a changed balance", async () => {
    const record = { until: 900, nonce: "3", balance: "1000000", sale: 600 };
    const at = (...args: Parameters<typeof reads>) => sentSettled(record, row, reads(...args));
    expect(await at(900, 3n, 1_000_001n)).toEqual({ settled: false });
    expect(await at(900, 4n, 9n)).toEqual({ settled: true, landed: true, balance: 9n });
    expect(await at(901, 3n, 1_000_001n)).toEqual({
      settled: true,
      landed: false,
      balance: 1_000_001n,
    });
  });

  it("leaves a mark with nothing to check to the outer bound", async () => {
    expect(await sentSettled({}, row, reads(10 ** 12, 9n, 0n))).toEqual({ settled: false });
  });
});
