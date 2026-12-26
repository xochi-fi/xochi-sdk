/**
 * When a sent held move is settled, so its mark can go: the chain's time has passed the op's
 * `validUntil` (a re-prepare from the same P'' reuses the nonce, so at most one op lands), or
 * P''s EntryPoint nonce (key 0) moved, or its balance changed. A null `validUntil` (any mode:
 * a paymaster signing 0 sets no end) never settles by time.
 *
 * All of it is read at one block, so a node that lags cannot pair a new nonce with an old
 * balance. An open Peer sale (`sale`) needs proof before another may be opened: a changed
 * balance is none, since anyone can send to the address.
 */

import type { SentRecord } from "../stealthSent.js";
import type { HeldPayment } from "../restealth.js";

export interface PendingReads {
  block: (chainId: number) => Promise<{ number: bigint; time: number }>;
  nonce: (chainId: number, sender: string, blockNumber?: bigint) => Promise<bigint>;
  balance: (row: HeldPayment, blockNumber?: bigint) => Promise<bigint>;
}

/** `landed`: an op was mined, whatever it did; false when none can be any more. */
export type Settled = { settled: false } | { settled: true; balance: bigint; landed: boolean };

export async function sentSettled(
  record: SentRecord,
  row: HeldPayment,
  reads: PendingReads,
): Promise<Settled> {
  const known = record.nonce !== undefined && record.balance !== undefined;
  if (record.until === undefined && !known) return { settled: false };
  const { number, time } = await reads.block(row.chainId);
  const over = record.until !== undefined && time > record.until;
  if (!known)
    return over
      ? { settled: true, balance: await reads.balance(row, number), landed: false }
      : { settled: false };
  const [nonce, balance] = await Promise.all([
    reads.nonce(row.chainId, row.address, number),
    reads.balance(row, number),
  ]);
  const landed = nonce !== BigInt(record.nonce!);
  const changed = record.sale === undefined && balance !== BigInt(record.balance!);
  return landed || over || changed ? { settled: true, balance, landed } : { settled: false };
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
