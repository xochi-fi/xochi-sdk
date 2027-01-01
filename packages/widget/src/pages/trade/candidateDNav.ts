/**
 * Candidate D's section bar (owner decision D1): Swap / Ramp / Transfer /
 * Claim / Activity, over the classic tabs and modes, so the embed contract's
 * ids (`initialTab`, `tabs`, `initialMode`, the navigation events) are
 * unchanged. Swap is Trade in swap mode; Ramp is Trade in Buy or Cash out,
 * with those two as a nested choice when both are offered; Transfer is Send;
 * Claim is Claims. Classic keeps Trade / Send / Activity / Claims.
 */

import type { TradeMode, WidgetTab, WidgetTabId } from "./WidgetTabs.js";

export type CandidateDNavId = "swap" | "ramp" | "send" | "claims" | "activity";

export interface CandidateDNavInput {
  /** The top-level tabs shown, in any order. */
  tabs: readonly WidgetTab[];
  /** The Trade modes offered. */
  modes: readonly TradeMode[];
  attention?: boolean;
}

/** The bar's entries, in the artboard's order; each names the panel it shows. */
export function candidateDNav({
  tabs,
  modes,
  attention,
}: CandidateDNavInput): WidgetTab<CandidateDNavId>[] {
  const shown = new Map(tabs.map((tab) => [tab.id, tab]));
  const nav: WidgetTab<CandidateDNavId>[] = [];
  if (shown.has("trade") && modes.includes("swap"))
    nav.push({ id: "swap", label: "Swap", panel: "trade" });
  if (shown.has("trade") && modes.some((mode) => mode !== "swap"))
    nav.push({ id: "ramp", label: "Ramp", panel: "trade", attention });
  const send = shown.get("send");
  if (send) nav.push({ ...send, id: "send", label: "Transfer" });
  const claims = shown.get("claims");
  if (claims) nav.push({ ...claims, id: "claims", label: "Claim" });
  const activity = shown.get("activity");
  if (activity) nav.push({ ...activity, id: "activity", label: "Activity" });
  return nav;
}

/** The entry showing for a tab and mode. */
export function candidateDNavActive(tab: WidgetTabId, mode: TradeMode): CandidateDNavId {
  if (tab === "trade") return mode === "swap" ? "swap" : "ramp";
  return tab;
}
