/**
 * When a sent held move is settled, so its mark can go: the chain's time has passed the op's
 * `validUntil` (a re-prepare from the same P'' reuses the nonce, so at most one op lands), or
 * P''s EntryPoint nonce (key 0) moved, or its balance changed. A null `validUntil` (any mode:
 * a paymaster signing 0 sets no end) never settles by time.
 *
 * All of it is read at one block, so a node that lags cannot pair a new nonce with an old
 * balance. A cash-out (`sale`) has its own rule, `saleSettled`.
 */

import type { SentRecord } from "../stealthSent.js";
import type { HeldPayment } from "../restealth.js";

export interface PendingReads {
  block: (chainId: number) => Promise<{ number: bigint; time: number }>;
  /**
   * A finalized block later than `after` (unix seconds), or null while there is none. `from`
   * is a block before `after`.
   */
  finalBlock: (chainId: number, after: number, from: bigint) => Promise<{ number: bigint } | null>;
  /** The Peer sales `row`'s address opened in these blocks, both ends included. */
  opened: (row: HeldPayment, fromBlock: bigint, toBlock: bigint) => Promise<string[]>;
  nonce: (chainId: number, sender: string, blockNumber?: bigint) => Promise<bigint>;
  balance: (row: HeldPayment, blockNumber?: bigint) => Promise<bigint>;
}

export type Settled = { settled: false } | { settled: true; balance: bigint };

export async function sentSettled(
  record: SentRecord,
  row: HeldPayment,
  reads: PendingReads,
  isCurrent = () => true,
): Promise<Settled> {
  const known = record.nonce !== undefined && record.balance !== undefined;
  if (record.until === undefined && !known) return { settled: false };
  const { number, time } = await reads.block(row.chainId);
  if (!isCurrent()) return { settled: false };
  const over = record.until !== undefined && time > record.until;
  if (!known)
    return over ? { settled: true, balance: await reads.balance(row, number) } : { settled: false };
  const [nonce, balance] = await Promise.all([
    reads.nonce(row.chainId, row.address, number),
    reads.balance(row, number),
  ]);
  return over || nonce !== BigInt(record.nonce!) || balance !== BigInt(record.balance!)
    ? { settled: true, balance }
    : { settled: false };
}

/**
 * What became of a cash-out whose answer was lost, or null while unknown. Another open would
 * be a second sale, so only `final` ends the wait: a finalized block is past `validUntil`, and
 * the escrow's events from the prepare through that block say which sales opened. A moved nonce
 * proves nothing, since a landed open moves it too; it only says when to look for the sale
 * early, to show it.
 */
export async function saleSettled(
  { sale, until, nonce }: SentRecord,
  row: HeldPayment,
  reads: PendingReads,
  isCurrent = () => true,
): Promise<{ final: boolean; opened: string[]; balance: bigint } | null> {
  if (sale === undefined || until === undefined) return null;
  const from = BigInt(sale);
  const decided = await reads.finalBlock(row.chainId, until, from);
  if (!isCurrent()) return null;
  const latest = await reads.block(row.chainId);
  if (!isCurrent()) return null;
  if (decided) {
    if (latest.number < decided.number) return null;
    const opened = await reads.opened(row, from, decided.number);
    if (!isCurrent()) return null;
    return { final: true, opened, balance: await reads.balance(row, latest.number) };
  }
  if (nonce === undefined) return null;
  if ((await reads.nonce(row.chainId, row.address, latest.number)) === BigInt(nonce)) return null;
  if (!isCurrent()) return null;
  const opened = await reads.opened(row, from, latest.number);
  if (!isCurrent() || opened.length === 0) return null;
  return { final: false, opened, balance: await reads.balance(row, latest.number) };
}

/** What a held move must remember to settle later, from its verified quote. */
export function sentRecordFor(
  prepared: { validUntil?: number | null; userOperation: Record<string, unknown> },
  balance: bigint,
): SentRecord {
  const nonce = prepared.userOperation.nonce;
  return {
    ...(typeof prepared.validUntil === "number" && { until: prepared.validUntil }),
    ...(typeof nonce === "string" &&
      /^0x[0-9a-f]+$/iu.test(nonce) && {
        nonce: BigInt(nonce).toString(),
        balance: balance.toString(),
      }),
  };
}
