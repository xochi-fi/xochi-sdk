import { createContext, useCallback, useState } from "react";
import type { ObserveRamp } from "../lib/rampLifecycle.js";

export const RampAttentionContext = createContext<ObserveRamp>(() => {});

type Live = Map<string, Parameters<ObserveRamp>[2]>;

// One store per Trade instance. A wallet change discards even in-memory orders
// that have no receipt. Late callbacks from the previous wallet cannot write.
export function useRampAttention(address?: string) {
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
  return { observe, live: state.live };
}
