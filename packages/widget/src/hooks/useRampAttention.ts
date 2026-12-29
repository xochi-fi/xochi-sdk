import { createContext, useCallback, useMemo, useState } from "react";
import type { ObserveRamp } from "../lib/rampLifecycle.js";

import type { OfframpActivityItem } from "../ramp/offramp/localOfframps.js";
import {
  rampOperationLive,
  summaryBlocksNewPurchase,
  type RampOperationSummary,
} from "../ramp/recovery/summaries.js";

type ObserveAttention = (
  ...args: [...Parameters<ObserveRamp>, event?: "display" | "forget"]
) => void;
export const RampAttentionContext = createContext<ObserveAttention>(() => {});

interface Attention {
  scope: { wallet: string | undefined };
  displayed: Set<string>;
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
  const scope = useMemo(() => ({ wallet }), [wallet]);
  const [state, set] = useState<Attention>(() => ({
    scope,
    displayed: new Set(),
    active: new Set(),
    saved: new Map(),
  }));
  const observe = useCallback<ObserveAttention>(
    (direction, id, reasons, event) => {
      set((current) => {
        if (!scope.wallet || current.scope !== scope) return current;
        const active = new Set(current.active);
        const key = `${direction}:${id}`;
        const displayed = new Set(current.displayed);
        if (direction === "offramp") {
          if (reasons.length) displayed.add(key);
          else displayed.delete(key);
          // A conclusive live result supersedes unchanged saved doubt. Hiding does not.
          if (!reasons.length && event !== "forget") active.delete(key);
        } else if (reasons.length) active.add(key);
        else active.delete(key);
        return { ...current, active, displayed };
      });
    },
    [scope],
  );

  // Only a changed saved fact can supersede a live observation. Storage
  // listeners also fire for unrelated writes, with freshly parsed rows.
  const displayed = scope === state.scope ? state.displayed : new Set<string>();
  const active = new Set(scope === state.scope ? state.active : []);
  const saved = new Map<string, string>();
  let changed = scope !== state.scope;
  function fresh(key: string, fact: string) {
    saved.set(key, fact);
    if (scope === state.scope && state.saved.get(key) === fact) return false;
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
    if (row.status !== "in_doubt") active.delete(key);
    else if (updated && row.stage === "deposit") active.add(key);
  }
  for (const key of state.saved.keys()) {
    if (key.startsWith("offramp:") && !saved.has(key)) active.delete(key);
  }
  if (changed || saved.size !== state.saved.size || active.size !== state.active.size)
    set({ scope, active, saved, displayed });
  const needs = (mode: string) =>
    !!wallet && [...active, ...displayed].some((key) => key.startsWith(mode + ":"));
  return { observe, needs };
}
