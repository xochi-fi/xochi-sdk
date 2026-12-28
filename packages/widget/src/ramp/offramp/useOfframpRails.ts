/**
 * Live cash-out rails for Trade/Cash out, read through S5's offramp provider.
 *
 * Unlike W1's buyer-side discovery, this goes through the maker adapter, whose
 * `capabilities` overlays the user's seller readiness (oracle pause, identity
 * attestation, Seller Autopilot) on S2's live offers. Each input change drops
 * the previous read's result; a timer re-reads the clock at the next expiry so
 * a stale offer stops being selectable in place.
 *
 * With a `fallback` currency, a read that finds no app is asked once more in
 * that currency before anything is shown; its answer lands together with the
 * switch, which is not read again.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RampIntent, RampOffer, RampSettlement } from "@xochi/client";
import type { PeerDiscoveryResult, PeerOfferEstimate } from "../peer/index.js";
import type { PeerIndicativePayout } from "../peer/types.js";
import { buildRampIntent, nextExpiry, railCard } from "../availability/model.js";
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

/** The app wants its account registered first: listed, not yet selectable. */
export const wantsAccount = ({ availability }: RampOffer): boolean =>
  availability.state === "setup_required" &&
  availability.requirement_codes.includes("maker_account_setup");

export interface CurrencyFallback {
  currency: string;
  /** Called in the update that brings the offers, with those that take the cash-out: the
   * caller shows `currency` from then on. */
  onSwitch: (takers: readonly RampOffer[]) => void;
}

/** One read, the offers in it that take the cash-out, and whether Peer answered at all. */
async function readRails(
  port: OfframpPort,
  { provider }: OfframpRuntime,
  settlement: RampSettlement,
  intent: RampIntent,
  signal: AbortSignal,
): Promise<{
  read: Extract<OfframpRailsState, { status: "done" }>;
  takers: readonly RampOffer[];
  answered: boolean;
}> {
  try {
    const raw = (await provider.capabilities(intent, signal)) as PeerDiscoveryResult;
    const offers = provider.normalizeCapabilities(raw, intent);
    // Estimates only for offers still available after the maker readiness overlay.
    const live = new Set(
      offers.filter((o) => o.availability.state === "available").map((o) => o.offer_id),
    );
    const now = port.now();
    return {
      read: {
        status: "done",
        intent,
        offers,
        estimates: (raw.estimates ?? []).filter((e) => live.has(e.offerId)),
        indicative: raw.indicative ?? [],
        availability: raw.availability ?? UNREACHABLE,
      },
      takers: offers.filter(
        (o) => wantsAccount(o) || railCard(o, intent, settlement, now).selectable,
      ),
      answered: raw.code !== "provider_timeout" && raw.code !== "capabilities_unavailable",
    };
  } catch {
    return {
      read: {
        status: "done",
        intent,
        offers: [],
        estimates: [],
        indicative: [],
        availability: UNREACHABLE,
      },
      takers: [],
      answered: false,
    };
  }
}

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
  /** Where to look when no app pays `currency`. */
  fallback: CurrencyFallback | undefined;
}) {
  const { port, runtime, settlement, account, amount, currency, enabled, dragging } = input;
  const [state, setState] = useState<OfframpRailsState>({ status: "idle" });
  const [nonce, setNonce] = useState(0);
  const [now, setNow] = useState(() => port.now());
  /** The next read replaces the shown one only when it brings offers. */
  const quiet = useRef(false);
  const dragged = useRef(false);
  const fallback = useRef(input.fallback);
  useLayoutEffect(() => {
    fallback.current = input.fallback;
  });
  /** What a switch was answered for: the effect it re-runs has nothing to read. */
  const switched = useRef("");

  useEffect(() => {
    const keep = quiet.current;
    quiet.current = false;
    const wait = dragged.current && !dragging ? 0 : port.debounceMs;
    dragged.current = dragging;
    const inputs = (code: string) => JSON.stringify([account, amount, code, nonce, dragging]);
    const answered = switched.current === inputs(currency);
    switched.current = "";
    if (!enabled || !runtime || !settlement || !account || amount === undefined) {
      setState({ status: "idle" });
      return;
    }
    if (answered) return;
    if (!keep) setState({ status: "loading" });
    if (dragging) return;
    let stale = false;
    const controller = new AbortController();
    const read = (code: string) =>
      readRails(
        port,
        runtime,
        settlement,
        buildRampIntent({
          direction: "offramp",
          amount,
          currency: code,
          recipient: account,
          settlement,
        }),
        controller.signal,
      );
    const timer = setTimeout(() => {
      void (async () => {
        const first = await read(currency);
        let next = first.read;
        const other =
          !stale && first.answered && first.takers.length === 0 ? fallback.current : undefined;
        if (other) {
          const second = await read(other.currency);
          if (!stale && second.takers.length > 0) {
            next = second.read;
            switched.current = inputs(other.currency);
            other.onSwitch(second.takers);
          }
        }
        if (stale || (keep && next.offers.length === 0)) return;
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
