import { useEffect, type RefObject } from "react";
import { CHAIN_ICONS } from "../../../assets/chains/index.js";
import { TokenIcon } from "../../../components/TokenIcon.js";
import type { ExtendedChainId } from "../../../types/intent.js";

/** The network's logo; decorative, the name is always written beside it. */
export function ChainLogo({ chainId }: { chainId: number }) {
  const src = CHAIN_ICONS[chainId as ExtendedChainId];
  return src ? (
    <img src={src} alt="" aria-hidden="true" className="stealth-send__chain-logo" />
  ) : null;
}

/** The token's logo with its network's logo as a badge. Decorative. */
export function AssetMark({ symbol, chainId }: { symbol: string; chainId: number }) {
  return (
    <span className="stealth-send__mark" aria-hidden="true">
      <TokenIcon symbol={symbol} className="stealth-send__token-logo" />
      <ChainLogo chainId={chainId} />
    </span>
  );
}

/** Moves keyboard focus to a new screen's heading (or field) when it opens. */
export function useFocusOnOpen(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    if (enabled) ref.current?.focus();
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
