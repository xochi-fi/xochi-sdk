import type { StealthAnnouncement } from "@xochi/signer";

/** Session-only display data. Never retain a pending payment's key or address. */
export interface Arrival {
  id: string;
  chainId: number;
  token?: string;
  amount?: string;
  checkedAt?: number;
  status: "waiting" | "stale" | "failed" | "confirmed" | "matched";
}

export function eventId(
  chainId: number,
  event: Pick<StealthAnnouncement, "txHash" | "logIndex">,
): string {
  return `${chainId}:${event.txHash.toLowerCase()}:${event.logIndex}`;
}

export interface ChainCheck {
  chainId: number;
  checkedAt: number;
  incomplete?: unknown;
  arriving: Arrival[];
  confirmed: Set<string>;
  /** Locally matched on this scan with a readable, positive balance. */
  matched: Set<string>;
}

/** A partial scan can prove an individual result, never the absence of a payment.
 * A historical range is never passed here. It cannot refresh an inbox. */
export function reconcileArrivals(
  previous: ReadonlyMap<string, Arrival>,
  scans: readonly ChainCheck[],
): Map<string, Arrival> {
  const next = new Map<string, Arrival>();
  const byChain = new Map(scans.map((scan) => [scan.chainId, scan]));
  for (const [id, row] of previous) {
    const scan = byChain.get(row.chainId);
    if (scan?.confirmed.has(id) && scan.matched.has(id)) {
      // Neither an unrelated RPC error nor the page limit invalidates this event.
      // Claim and Send still apply their own eligibility checks to the live payment.
      next.set(id, { ...row, amount: undefined, status: "matched", checkedAt: scan.checkedAt });
    } else if (!scan || scan.incomplete !== undefined) {
      next.set(id, { ...row, status: "failed" });
    } else if (row.status === "matched" && scan.confirmed.has(id)) {
      // A settled or emptied payment drops out of the balance scan.
      continue;
    } else if (scan.confirmed.has(id)) {
      next.set(id, {
        ...row,
        amount: undefined,
        status: "confirmed",
        checkedAt: scan.checkedAt,
      });
    } else {
      next.set(id, { ...row, status: "stale" });
    }
  }
  for (const scan of scans) {
    for (const row of scan.arriving) {
      const failed = scan.incomplete !== undefined;
      next.set(row.id, {
        ...row,
        status: failed ? "failed" : "waiting",
        checkedAt: failed ? previous.get(row.id)?.checkedAt : scan.checkedAt,
      });
    }
  }
  return next;
}
