/**
 * Live Peer rail discovery for one surface (Buy or Trade/Cash out).
 *
 * Reads through S2's `fetchPeerCapabilities`; the context only lets a test or
 * the screenshot harness substitute in-memory Peer reads. Each amount,
 * currency or account change aborts the previous request and discards its
 * result, so a slow response for an old amount never repaints the rails. A
 * timer re-reads the clock at the next offer expiry, so an offer past its
 * `valid_until` stops being selectable without a reload.
 *
 * Auto-refresh: with `autoRefresh` set, a result that will expire (an offer's
 * `valid_until` or the lookup's `offerStatusUntil`, both capped at
 * PEER_FRESHNESS_MS by S2) is re-read in the background, AUTO_REFRESH_LEAD_MS
 * before it expires, so the list stays fresh while the surface is visible.
 * The previous result stays on screen until the new one lands. Guards:
 *   - only while enabled and the document is visible; hiding the document,
 *     switching tabs, changing the intent or unmounting aborts the read;
 *   - one read in flight, and no two reads start within
 *     AUTO_REFRESH_MIN_INTERVAL_MS (a short Peer expiry cannot drive a storm);
 *   - a result with nothing that expires (a failed read: no offers, no
 *     lookup expiry) schedules nothing, so an erroring API is not retried in a
 *     loop and the user falls back to "Check again".
 * With `"present"` (a rail is selected) a read also needs someone at the page
 * (lib/userPresence); otherwise the result expires as usual. The caller turns
 * auto-refresh off while a purchase is locked.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { RampDirection, RampIntent, RampSettlement } from "@xochi/client";
import { fetchPeerCapabilities, peerConfiguration } from "../peer/index.js";
import type { PeerDiscoveryResult } from "../peer/index.js";
import { buildRampIntent, nextExpiry } from "./model.js";
import { userPresent } from "../../lib/userPresence.js";
import { ONRAMP_CANARY_CAP_ATOMIC, TIMEOUTS } from "../../config.js";

export interface RampDiscoveryPort {
  discover(intent: RampIntent, user: string, signal?: AbortSignal): Promise<PeerDiscoveryResult>;
  /** Validated Base USDC settlement, or undefined when the SDK config fails validation. */
  settlement(): RampSettlement | undefined;
  now(): number;
  debounceMs: number;
  /**
   * Deployment canary cap for a purchase (Base USDC atomic), or undefined for
   * none. Absent on a port means no cap.
   */
  onrampCanaryCap?(): string | undefined;
}

function liveSettlement(): RampSettlement | undefined {
  try {
    return peerConfiguration().settlement;
  } catch {
    return undefined;
  }
}

export const LIVE_RAMP_DISCOVERY: RampDiscoveryPort = {
  discover: (intent, user, signal) => fetchPeerCapabilities(intent, { user, signal }),
  settlement: liveSettlement,
  now: () => Date.now(),
  debounceMs: TIMEOUTS.quoteDebounce,
  onrampCanaryCap: () => ONRAMP_CANARY_CAP_ATOMIC,
};

/** How long before expiry a background re-read starts. */
export const AUTO_REFRESH_LEAD_MS = 3_000;
/** Minimum spacing between two discovery reads started by auto-refresh. */
export const AUTO_REFRESH_MIN_INTERVAL_MS = 10_000;

const failed = (): PeerDiscoveryResult => ({
  estimates: [],
  offers: [],
  availability: {
    state: "temporarily_unavailable",
    reason_code: "capabilities_unavailable",
  },
});

/**
 * When a result stops being fresh: its earliest `available` offer's
 * `valid_until` or the lookup's `offerStatusUntil`, past or future. Undefined
 * when nothing in it expires (a failed or empty read).
 */
export function resultExpiry(result: PeerDiscoveryResult): number | undefined {
  let at = result.offerStatusUntil ?? Infinity;
  for (const offer of result.offers) {
    if (offer.availability.state !== "available") continue;
    const until = Date.parse(offer.availability.valid_until);
    if (Number.isFinite(until)) at = Math.min(at, until);
  }
  return Number.isFinite(at) ? at : undefined;
}

function subscribeVisibility(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
const documentVisible = (): boolean =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

export const RampDiscoveryContext = createContext<RampDiscoveryPort>(LIVE_RAMP_DISCOVERY);

export type RampDiscoveryState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; intent: RampIntent; result: PeerDiscoveryResult };

export interface RampDiscoveryInput {
  direction: RampDirection;
  /** Canonical USDC atomic amount, or undefined while none is entered. */
  amount: string | undefined;
  currency: string;
  /** The connected wallet: the onramp recipient and the offramp seller. */
  account: string | undefined;
  /** Only the visible surface reads Peer. */
  enabled: boolean;
  /** Re-read expiring results in the background (module header). Default off. */
  autoRefresh?: boolean | "present";
}

/** Whether an onramp amount exceeds the deployment cap. Unset cap: never. */
export function overOnrampCap(amount: string | undefined, cap: string | undefined): boolean {
  return amount !== undefined && cap !== undefined && BigInt(amount) > BigInt(cap);
}

export function useRampDiscovery({
  direction,
  amount,
  currency,
  account,
  enabled,
  autoRefresh = false,
}: RampDiscoveryInput) {
  const port = useContext(RampDiscoveryContext);
  const settlement = useMemo(() => port.settlement(), [port]);
  const cap = direction === "onramp" ? port.onrampCanaryCap?.() : undefined;
  const capped = overOnrampCap(amount, cap);
  const [state, setState] = useState<RampDiscoveryState>({ status: "idle" });
  const [nonce, setNonce] = useState(0);
  const [now, setNow] = useState(() => port.now());
  const visible = useSyncExternalStore(subscribeVisibility, documentVisible, () => true);
  /** port.now() when the last discovery read started, manual or automatic. */
  const lastRead = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (
      !enabled ||
      capped ||
      amount === undefined ||
      account === undefined ||
      settlement === undefined
    ) {
      setState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    setState({ status: "loading" });
    const intent = buildRampIntent({ direction, amount, currency, recipient: account, settlement });
    const timer = setTimeout(() => {
      lastRead.current = port.now();
      void port
        .discover(intent, account, controller.signal)
        .catch(failed)
        .then((result) => {
          if (controller.signal.aborted) return;
          setNow(port.now());
          setState({ status: "done", intent, result });
        });
    }, port.debounceMs);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [port, settlement, direction, amount, currency, account, enabled, capped, nonce]);

  const offers = state.status === "done" ? state.result.offers : undefined;
  const offerStatusUntil = state.status === "done" ? state.result.offerStatusUntil : undefined;
  useEffect(() => {
    if (!offers) return;
    const at = Math.min(
      nextExpiry(offers, now) ?? Infinity,
      offerStatusUntil !== undefined && offerStatusUntil > now ? offerStatusUntil : Infinity,
    );
    if (!Number.isFinite(at)) return;
    const timer = setTimeout(() => setNow(port.now()), Math.max(0, at - now) + 1);
    return () => clearTimeout(timer);
  }, [port, offers, offerStatusUntil, now]);

  const live = autoRefresh !== false && enabled && visible && !capped;
  const needsPresence = autoRefresh === "present";
  useEffect(() => {
    if (!live || state.status !== "done") return;
    const { intent, result } = state;
    const start = port.now();
    const expiry = resultExpiry(result);
    // Nothing expires (a failed read): no background read, the user checks again.
    if (expiry === undefined) return;
    const due = Math.max(
      expiry - AUTO_REFRESH_LEAD_MS,
      (lastRead.current ?? -Infinity) + AUTO_REFRESH_MIN_INTERVAL_MS,
    );
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        if (needsPresence && !userPresent()) return;
        lastRead.current = port.now();
        void port
          .discover(intent, intent.recipient, controller.signal)
          .catch(failed)
          .then((next) => {
            if (controller.signal.aborted) return;
            setNow(port.now());
            setState({ status: "done", intent, result: next });
          });
      },
      Math.max(0, due - start),
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [port, state, live, needsPresence]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { state, now, readClock: port.now, settlement, refresh, cap: capped ? cap : undefined };
}
