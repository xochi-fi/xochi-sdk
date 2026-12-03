import { isRecord } from "./internal.js";
import { TRADE_MODES, type TradeMode } from "./params.js";

/** A complete selection within the active Trade tab. */
export type TradeNavigation =
  | { tab: "trade"; mode: TradeMode }
  | { tab: "send"; receive: boolean }
  | { tab: "activity" | "claims" };

export function parseTradeNavigation(value: unknown): TradeNavigation | null {
  if (!isRecord(value)) return null;
  const { tab, mode, receive } = value;
  const fields = Object.keys(value).length;
  if (tab === "trade" && fields === 2) {
    const validMode = TRADE_MODES.find((candidate) => candidate === mode);
    return validMode === undefined ? null : { tab, mode: validMode };
  }
  if (tab === "send" && fields === 2 && typeof receive === "boolean") {
    return { tab, receive };
  }
  return (tab === "activity" || tab === "claims") && fields === 1 ? { tab } : null;
}

export function sameTradeNavigation(a: TradeNavigation, b: TradeNavigation | null): boolean {
  if (a.tab === "trade") return b?.tab === a.tab && b.mode === a.mode;
  if (a.tab === "send") return b?.tab === a.tab && b.receive === a.receive;
  return b?.tab === a.tab;
}
