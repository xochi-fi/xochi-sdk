import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getPublicClient } from "@wagmi/core";
import { useConfig } from "wagmi";
import type { HeldPayment } from "../../../../lib/restealth.js";
import { salePhase, saleSold, type SaleFacts } from "../../../../ramp/offramp/escrowSales.js";
import { createPrivatePeer, type PrivatePeer } from "../../../../ramp/offramp/privateSale.js";
import { createTestnetPeer } from "../../../../ramp/offramp/testnetPeer.js";
import { cashoutMarket, isCashoutUsdc } from "../../../../ramp/peer/cashoutMarket.js";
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
  /** Peer's list could not be read: an older open sale may be missing. */
  unchecked: boolean;
  refresh: () => void;
  /** An address a cash-out was just signed for: looked up from now on, landed or not. */
  watch: (row: HeldPayment) => void;
  /** A sale just opened, shown before a search finds it. */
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
  track: () => undefined,
  read: async () => null,
  drop: () => undefined,
};

const POLL_MS = 15_000;

/** Sold or returned whole: nothing left to wait for. */
export const saleOver = (facts: SaleFacts | null): boolean => {
  const phase = facts && salePhase(facts);
  return phase === "delivered" || phase === "returned";
};

/**
 * The row holds only what opening its sale left behind: less than was put up, with nothing
 * withdrawn to it yet. It is listed again once the sale is over.
 */
export const isSaleDust = (row: HeldPayment, sales: readonly StealthSale[]): boolean =>
  sales.some(
    ({ row: seller, facts }) =>
      heldId(seller) === heldId(row) &&
      !saleOver(facts) &&
      (!facts || (BigInt(facts.withdrawn) === 0n && row.amount < saleSold(facts))),
  );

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
 * ever sent an op (`moved`) is matched against the open sales on Peer. Nothing is stored. This does not wait for the server to
 * take cash-outs: money on sale shows while its switches are off or can't be read.
 */
export function useStealthSales({
  authority,
  moved,
  watching,
  peer: seam,
}: {
  /** The scan's scope: another wallet or connection starts from nothing. */
  authority: object;
  moved: readonly HeldPayment[];
  /** Polls the open sales' progress while they are on screen. */
  watching: boolean;
  /** Test seam: Peer. */
  peer?: PrivatePeer;
}): StealthSales {
  const config = useConfig();
  const peer = useMemo(() => {
    if (seam) return seam;
    const { chainId } = cashoutMarket();
    const publicClient = getPublicClient(config, { chainId });
    const create = chainId === 84532 ? createTestnetPeer : createPrivatePeer;
    try {
      return publicClient
        ? create({
            publicClient: publicClient as unknown as Parameters<
              typeof createPrivatePeer
            >[0]["publicClient"],
          })
        : null;
    } catch {
      return null;
    }
  }, [config, seam]);

  const [sales, setSales] = useState<readonly StealthSale[]>([]);
  const [unchecked, setUnchecked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [signed, setSigned] = useState<readonly HeldPayment[]>([]);
  const candidates = [...moved.filter(isCashoutUsdc), ...signed];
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

  useLayoutEffect(() => {
    setSales([]);
    setSigned([]);
  }, [authority]);

  useEffect(() => {
    setUnchecked(false);
    if (!peer || !key) return;
    let stale = false;
    peer.openSales(latest.current.map((row) => row.address)).then(
      ({ sales: open, whole }) => {
        if (stale) return;
        setUnchecked(!whole);
        for (const { address, depositId } of open) {
          const row = latest.current.find((row) => row.address.toLowerCase() === address);
          if (!row) continue;
          track(row, depositId);
          void read({ row, depositId });
        }
      },
      () => {
        if (!stale) setUnchecked(true);
      },
    );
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
    () => ({ peer, sales, unchecked, refresh, watch, track, read, drop }),
    [peer, sales, unchecked, refresh, watch, track, read, drop],
  );
}
