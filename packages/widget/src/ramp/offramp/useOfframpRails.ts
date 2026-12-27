/**
 * Live cash-out rails for Trade/Cash out, read through S5's offramp provider.
 *
 * Unlike W1's buyer-side discovery, this goes through the maker adapter, whose
 * `capabilities` overlays the user's seller readiness (oracle pause, identity
 * attestation, Seller Autopilot) on S2's live offers. Each input change drops
 * the previous read's result; a timer re-reads the clock at the next expiry so
 * a stale offer stops being selectable in place.
 */

import { useCallback, useEffect, useState } from "react";
import type { RampIntent, RampOffer, RampSettlement } from "@xochi/client";
import { userPresent } from "../../lib/userPresence.js";
import { PEER_FRESHNESS_MS } from "../peer/normalization.js";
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
      /** What offers pay now, for display only: never an estimate to review. */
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
}) {
  const { port, runtime, settlement, account, amount, currency, enabled } = input;
  const [state, setState] = useState<OfframpRailsState>({ status: "idle" });
  const [nonce, setNonce] = useState(0);
  const [now, setNow] = useState(() => port.now());

  useEffect(() => {
    if (!enabled || !runtime || !settlement || !account || amount === undefined) {
      setState({ status: "idle" });
      return;
    }
    let stale = false;
    const controller = new AbortController();
    setState({ status: "loading" });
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
        if (stale) return;
        setNow(port.now());
        setState(next);
      })();
    }, port.debounceMs);
    return () => {
      stale = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [port, runtime, settlement, account, amount, currency, enabled, nonce]);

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
  return { state, now, refresh };
}

/**
 * What the app waiting for account setup (`offerId`) would pay now. Setup can
 * outlast the read, so the figure alone is read again while someone is here; a
 * failed read changes nothing else, and an aged figure is not shown.
 */
export function useSetupPayout(input: {
  port: OfframpPort;
  runtime: OfframpRuntime | undefined;
  state: OfframpRailsState;
  offerId: string | undefined;
}): PeerIndicativePayout["receive"] | undefined {
  const { port, runtime, state, offerId } = input;
  const [later, setLater] = useState<{
    intent: RampIntent;
    indicative: readonly PeerIndicativePayout[];
  }>();
  const intent = state.status === "done" ? state.intent : undefined;
  const read = state.status === "done" ? state.indicative : [];
  const found = (later && later.intent === intent ? later.indicative : read).find(
    (item) => item.offerId === offerId,
  );

  useEffect(() => {
    if (!intent || !runtime || offerId === undefined) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (!userPresent()) return;
      runtime.provider.capabilities(intent, controller.signal).then(
        (raw) => {
          if (controller.signal.aborted) return;
          setLater({ intent, indicative: (raw as PeerDiscoveryResult).indicative ?? [] });
        },
        () => {},
      );
    }, PEER_FRESHNESS_MS / 2);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [intent, runtime, offerId]);

  const [, expire] = useState(0);
  const until = found && Date.parse(found.validUntil);
  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(() => expire(until), Math.max(0, until - port.now()) + 1);
    return () => clearTimeout(timer);
  }, [port, until]);
  return until !== undefined && until > port.now() ? found?.receive : undefined;
}
