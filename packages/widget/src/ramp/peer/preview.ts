import {
  checkRampOffer,
  parseRamp,
  type RampErrorCode,
  type RampIntent,
  type RampOffer,
  type RampPreview,
} from "@xochi/client";
import { digest, PEER_FRESHNESS_MS } from "./normalization.js";
import { checkPeerAbort, PeerReadAborted, peerConfiguration, readPeerQuotes } from "./discovery.js";
import type { PeerDiscoveryOptions } from "./types.js";
export type PeerPreviewResult =
  /** `offer` is the observation this preview was read from; its window is the preview's. */
  | { ok: true; preview: RampPreview; offer: RampOffer; estimate: boolean }
  | { ok: false; code: RampErrorCode; replacement?: RampPreview; estimate?: boolean };
/** Always re-read. A replacement quote must be reviewed before it is accepted. */
export async function previewPeerOffer(
  offer: unknown,
  intent: unknown,
  operationId: string,
  options: PeerDiscoveryOptions = {},
): Promise<PeerPreviewResult> {
  try {
    checkPeerAbort(options.signal);
    const now = (options.now ?? Date.now)(),
      config = peerConfiguration(options);
    const check = checkRampOffer(offer, intent, config.settlement, now);
    if (!check.ok) return check;
    if (Date.parse(check.offer.observed_at) < now - PEER_FRESHNESS_MS)
      return { ok: false, code: "quote_expired" };
    // The public offer ID binds the complete request, including region, recipient and rail.
    if (check.offer.offer_id !== digest([check.intent, check.offer.rail.id]))
      return { ok: false, code: "quote_changed" };
    const read = await readEstimate(check.offer, check.intent, operationId, options);
    // The reviewed offer must still hold once the read returns.
    const original = checkRampOffer(
      check.offer,
      check.intent,
      config.settlement,
      (options.now ?? Date.now)(),
    );
    if (!original.ok) return original;
    if (!read.ok) return read;
    const { preview, offer: observed } = read;
    if (check.offer.capability_revision !== observed.capability_revision)
      return {
        ok: false,
        code: "quote_changed",
        replacement: preview,
        estimate: check.intent.direction === "offramp",
      };
    return {
      ok: true,
      preview,
      offer: observed,
      estimate: check.intent.direction === "offramp",
    };
  } catch (error) {
    checkPeerAbort(options.signal);
    if (error instanceof PeerReadAborted) throw error;
    return { ok: false, code: "capability_unavailable" };
  }
}

/**
 * Re-read the estimate for an approved request whose estimate has lapsed. The
 * stored offer is only the request's identity here (rail, offer ID), never a
 * freshness claim: its age is the reason for the read. The caller compares
 * `offer.capability_revision` (rate, bounds, fees, seller) to decide whether
 * the terms the user approved still hold.
 */
export async function renewPeerEstimate(
  offer: RampOffer,
  intent: RampIntent,
  operationId: string,
  options: PeerDiscoveryOptions = {},
): Promise<PeerPreviewResult> {
  try {
    checkPeerAbort(options.signal);
    const config = peerConfiguration(options);
    // Shape and binding only, judged at the offer's own observation time.
    const check = checkRampOffer(offer, intent, config.settlement, Date.parse(offer.observed_at));
    if (!check.ok) return check;
    if (check.offer.offer_id !== digest([check.intent, check.offer.rail.id]))
      return { ok: false, code: "quote_changed" };
    const read = await readEstimate(check.offer, check.intent, operationId, options);
    if (!read.ok) return read;
    return { ...read, estimate: check.intent.direction === "offramp" };
  } catch (error) {
    checkPeerAbort(options.signal);
    if (error instanceof PeerReadAborted) throw error;
    return { ok: false, code: "capability_unavailable" };
  }
}

/** One live read for the offer's request and rail, as a preview of that observation. */
async function readEstimate(
  offer: RampOffer,
  intent: RampIntent,
  operationId: string,
  options: PeerDiscoveryOptions,
): Promise<
  { ok: true; preview: RampPreview; offer: RampOffer } | { ok: false; code: RampErrorCode }
> {
  const config = peerConfiguration(options);
  const fresh = await readPeerQuotes(intent, options, offer.rail.id);
  const assessedAt = (options.now ?? Date.now)();
  const quote = fresh.quotes.find((q) => q.offer.rail.id === offer.rail.id);
  if (!quote || !checkRampOffer(quote.offer, intent, config.settlement, assessedAt).ok)
    return { ok: false, code: fresh.result.code ?? "capability_unavailable" };
  const availability = quote.offer.availability;
  if (availability.state !== "available") return { ok: false, code: "capability_unavailable" };
  const preview: RampPreview = {
    contract_version: "ramp/1",
    kind: "preview",
    operation_id: operationId,
    quote_id: crypto.randomUUID(),
    offer_id: quote.offer.offer_id,
    capability_revision: quote.offer.capability_revision,
    request_digest: digest(intent),
    pay: quote.pay,
    receive: quote.receive,
    fees: quote.fees,
    expires_at: availability.valid_until,
    leg_order: ["peer"],
    disclosures: quote.offer.disclosures,
  };
  if (!parseRamp(preview).ok) return { ok: false, code: "invalid_request" };
  return { ok: true, preview, offer: quote.offer };
}
