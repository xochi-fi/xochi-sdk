import { createContext, useCallback, useState } from "react";
import type { ObserveRamp } from "../lib/rampLifecycle.js";

import type { OfframpActivityItem } from "../ramp/offramp/localOfframps.js";
import {
  rampOperationLive,
  summaryBlocksNewPurchase,
  type RampOperationSummary,
} from "../ramp/recovery/summaries.js";

type ObserveAttention = (...args: [...Parameters<ObserveRamp>, event?: "forget"]) => void;
export const RampAttentionContext = createContext<ObserveAttention>(() => {});

interface Attention {
  wallet: string | undefined;
  active: Set<string>;
  saved: Map<string, string>;
}

// One store per Trade instance. A wallet change discards even in-memory orders
// that have no receipt. Late callbacks from the previous wallet cannot write.
export function useRampAttention(
  address: string | undefined,
  purchases: readonly RampOperationSummary[],
  cashOuts: readonly OfframpActivityItem[],
) {
  const wallet = address?.toLowerCase();
  const [state, set] = useState<Attention>(() => ({
    wallet,
    active: new Set(),
    saved: new Map(),
  }));
  const observe = useCallback<ObserveAttention>(
    (direction, id, reasons, event) => {
      set((current) => {
        if (!wallet || current.wallet !== wallet) return current;
        const active = new Set(current.active);
        const key = `${direction}:${id}`;
        if (event === "forget" && current.saved.has(key)) return current;
        if (reasons.length) active.add(key);
        else active.delete(key);
        return { ...current, active };
      });
    },
    [wallet],
  );

  // Only a changed saved fact can supersede a live observation. Storage
  // listeners also fire for unrelated writes, with freshly parsed rows.
  const active = new Set(wallet === state.wallet ? state.active : []);
  const saved = new Map<string, string>();
  let changed = wallet !== state.wallet;
  function fresh(key: string, fact: string) {
    saved.set(key, fact);
    if (wallet === state.wallet && state.saved.get(key) === fact) return false;
    changed = true;
    return true;
  }
  for (const row of purchases) {
    if (row.wallet !== wallet) continue;
    const key = "onramp:" + row.operation_id;
    const closed = !summaryBlocksNewPurchase(row) || row.cancelled;
    // Live checkout saves provisional doubt immediately before asking the wallet.
    const provisional = row.approved_at === row.updated_at && rampOperationLive(row.operation_id);
    const updated = fresh(
      key,
      closed ? "closed" : provisional ? "checkout" : row.state + row.updated_at,
    );
    if (closed) active.delete(key);
    else if (updated && !provisional) {
      if (row.state === "in_doubt") active.add(key);
      if (row.state === "processing") active.delete(key);
    }
  }
  for (const row of cashOuts) {
    const key = "offramp:" + row.id;
    const updated = fresh(key, row.status);
    if (row.status !== "in_doubt" && row.status !== "open") active.delete(key);
    // Open also covers recoverable failure, so it cannot clear a mark.
    else if (updated && row.stage === "deposit" && row.status === "in_doubt") active.add(key);
  }
  if (changed || saved.size !== state.saved.size || active.size !== state.active.size)
    set({ wallet, active, saved });
  const needs = (mode: string) => !!wallet && [...active].some((key) => key.startsWith(mode + ":"));
  return { observe, needs };
}
