import { useCallback, useMemo } from "react";
import { getPublicClient } from "@wagmi/core";
import { useConfig } from "wagmi";
import type { PublicClient } from "viem";
import { getTokenInfoForChain } from "../../../lib/tokenInfo.js";
import { ERC5564_NATIVE_TOKEN } from "@xochi/signer";
import { pendingReads } from "../../../lib/heldMove/deps.js";
import type { TokenInfo } from "./rows.js";

/** The configured networks' clients and the tokens the widget knows on them. */
export function useStealthChains() {
  const config = useConfig();
  const clientFor = useCallback(
    (chainId: number): PublicClient | undefined =>
      config.chains.some((chain) => chain.id === chainId)
        ? getPublicClient(config, { chainId })
        : undefined,
    [config],
  );
  const reads = useMemo(() => pendingReads(clientFor), [clientFor]);
  const tokenInfo = useCallback(
    (token: string, chainId: number): TokenInfo | undefined => {
      const chain = config.chains.find((chain) => chain.id === chainId);
      if (!chain) return undefined;
      if (token.toLowerCase() !== ERC5564_NATIVE_TOKEN) return getTokenInfoForChain(token, chainId);
      return { symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals };
    },
    [config],
  );
  return { clientFor, reads, tokenInfo };
}
