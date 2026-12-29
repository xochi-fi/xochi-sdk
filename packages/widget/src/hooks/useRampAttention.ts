import { createContext, useCallback, useState } from "react";
import type { ObserveRamp } from "../lib/rampLifecycle.js";

import type { OfframpActivityItem } from "../ramp/offramp/localOfframps.js";
import {
  rampOperationLive,
  summaryBlocksNewPurchase,
  type RampOperationSummary,
} from "../ramp/recovery/summaries.js";

export const RampAttentionContext = createContext<ObserveRamp>(() => {});

type Live = Map<string, Parameters<ObserveRamp>[2]>;

// One store per Trade instance. A wallet change discards even in-memory orders
// that have no receipt. Late callbacks from the previous wallet cannot write.
export function useRampAttention(
  address: string | undefined,
  purchases: readonly RampOperationSummary[],
  cashOuts: readonly OfframpActivityItem[],
) {
  const wallet = address?.toLowerCase();
  const [state, set] = useState<{ wallet: string | undefined; live: Live }>(() => ({
    wallet,
    live: new Map(),
  }));
  if (wallet !== state.wallet) set({ wallet, live: new Map() });
  const observe = useCallback<ObserveRamp>(
    (direction, id, reasons) => {
      set((current) => {
        if (!wallet || current.wallet !== wallet) return current;
        const live = new Map(current.live);
        live.set(`${direction}:${id}`, reasons);
        return { wallet, live };
      });
    },
    [wallet],
  );
  // Only explicit doubt survives reload. Live processing replaces that evidence.
  // Dismissal hides a purchase locally. Reopening still needs evidence.
  const active = new Set<string>();
  for (const [key, reasons] of state.live) if (reasons.length) active.add(key);
  for (const row of purchases) {
    if (row.wallet !== wallet) continue;
    const key = "onramp:" + row.operation_id;
    if (!summaryBlocksNewPurchase(row) || row.cancelled) active.delete(key);
    // Live checkout saves provisional doubt before the wallet responds.
    else if (
      row.state === "in_doubt" &&
      !rampOperationLive(row.operation_id) &&
      !state.live.has(key)
    )
      active.add(key);
  }
  for (const row of cashOuts) {
    const key = "offramp:" + row.id;
    if (row.status !== "in_doubt" && row.status !== "open") active.delete(key);
    else if (row.stage === "deposit" && row.status === "in_doubt" && !state.live.has(key))
      active.add(key);
  }
  const needs = (mode: string) => !!wallet && [...active].some((key) => key.startsWith(mode + ":"));
  return { observe, needs };
}
