/**
 * Who and what a line of money is about, drawn: a token with its network's
 * badge, a payment app's logo, and a privacy mode as glyph plus word. Each
 * carries its own accessible name, so the line needs no extra words.
 */

import { tokenLabel, EXTENDED_CHAIN_NAMES } from "@xochi/client";
import { AZTEC_ICON, CHAIN_ICONS } from "../assets/chains/index.js";
import { railLogo } from "../assets/rails/index.js";
import type { ExtendedChainId } from "../types/intent.js";
import { ArrowRightIcon } from "./Icons.js";
import { modeIcon } from "./SettlementIcons.js";
import { RailLogo } from "./RailLogo.js";
import { TokenIcon } from "./TokenIcon.js";

/** 28 px token, 18 px network badge. `chainId` "zkmoney" is zk.money's own mark. */
export function TokenMark({
  symbol,
  chainId,
}: {
  symbol: string;
  chainId?: ExtendedChainId | "zkmoney";
}) {
  const badge =
    chainId === "zkmoney" ? AZTEC_ICON : chainId === undefined ? undefined : CHAIN_ICONS[chainId];
  const network =
    chainId === "zkmoney"
      ? "zk.money"
      : chainId === undefined
        ? undefined
        : (EXTENDED_CHAIN_NAMES[chainId as keyof typeof EXTENDED_CHAIN_NAMES] ??
          `chain ${chainId}`);
  const name = network === undefined ? tokenLabel(symbol) : `${tokenLabel(symbol)} on ${network}`;
  return (
    <span className="token-mark" role="img" aria-label={name} title={name}>
      <TokenIcon symbol={symbol} className="token-mark__token" />
      {badge && <img src={badge} alt="" className="token-mark__network" draggable={false} />}
    </span>
  );
}

/** The payment app: its logo, or its name when the widget has no logo for it. */
export function RailMark({ id, label, prefix }: { id: string; label: string; prefix?: string }) {
  const name = prefix ? `${prefix} ${label}` : label;
  if (!railLogo(id)) return <span className="rail-mark rail-mark--name">{label}</span>;
  return (
    <span className="rail-mark" data-rail={id} role="img" aria-label={name} title={label}>
      <RailLogo id={id} />
    </span>
  );
}

export function FlowArrow() {
  return (
    <span className="flow-arrow" role="img" aria-label="to">
      <ArrowRightIcon />
    </span>
  );
}

/** Public or Stealth: always the glyph and the word. */
export function ModeTag({ mode }: { mode: "Public" | "Stealth" | "Shielded" }) {
  return (
    <span className="mode-tag">
      {modeIcon(mode)}
      {mode}
    </span>
  );
}
