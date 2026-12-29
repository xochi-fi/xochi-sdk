/**
 * When a sent held move is settled, so its mark can go: the chain's time has passed the op's
 * `validUntil` (a re-prepare from the same P'' reuses the nonce, so at most one op lands), or
 * P''s EntryPoint nonce (key 0) moved, or its balance changed. A null `validUntil` (any mode:
 * a paymaster signing 0 sets no end) never settles by time.
 */

import type { SentRecord } from "../stealthSent.js";
import type { HeldPayment } from "../restealth.js";

export interface PendingReads {
  chainTime: (chainId: number) => Promise<number>;
  nonce: (chainId: number, sender: string) => Promise<bigint>;
  balance: (row: HeldPayment) => Promise<bigint>;
}

export type Settled = { settled: false } | { settled: true; balance: bigint };

export async function sentSettled(
  record: SentRecord,
  row: HeldPayment,
  reads: PendingReads,
): Promise<Settled> {
  if (record.until !== undefined && (await reads.chainTime(row.chainId)) > record.until)
    return { settled: true, balance: await reads.balance(row) };
  if (record.nonce === undefined || record.balance === undefined) return { settled: false };
  const [nonce, balance] = await Promise.all([
    reads.nonce(row.chainId, row.address),
    reads.balance(row),
  ]);
  return nonce !== BigInt(record.nonce) || balance !== BigInt(record.balance)
    ? { settled: true, balance }
    : { settled: false };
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
