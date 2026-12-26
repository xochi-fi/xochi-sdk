import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getPublicClient } from "@wagmi/core";
import type { Address } from "viem";
import { useConfig } from "wagmi";
import { isBaseUsdc, SALE_LEFTOVER } from "../../../../lib/heldMove/cashout.js";
import type { HeldPayment } from "../../../../lib/restealth.js";
import type { SentRecord } from "../../../../lib/stealthSent.js";
import {
  createPrivatePeer,
  salePhase,
  type PrivatePeer,
  type SaleFacts,
} from "../../../../ramp/offramp/privateSale.js";
import { heldId } from "../rows.js";

/** A sale a held address has open on Peer; `facts` is null until its first read. */
export interface StealthSale {
  row: HeldPayment;
  depositId: string;
  facts: SaleFacts | null;
}

export interface StealthSales {
  peer: PrivatePeer | null;
  sales: readonly StealthSale[];
  /** Peer's list could not be read: an open sale may be missing. */
  unchecked: boolean;
  refresh: () => void;
  /** An address a cash-out was just signed for: looked up from now on, landed or not. */
  watch: (row: HeldPayment) => void;
  /**
   * Looks for the sale a landed cash-out opened in the escrow's own events, which Peer's
   * index can lag. `spent` is what left the address.
   */
  look: (row: HeldPayment, record: SentRecord, spent: bigint) => void;
  /** A sale just opened, shown before Peer's index lists it. */
  track: (row: HeldPayment, depositId: string) => void;
  /** Reads one sale's facts now; null when they can't be read. */
  read: (sale: Pick<StealthSale, "row" | "depositId">) => Promise<SaleFacts | null>;
  drop: (depositId: string) => void;
}

export const NO_SALES: StealthSales = {
  peer: null,
  sales: [],
  unchecked: false,
  refresh: () => undefined,
  watch: () => undefined,
  look: () => undefined,
  track: () => undefined,
  read: async () => null,
  drop: () => undefined,
};

const POLL_MS = 15_000;
/** No sale is smaller; a reverted op still spends its fee. */
const SALE_MIN = 1_000_000n;

/** Sold or returned whole: nothing left to wait for. */
export const saleOver = (facts: SaleFacts | null): boolean => {
  const phase = facts && salePhase(facts);
  return phase === "delivered" || phase === "returned";
};

/** The row holds only what opening its sale left behind; it is listed again once that is over. */
export const isSaleDust = (row: HeldPayment, sales: readonly StealthSale[]): boolean =>
  row.amount <= SALE_LEFTOVER &&
  sales.some((sale) => heldId(sale.row) === heldId(row) && !saleOver(sale.facts));

/**
 * Held rows as the lists show them: at their last read balance, with a row a Withdraw
 * refilled back in, and without what an open sale left behind.
 */
export function heldNow(
  { held, moved }: { held: readonly HeldPayment[]; moved: readonly HeldPayment[] },
  balances: ReadonlyMap<HeldPayment, bigint>,
  sales: readonly StealthSale[],
): HeldPayment[] {
  const refilled = moved.filter((row) => balances.has(row) && !held.includes(row));
  return [...held, ...refilled].filter((row) => {
    const amount = balances.get(row) ?? row.amount;
    return amount > 0n && !isSaleDust({ ...row, amount }, sales);
  });
}

/**
 * Open sales of the user's held addresses, found again on any device: every address that
 * ever sent an op (`moved`) is matched against Peer's list of open sales. Nothing is stored.
 */
export function useStealthSales({
  authority,
  moved,
  enabled,
  watching,
  peer: seam,
}: {
  /** The scan's scope: another wallet or connection starts from nothing. */
  authority: object;
  moved: readonly HeldPayment[];
  enabled: boolean;
  /** Polls the open sales' progress while they are on screen. */
  watching: boolean;
  /** Test seam: Peer. */
  peer?: PrivatePeer;
}): StealthSales {
  const config = useConfig();
  const peer = useMemo(() => {
    if (!enabled) return null;
    if (seam) return seam;
    const publicClient = getPublicClient(config, { chainId: 8453 });
    try {
      return publicClient
        ? createPrivatePeer({
            publicClient: publicClient as unknown as Parameters<
              typeof createPrivatePeer
            >[0]["publicClient"],
          })
        : null;
    } catch {
      return null;
    }
  }, [config, enabled, seam]);

  const [sales, setSales] = useState<readonly StealthSale[]>([]);
  const [unchecked, setUnchecked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [signed, setSigned] = useState<readonly HeldPayment[]>([]);
  const candidates = [...moved.filter(isBaseUsdc), ...signed];
  const key = [...new Set(candidates.map(heldId))].sort().join(",");
  const latest = useRef(candidates);
  latest.current = candidates;
  const current = useRef(sales);
  current.current = sales;

  const read = useCallback<StealthSales["read"]>(
    async ({ row, depositId }) => {
      const facts = await peer?.facts({ address: row.address, depositId }).catch(() => null);
      if (!facts) return null;
      setSales((all) =>
        all.map((sale) => (sale.depositId === depositId ? { ...sale, facts } : sale)),
      );
      return facts;
    },
    [peer],
  );
  const track = useCallback<StealthSales["track"]>((row, depositId) => {
    setSales((all) =>
      all.some((sale) => sale.depositId === depositId)
        ? all
        : [...all, { row, depositId, facts: null }],
    );
  }, []);
  const drop = useCallback<StealthSales["drop"]>(
    (depositId) => setSales((all) => all.filter((sale) => sale.depositId !== depositId)),
    [],
  );
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  const watch = useCallback<StealthSales["watch"]>(
    (row) => setSigned((all) => (all.includes(row) ? all : [...all, row])),
    [],
  );

  const looks = useRef(new Map<string, { row: HeldPayment; record: SentRecord; spent: bigint }>());
  const look = useCallback<StealthSales["look"]>(
    (row, record, spent) => {
      looks.current.set(heldId(row), { row, record, spent });
      watch(row);
      refresh();
    },
    [watch, refresh],
  );

  useLayoutEffect(() => {
    looks.current.clear();
    setSales([]);
    setSigned([]);
  }, [authority]);

  useEffect(() => {
    setUnchecked(false);
    if (!peer || !key) return;
    let stale = false;
    const found = (row: HeldPayment, depositId: string) => {
      track(row, depositId);
      void read({ row, depositId });
    };
    const listed = peer.openSales(latest.current.map((row) => row.address)).then((open) => {
      if (stale) return;
      for (const { address, depositId } of open) {
        const row = latest.current.find((row) => row.address.toLowerCase() === address);
        if (row) found(row, depositId);
      }
    });
    const looked = [...looks.current].map(async ([id, { row, record, spent }]) => {
      const ids = await peer.openedBetween(row.address as Address, record);
      if (stale) return;
      if (ids.length === 0 && spent >= SALE_MIN) throw new Error("sale not found");
      for (const depositId of ids) found(row, depositId);
      looks.current.delete(id);
    });
    void Promise.allSettled([listed, ...looked]).then((all) => {
      if (!stale && all.some(({ status }) => status === "rejected")) setUnchecked(true);
    });
    return () => {
      stale = true;
    };
  }, [peer, key, attempt, track, read]);

  const live = sales.some((sale) => !saleOver(sale.facts));
  useEffect(() => {
    if (!watching || !live) return;
    const poll = () => {
      for (const sale of current.current) if (!saleOver(sale.facts)) void read(sale);
    };
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => clearInterval(timer);
  }, [watching, live, read]);

  return useMemo(
    () => ({ peer, sales, unchecked, refresh, watch, look, track, read, drop }),
    [peer, sales, unchecked, refresh, watch, look, track, read, drop],
  );
}
