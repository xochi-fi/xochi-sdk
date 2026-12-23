import type { Address } from "viem";
import type { StealthKeys } from "@xochi/signer";
import type {
  ClaimResult,
  ReviewedStealthPayout,
  UseStealthClaimReturn,
} from "../../../hooks/useStealthClaim.js";
import {
  quoteHeld,
  sendHeld,
  type HeldDeps,
  type HeldQuote,
  type SendOutcome,
} from "../../../lib/heldMove/flow.js";
import {
  newOneTimeAddress,
  oneTimeHolds,
  wipeOneTime,
  type OneTimeAddress,
} from "../../../lib/heldMove/oneTime.js";
import type { HeldPayment } from "../../../lib/restealth.js";
import type { StealthRecipient } from "../stealthRecipient.js";
import type { QuoteRefusal } from "./copy.js";
import type { HeldMoveFlags } from "../../../lib/heldMove/capabilities.js";
import type { SendableRow } from "./rows.js";
import { routeFor, type PlainTarget, type Route, type StealthTarget } from "./target.js";

export interface StealthSendDeps {
  held: HeldDeps;
  heldKeys: (row: HeldPayment) => StealthKeys | null;
  payout: Pick<UseStealthClaimReturn, "preparePayout" | "confirmPayout" | "discardPayout">;
  flags: HeldMoveFlags;
  newOneTime?: (recipient: StealthRecipient) => OneTimeAddress;
}

type Sendable = Exclude<Route, { kind: "cant_send" }>;

interface OneTime {
  recipient: StealthRecipient;
  address: OneTimeAddress;
}

export type ReadyQuote = { route: Sendable; fee: bigint; arrives: bigint } & (
  | { kind: "held"; held: HeldQuote }
  | { kind: "payout"; review: ReviewedStealthPayout; oneTime?: OneTime }
);

export type QuoteAnswer =
  | { status: "ready"; quote: ReadyQuote }
  | { status: "refused"; refusal: QuoteRefusal; retryAfter?: number }
  | { status: "cant_send" };

const refused = (refusal: QuoteRefusal, retryAfter?: number): QuoteAnswer =>
  retryAfter === undefined
    ? { status: "refused", refusal }
    : { status: "refused", refusal, retryAfter };

export async function quoteRow(
  row: SendableRow,
  target: PlainTarget | StealthTarget,
  wallet: Address,
  deps: StealthSendDeps,
): Promise<QuoteAnswer> {
  if (row.kind === "held" && !deps.flags.heldMove) return { status: "cant_send" };
  const route = routeFor(target, row, wallet, deps.flags);
  const answer = await quoteRoute(row, route, deps);
  if (answer.status === "refused" && rerouted(row, answer.refusal))
    return quoteRoute(row, routeFor(target, row, wallet, deps.flags, true), deps);
  return answer;
}

/** Refusals of the one-time address that leave the normal address to try. */
const rerouted = (row: SendableRow, refusal: QuoteRefusal) =>
  refusal === "recipient_cannot_move_token" ||
  (row.kind === "payout" && refusal === "chain_unsupported");

/** A refused announced claim, in the held move's words (`announcement_unchecked` may pass later). */
function claimRefusal(category: string | undefined): QuoteRefusal {
  if (category === "announcement_unchecked") return "temporarily_unavailable";
  if (
    category === "announcement_invalid" ||
    category === "chain_unsupported" ||
    category === "recipient_cannot_move_token"
  )
    return category;
  return "unknown";
}

const oneTimeFor = (route: Sendable, deps: StealthSendDeps): OneTime | undefined =>
  route.kind === "one_time"
    ? {
        recipient: route.target.recipient,
        address: (deps.newOneTime ?? newOneTimeAddress)(route.target.recipient),
      }
    : undefined;

async function quoteRoute(
  row: SendableRow,
  route: Route,
  deps: StealthSendDeps,
): Promise<QuoteAnswer> {
  if (route.kind === "cant_send") return { status: "cant_send" };
  if (row.kind === "payout") {
    const oneTime = oneTimeFor(route, deps);
    const result = oneTime
      ? await deps.payout.preparePayout(row.payment, oneTime.address.address, {
          ephemeralPubKey: oneTime.address.ephemeralPubKey,
          viewTag: oneTime.address.viewTag,
        })
      : await deps.payout.preparePayout(
          row.payment,
          (route as { target: PlainTarget }).target.address,
        );
    if (!result.success) {
      if (oneTime) wipeOneTime(oneTime.address);
      return refused(oneTime ? claimRefusal(result.errorCategory) : "unknown");
    }
    const review = result.data;
    return {
      status: "ready",
      quote: {
        kind: "payout",
        route,
        review,
        fee: review.fee,
        arrives: review.amount,
        ...(oneTime && { oneTime }),
      },
    };
  }
  const keys = deps.heldKeys(row.held);
  if (!keys) return refused("unknown");
  const oneTime = oneTimeFor(route, deps);
  const destination = oneTime
    ? (oneTime.address.address as Address)
    : (route as { target: PlainTarget }).target.address;
  const quoted = await quoteHeld(
    { row: row.held, destination, ...(oneTime && { oneTime }) },
    keys,
    deps.held,
  );
  if (!quoted.ok) {
    if (oneTime) wipeOneTime(oneTime.address);
    return quoted.refusal
      ? refused(quoted.refusal, quoted.retryAfter)
      : refused(quoted.offline ? "offline" : "unknown");
  }
  const { prepared } = quoted.quote;
  const fee = prepared.mode === "sponsored" ? 0n : prepared.feeCap;
  return {
    status: "ready",
    quote: { kind: "held", route, held: quoted.quote, fee, arrives: prepared.amountOut },
  };
}

export function discardQuote(quote: ReadyQuote, deps: StealthSendDeps): void {
  if (quote.kind === "payout") {
    deps.payout.discardPayout();
    if (quote.oneTime) wipeOneTime(quote.oneTime.address);
  } else if (quote.held.input.oneTime) wipeOneTime(quote.held.input.oneTime.address);
}

const fromClaim = (result: ClaimResult): SendOutcome =>
  result.pending
    ? { status: "pending" }
    : !result.success
      ? { status: "failed" }
      : result.txHash
        ? { status: "landed", txHash: result.txHash }
        : { status: "landed" };

export async function sendQuote(
  row: SendableRow,
  quote: ReadyQuote,
  deps: StealthSendDeps,
): Promise<SendOutcome> {
  if (quote.kind === "payout") {
    if (row.kind !== "payout") return { status: "failed" };
    const { oneTime } = quote;
    if (quote.route.kind === "plain")
      return fromClaim(
        await deps.payout.confirmPayout(quote.review, row.payment, quote.route.target.address),
      );
    // The one-time address must still be the recipient's before anything is signed for it.
    if (!oneTime || !oneTimeHolds(oneTime.recipient, oneTime.address)) {
      if (oneTime) wipeOneTime(oneTime.address);
      return { status: "failed" };
    }
    const destination = oneTime.address.address;
    wipeOneTime(oneTime.address);
    return fromClaim(await deps.payout.confirmPayout(quote.review, row.payment, destination));
  }
  if (row.kind !== "held") return { status: "failed" };
  const keys = deps.heldKeys(row.held);
  return keys ? sendHeld(quote.held, keys, deps.held) : { status: "failed" };
}
