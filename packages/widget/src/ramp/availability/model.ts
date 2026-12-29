/**
 * Rail availability model for Trade/Buy and Send/payment_app.
 *
 * Pure functions over S2's normalized `RampOffer`s; no I/O. Selectability is
 * `checkRampOffer` against the validated Base USDC settlement at the given
 * clock, nothing else: a static label, a host parameter or a stale observation
 * can explain a rail but never make it selectable. Every reason is text built
 * from bounded snake_case codes, so a card reads the same without colour.
 */

import {
  atomic,
  checkRampOffer,
  type RampAvailability,
  type RampDirection,
  type RampIntent,
  type RampOffer,
  type RampSettlement,
} from "@xochi/client";

/** USDC and Peer's fiat quote precision are both six decimals (ramp/peer/README.md). */
export const RAMP_DECIMALS = 6;

/** Canonical USDC amount from what the user typed; no JS number touches the value. */
export function parseRampAmount(input: string): string | undefined {
  const value = input.trim();
  const match = /^(\d{1,24})(?:\.(\d{0,6}))?$/.exec(value);
  if (!match) return undefined;
  const whole = match[1].replace(/^0+(?=\d)/, "");
  const fraction = (match[2] ?? "").padEnd(RAMP_DECIMALS, "0");
  const digits = `${whole}${fraction}`.replace(/^0+(?=\d)/, "");
  return digits === "0" ? undefined : digits;
}

/** Exact Base USDC amount, paid (offramp) or received (onramp), to the connected wallet. */
export function buildRampIntent(input: {
  direction: RampDirection;
  amount: string;
  currency: string;
  recipient: string;
  settlement: RampSettlement;
}): RampIntent {
  return {
    contract_version: "ramp/1",
    kind: "intent",
    direction: input.direction,
    exact: {
      side: "crypto",
      money: { asset: input.settlement, atomic: atomic(input.amount) },
    },
    fiat: { kind: "fiat", currency: input.currency, decimals: RAMP_DECIMALS },
    crypto: input.settlement,
    recipient: input.recipient,
  };
}

/** Display names for rail ids Peer returns. Availability comes only from live data. */
export const RAIL_NAMES: Readonly<Record<string, string>> = {
  venmo: "Venmo",
  revolut: "Revolut",
  wise: "Wise",
  zelle: "Zelle",
  cashapp: "Cash App",
  paypal: "PayPal",
  monzo: "Monzo",
  mercadopago: "Mercado Pago",
  chime: "Chime",
  n26: "N26",
  monobank: "Monobank",
  upi: "UPI",
  xmoney: "X Money",
  alipay: "Alipay",
};

export function railName(offer: Pick<RampOffer, "rail">): string {
  return Object.hasOwn(RAIL_NAMES, offer.rail.id) ? RAIL_NAMES[offer.rail.id] : offer.rail.label;
}

export type RailCardState = RampAvailability["state"] | "expired";

export interface RailCard {
  id: string;
  name: string;
  state: RailCardState;
  selectable: boolean;
  /** Short status, e.g. "Available" or "Setup required". */
  status: string;
  /** Why, in a sentence. */
  reason: string;
  /** What the user can do next, when anything. */
  next?: string;
  /** Temporarily unavailable: when Peer suggests checking again. */
  retryAfter?: string;
  /** Requirements that stay true even for an available rail. */
  needs: string[];
}

const STATUS: Record<RailCardState, string> = {
  available: "Available",
  setup_required: "Setup required",
  temporarily_unavailable: "Unavailable",
  not_supported: "Not supported",
  availability_unknown: "Unconfirmed",
  expired: "Expired",
};

/** Setup requirements: what is missing, and the step that clears it. */
const REQUIREMENTS: Readonly<Record<string, { reason: string; next: string }>> = {
  peer_desktop_extension_or_app: {
    reason: "Desktop only",
    next: "Buy on desktop",
  },
  peer_dispute_stake: {
    reason: "Needs Peer stake, or payout can be held 14 days",
    next: "Add stake in Peer",
  },
  peer_identity_enrollment: {
    reason: "Account not verified",
    next: "Verify your account in Peer",
  },
  peer_contract_wallet: {
    reason: "Smart wallet",
    next: "Peer doesn't support smart wallets",
  },
  maker_account_setup: {
    reason: "Account setup needed",
    next: "Set up your account below",
  },
  maker_seller_credential: {
    reason: "Account not verified",
    next: "Verify your account in Peer",
  },
};

/** Interaction requirements on an otherwise available offer. */
const NEEDS: Readonly<Record<string, string>> = {
  peer_extension: "Peer extension or app",
  user_payment: "Pay from your own account",
  own_payment_account: "Your own account",
  maker_estimate: "Estimated rate, not locked",
  asynchronous_partial_fills: "Fills can arrive in parts",
};

function reasonFor(
  availability: Exclude<RampAvailability, { state: "available" }>,
  direction: RampDirection,
): string {
  if (availability.state === "setup_required") {
    const known = availability.requirement_codes
      .map((c) => REQUIREMENTS[c]?.reason)
      .filter((r): r is string => r !== undefined);
    return known.length ? known.join(" ") : "Setup needed in Peer";
  }
  const code = availability.reason_code;
  switch (availability.state) {
    case "temporarily_unavailable":
      return code === "capabilities_unavailable"
        ? direction === "onramp"
          ? "Lookup failed"
          : "Peer unreachable"
        : "No liquidity right now";
    case "not_supported":
      return "Unsupported for this amount";
    case "availability_unknown":
      if (code === "capability_unavailable" && direction === "offramp")
        return "Not confirmed by Peer";
      if (code === "capability_unavailable") return "No fresh offer";
      if (code === "capabilities_unavailable") return "Peer unreachable";
      if (code === "invalid_request") return "USD only";
      return "Not confirmed";
  }
}

function nextFor(
  availability: Exclude<RampAvailability, { state: "available" }>,
): string | undefined {
  switch (availability.state) {
    case "setup_required": {
      const steps = availability.requirement_codes
        .map((c) => REQUIREMENTS[c]?.next)
        .filter((r): r is string => r !== undefined);
      return steps.length ? steps.join(" ") : "Finish setup in Peer";
    }
    case "temporarily_unavailable":
      return availability.retry_after ? "Check again later" : "Check again soon";
    case "not_supported":
      return "Try another app or amount";
    case "availability_unknown":
      return "Check again later";
  }
}

export function formatRampTime(value: string | number | Date, dateOnly = false): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime())
    ? "Time unavailable"
    : dateOnly
      ? date.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })
      : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** "Jan 6": a day within weeks, so the year says nothing. */
export const formatRampDay = (value: Date): string =>
  value.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

/** One card per offer, at `now`. Only `checkRampOffer` can make a card selectable. */
export function railCard(
  offer: RampOffer,
  intent: RampIntent,
  settlement: RampSettlement,
  now: number,
): RailCard {
  const needs = offer.interaction.requirement_codes
    .map((c) => NEEDS[c])
    .filter((n): n is string => n !== undefined);
  const base = { id: offer.rail.id, name: railName(offer), needs };
  const { availability } = offer;
  if (availability.state === "available") {
    const check = checkRampOffer(offer, intent, settlement, now);
    if (check.ok)
      return {
        ...base,
        state: "available",
        selectable: true,
        status: STATUS.available,
        reason:
          offer.direction === "offramp"
            ? `Estimate, not locked. Until ${formatRampTime(availability.valid_until)}.`
            : `Valid until ${formatRampTime(availability.valid_until)}.`,
      };
    const expired = check.code === "quote_expired";
    return {
      ...base,
      state: expired ? "expired" : "availability_unknown",
      selectable: false,
      status: expired ? STATUS.expired : STATUS.availability_unknown,
      reason: expired ? "Offer expired" : "Offer changed",
      next: "Check again",
    };
  }
  return {
    ...base,
    state: availability.state,
    selectable: false,
    status: STATUS[availability.state],
    reason: reasonFor(availability, offer.direction),
    next: nextFor(availability),
    ...(availability.state === "temporarily_unavailable" && availability.retry_after
      ? { retryAfter: availability.retry_after }
      : {}),
  };
}

/** A result with no offers still explains itself (mobile web, unreachable, unknown). */
export function overallCard(
  availability: RampAvailability,
  direction: RampDirection,
): Omit<RailCard, "id" | "name" | "needs"> {
  if (
    direction === "onramp" &&
    availability.state === "temporarily_unavailable" &&
    availability.reason_code === "capability_unavailable" &&
    !availability.retry_after
  )
    return {
      state: availability.state,
      selectable: false,
      status: "No offer",
      reason: "No offers for this amount",
      next: "Try another amount",
    };
  if (
    direction === "onramp" &&
    availability.state === "temporarily_unavailable" &&
    availability.reason_code === "capabilities_unavailable" &&
    !availability.retry_after
  )
    return {
      state: availability.state,
      selectable: false,
      status: "Lookup failed",
      reason: "Couldn’t reach Peer",
    };
  if (availability.state === "available")
    return {
      state: "availability_unknown",
      selectable: false,
      status: STATUS.availability_unknown,
      reason: "No apps for this request",
    };
  return {
    state: availability.state,
    selectable: false,
    status: STATUS[availability.state],
    reason: reasonFor(availability, direction),
    next: nextFor(availability),
    ...(availability.state === "temporarily_unavailable" && availability.retry_after
      ? { retryAfter: availability.retry_after }
      : {}),
  };
}

/** Next instant a currently selectable offer stops being selectable, if any. */
export function nextExpiry(offers: readonly RampOffer[], now: number): number | undefined {
  let next: number | undefined;
  for (const offer of offers) {
    if (offer.availability.state !== "available") continue;
    const at = Date.parse(offer.availability.valid_until);
    if (Number.isFinite(at) && at > now && (next === undefined || at < next)) next = at;
  }
  return next;
}

/** Full facts, expandable before rail choice and always visible at review before consent. */
export function rampFacts(direction: RampDirection): string[] {
  const shared = [
    "Transfers, amounts and addresses are public.",
    `The ${direction === "offramp" ? "buyer" : "seller"} sees your name and payment info.`,
    "Peer handles your payment data.",
  ];
  return direction === "onramp"
    ? [
        ...shared,
        "No refund for expired or unverifiable payments.",
        "No Peer stake: Venmo and PayPal can be held 14 days.",
      ]
    : ["Your own account only.", ...shared, "Rates can change. Payouts can arrive in parts."];
}

/**
 * The payment app to preselect: the one used last when it is still among the
 * choices, else the best estimate (Buy: the least fiat to pay; Cash out: the
 * most fiat received), else the first choice. Never a guess at an app the
 * user cannot use: only ids in `choices` come back.
 */
export function preferredRail(input: {
  direction: RampDirection;
  choices: readonly { id: string; offerId: string }[];
  estimates: readonly { offerId: string; pay: { atomic: string }; receive: { atomic: string } }[];
  last?: string;
}): string | undefined {
  const { direction, choices, estimates, last } = input;
  if (last && choices.some((choice) => choice.id === last)) return last;
  let best: { id: string; value: bigint } | undefined;
  for (const choice of choices) {
    const estimate = estimates.find((e) => e.offerId === choice.offerId);
    if (!estimate) continue;
    const value = BigInt(direction === "onramp" ? estimate.pay.atomic : estimate.receive.atomic);
    if (!best || (direction === "onramp" ? value < best.value : value > best.value))
      best = { id: choice.id, value };
  }
  return best?.id ?? choices[0]?.id;
}
