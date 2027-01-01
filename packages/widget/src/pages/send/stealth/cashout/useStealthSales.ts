import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getPublicClient } from "@wagmi/core";
import { useConfig } from "wagmi";
import type { HeldMoveFlags } from "../../../../lib/heldMove/capabilities.js";
import type { HeldPayment } from "../../../../lib/restealth.js";
import { salePhase, type SaleFacts } from "../../../../ramp/offramp/escrowSales.js";
import { createPrivatePeer, type PrivatePeer } from "../../../../ramp/offramp/privateSale.js";
import { createTestnetPeer } from "../../../../ramp/offramp/testnetPeer.js";
import { cashoutMarket, isCashoutUsdc, OPEN_LEAVES } from "../../../../ramp/peer/cashoutMarket.js";
import { heldId } from "../rows.js";

/** A sale a held address has open on Peer; `facts` is null until its first good read. */
export interface StealthSale {
  row: HeldPayment;
  depositId: string;
  facts: SaleFacts | null;
  /** A read of them failed. */
  unread?: true;
}

export interface StealthSales {
  peer: PrivatePeer | null;
  sales: readonly StealthSale[];
  /** The escrow, or a sale found in it, could not be read: an open sale may be missing. */
  unchecked: boolean;
  /** Addresses (`heldId`) that may have an open sale: no search for them has succeeded yet. */
  unsearched: ReadonlySet<string>;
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
  unsearched: new Set(),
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

type SaleFlags = Pick<HeldMoveFlags, "cashoutTerms" | "heldCashoutWithdraw">;

/** A sale of this address that is still to be stopped, or not read yet. */
export const sellsFrom = (row: HeldPayment, sales: readonly StealthSale[]): boolean =>
  sales.some(
    ({ row: seller, facts }) =>
      heldId(seller) === heldId(row) && !saleOver(facts) && !facts?.stopped,
  );

/**
 * A Send moves all an address holds, and "Stop selling" is paid from there when buyers hold the
 * whole sale. So none leaves beside a sale read to be open, while its Withdraw is offered. A sale
 * not found or not read yet blocks nothing: a node that fails must not hold the money.
 */
export const paysForStop = (
  row: HeldPayment,
  { sales }: Pick<StealthSales, "sales">,
  flags: Pick<HeldMoveFlags, "heldCashoutWithdraw">,
): boolean =>
  flags.heldCashoutWithdraw &&
  sellsFrom(
    row,
    sales.filter(({ facts }) => facts),
  );

/**
 * The row holds only what opening its sale left behind: no more than an open can leave. It is
 * listed again once a Withdraw has stopped the sale, or it is over, and while none is offered.
 */
const isSaleDust = (
  row: HeldPayment,
  sales: readonly StealthSale[],
  { cashoutTerms: terms, heldCashoutWithdraw }: SaleFlags,
): boolean =>
  heldCashoutWithdraw &&
  row.amount <= (terms ? terms.openMaxFee + terms.reserve : OPEN_LEAVES) &&
  sellsFrom(row, sales);

/**
 * Held rows as the lists show them: at their last read balance, with a row a Withdraw
 * refilled back in, and without what an open sale left behind.
 */
export function heldNow(
  { held, moved }: { held: readonly HeldPayment[]; moved: readonly HeldPayment[] },
  balances: ReadonlyMap<HeldPayment, bigint>,
  sales: readonly StealthSale[],
  flags: SaleFlags,
): HeldPayment[] {
  const refilled = moved.filter((row) => balances.has(row) && !held.includes(row));
  return [...held, ...refilled].filter((row) => {
    const amount = balances.get(row) ?? row.amount;
    return amount > 0n && !isSaleDust({ ...row, amount }, sales, flags);
  });
}

/**
 * Open sales of the user's held addresses, found again on any device: every address that
 * ever sent an op (`moved`) is looked up in the escrow on chain. Nothing is stored. This does
 * not wait for the server to take cash-outs: money on sale shows while its switches are off or
 * can't be read.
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
  const [missed, setMissed] = useState(false);
  /** The `key` last searched. */
  const [searched, setSearched] = useState("");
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
      const facts =
        (await peer?.facts({ address: row.address, depositId }).catch(() => null)) ?? null;
      setSales((all) =>
        all.map((sale) =>
          sale.depositId === depositId
            ? { ...sale, ...(facts ? { facts } : { unread: true as const }) }
            : sale,
        ),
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
    setSearched("");
  }, [authority]);

  // A new scan lists an address as a new row, and balances go by row.
  useLayoutEffect(() => {
    const scanned = new Map(moved.map((row) => [heldId(row), row]));
    const rowOf = ({ row }: StealthSale) => scanned.get(heldId(row)) ?? row;
    setSales((all) =>
      all.some((sale) => rowOf(sale) !== sale.row)
        ? all.map((sale) => ({ ...sale, row: rowOf(sale) }))
        : all,
    );
  }, [moved]);

  useEffect(() => {
    setMissed(false);
    if (!peer || !key) return;
    let stale = false;
    peer.openSales(latest.current.map((row) => row.address)).then(
      (open) => {
        if (stale) return;
        setSearched(key);
        for (const { address, depositId } of open) {
          const row = latest.current.find((row) => row.address.toLowerCase() === address);
          if (!row) continue;
          track(row, depositId);
          void read({ row, depositId });
        }
      },
      () => {
        if (!stale) setMissed(true);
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

  const unchecked = missed || sales.some(({ facts, unread }) => !facts && unread);
  const unsearched = useMemo(
    () => new Set(peer && key && key !== searched ? key.split(",") : []),
    [peer, key, searched],
  );
  return useMemo(
    () => ({ peer, sales, unchecked, unsearched, refresh, watch, track, read, drop }),
    [peer, sales, unchecked, unsearched, refresh, watch, track, read, drop],
  );
}
