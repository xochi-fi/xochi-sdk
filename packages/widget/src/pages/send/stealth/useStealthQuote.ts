import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import type { RecipientDeps } from "../../../lib/recipient/index.js";
import type { QuoteRefusal } from "./copy.js";
import { discardQuote, quoteRow, type ReadyQuote, type StealthSendDeps } from "./quote.js";
import type { SendableRow } from "./rows.js";
import { shorten } from "./ShortAddress.js";
import { plainTarget, resolveTarget, type Target } from "./target.js";

export type QuoteState =
  | { status: "empty" | "looking" | "not_found" | "cant_send" | "cant_pay" }
  | { status: "refused"; refusal: QuoteRefusal }
  | { status: "ready"; quote: ReadyQuote; label: string; to: SentTo; invite: boolean };

/** Who a sent payment went to, as the Sent screen names them. */
export type SentTo =
  | { kind: "mine" }
  | { kind: "address"; address: string }
  | { kind: "name"; label: string };

function sentTo(quote: ReadyQuote, label: string, typed: string): SentTo {
  const route = quote.route;
  if (route.kind !== "plain")
    // A pasted Stealth address has no name: show it whole, tappable, like any address.
    return label.toLowerCase() === shorten(typed).toLowerCase() && typed.length > 20
      ? { kind: "address", address: typed }
      : { kind: "name", label };
  if (route.target.own) return { kind: "mine" };
  return label.toLowerCase() === shorten(route.target.address).toLowerCase()
    ? { kind: "address", address: route.target.address }
    : { kind: "name", label };
}

const LOOKUP_MS = 250;

export interface QuoteRequest {
  row: SendableRow;
  input: string;
  mine: boolean;
  wallet: Address;
  recipients: RecipientDeps | undefined;
  deps: StealthSendDeps;
  onRefusal: (refusal: QuoteRefusal) => void;
  onQuote?: (quote: ReadyQuote) => void;
}

export function useStealthQuote({
  row,
  input,
  mine,
  wallet,
  recipients,
  deps,
  onRefusal,
  onQuote,
}: QuoteRequest) {
  const [state, setState] = useState<QuoteState>({ status: "empty" });
  const [attempt, setAttempt] = useState(0);
  const live = useRef<ReadyQuote | null>(null);
  const refusalRef = useRef(onRefusal);
  refusalRef.current = onRefusal;
  const quoteRef = useRef(onQuote);
  quoteRef.current = onQuote;
  const value = input.trim();

  useEffect(() => {
    if (!mine && !value) {
      setState({ status: "empty" });
      return;
    }
    setState({ status: "looking" });
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      void (async () => {
        const target: Target = mine
          ? plainTarget(wallet, wallet, shorten(wallet))
          : recipients
            ? await resolveTarget(value, row, wallet, recipients, signal)
            : { kind: "unavailable" };
        if (signal.aborted) return;
        // A lookup that failed outright may pass later; offline only when the device says so.
        if (target.kind === "unavailable")
          return setState({
            status: "refused",
            refusal: navigator.onLine === false ? "offline" : "temporarily_unavailable",
          });
        if (target.kind === "not_found") return setState({ status: "not_found" });
        // An address this payment can't go to (zk.money, another network, a shielded alias).
        if (target.kind === "cant_send") return setState({ status: "cant_pay" });
        const answer = await quoteRow(row, target, deps);
        if (signal.aborted) {
          if (answer.status === "ready") discardQuote(answer.quote, deps);
          return;
        }
        if (answer.status === "refused") refusalRef.current(answer.refusal);
        if (answer.status !== "ready")
          return setState(answer.status === "refused" ? answer : { status: answer.status });
        live.current = answer.quote;
        quoteRef.current?.(answer.quote);
        setState({
          status: "ready",
          quote: answer.quote,
          label: target.label,
          to: sentTo(answer.quote, target.label, value),
          invite: target.kind === "address",
        });
      })().catch(() => {
        if (!signal.aborted) setState({ status: "refused", refusal: "unknown" });
      });
    }, LOOKUP_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (live.current) discardQuote(live.current, deps);
      live.current = null;
    };
  }, [row, value, mine, wallet, recipients, deps, attempt]);

  const expiresAt =
    state.status === "ready" && state.quote.kind === "payout" ? state.quote.review.expiresAt : null;
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = setTimeout(() => setAttempt((n) => n + 1), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  /** Hands the quote to the sender: it is no longer discarded here. */
  const take = (): ReadyQuote | null => {
    const quote = live.current;
    live.current = null;
    return quote;
  };
  /** Quote the same recipient again (Try again on a refusal that may pass). */
  const retry = () => setAttempt((n) => n + 1);
  return { state, take, retry };
}
