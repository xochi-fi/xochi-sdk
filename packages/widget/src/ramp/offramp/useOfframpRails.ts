/**
 * Live cash-out rails for Trade/Cash out, read through S5's offramp provider.
 *
 * Unlike W1's buyer-side discovery, this goes through the maker adapter, whose
 * `capabilities` overlays the user's seller readiness (oracle pause, identity
 * attestation, Seller Autopilot) on S2's live offers. Each input change drops
 * the previous read's result; a timer re-reads the clock at the next expiry so
 * a stale offer stops being selectable in place.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { RampIntent, RampOffer, RampSettlement } from "@xochi/client";
import type { PeerDiscoveryResult, PeerOfferEstimate } from "../peer/index.js";
import type { PeerIndicativePayout } from "../peer/types.js";
import { buildRampIntent, nextExpiry } from "../availability/model.js";
import type { OfframpPort, OfframpRuntime } from "./port.js";

export type OfframpRailsState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "done";
      intent: RampIntent;
      offers: readonly RampOffer[];
      estimates: readonly PeerOfferEstimate[];
      /** What offers paid at this read, for display only: never an estimate to review. */
      indicative: readonly PeerIndicativePayout[];
      availability: PeerDiscoveryResult["availability"];
    };

const UNREACHABLE: PeerDiscoveryResult["availability"] = {
  state: "temporarily_unavailable",
  reason_code: "capabilities_unavailable",
};

export function useOfframpRails(input: {
  port: OfframpPort;
  runtime: OfframpRuntime | undefined;
  settlement: RampSettlement | undefined;
  account: string | undefined;
  amount: string | undefined;
  currency: string;
  enabled: boolean;
  /** The amount is being dragged: nothing is read, and its release reads at once. */
  dragging: boolean;
}) {
  const { port, runtime, settlement, account, amount, currency, enabled, dragging } = input;
  const [state, setState] = useState<OfframpRailsState>({ status: "idle" });
  const [nonce, setNonce] = useState(0);
  const [now, setNow] = useState(() => port.now());
  /** The next read replaces the shown one only when it brings offers. */
  const quiet = useRef(false);
  const dragged = useRef(false);

  useEffect(() => {
    const keep = quiet.current;
    quiet.current = false;
    const wait = dragged.current && !dragging ? 0 : port.debounceMs;
    dragged.current = dragging;
    if (!enabled || !runtime || !settlement || !account || amount === undefined) {
      setState({ status: "idle" });
      return;
    }
    if (!keep) setState({ status: "loading" });
    if (dragging) return;
    let stale = false;
    const controller = new AbortController();
    const intent = buildRampIntent({
      direction: "offramp",
      amount,
      currency,
      recipient: account,
      settlement,
    });
    const timer = setTimeout(() => {
      void (async () => {
        let next: OfframpRailsState;
        try {
          const raw = (await runtime.provider.capabilities(
            intent,
            controller.signal,
          )) as PeerDiscoveryResult;
          const offers = runtime.provider.normalizeCapabilities(raw, intent);
          // Estimates only for offers still available after the maker readiness overlay.
          const live = new Set(
            offers.filter((o) => o.availability.state === "available").map((o) => o.offer_id),
          );
          next = {
            status: "done",
            intent,
            offers,
            estimates: (raw.estimates ?? []).filter((e) => live.has(e.offerId)),
            indicative: raw.indicative ?? [],
            availability: raw.availability ?? UNREACHABLE,
          };
        } catch {
          next = {
            status: "done",
            intent,
            offers: [],
            estimates: [],
            indicative: [],
            availability: UNREACHABLE,
          };
        }
        if (stale || (keep && next.status === "done" && next.offers.length === 0)) return;
        setNow(port.now());
        setState(next);
      })();
    }, wait);
    return () => {
      stale = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [port, runtime, settlement, account, amount, currency, enabled, dragging, nonce]);

  const offers = state.status === "done" ? state.offers : undefined;
  useEffect(() => {
    if (!offers) return;
    const at = nextExpiry(offers, now);
    if (at === undefined) return;
    const timer = setTimeout(() => setNow(port.now()), Math.max(0, at - now) + 1);
    return () => clearTimeout(timer);
  }, [port, offers, now]);

  // Loading at once, in the same render as the caller's own update: no frame
  // shows the previous read as current (the read effect re-checks its inputs).
  const refresh = useCallback(() => {
    setState((current) => (current.status === "idle" ? current : { status: "loading" }));
    setNonce((n) => n + 1);
  }, []);
  /** Reads again with everything on screen left as it is until the answer lands. */
  const renew = useCallback(() => {
    quiet.current = true;
    setNonce((n) => n + 1);
  }, []);
  return { state, now, refresh, renew };
}
