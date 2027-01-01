import { useCallback, useMemo } from "react";
import { getPublicClient } from "@wagmi/core";
import { useConfig } from "wagmi";
import type { PublicClient } from "viem";
import { listedTokenInfo } from "../../../lib/tokenInfo.js";
import { ERC5564_NATIVE_TOKEN } from "@xochi/signer";
import { pendingReads } from "../../../lib/heldMove/deps.js";
import { openedDeposits } from "../../../ramp/offramp/escrowSales.js";
import { isCashoutUsdc } from "../../../ramp/peer/cashoutMarket.js";
import { SALE_USDC } from "./cashout/saleRows.js";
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
  const reads = useMemo(() => pendingReads(clientFor, openedDeposits), [clientFor]);
  const tokenInfo = useCallback(
    (token: string, chainId: number): TokenInfo | undefined => {
      const chain = config.chains.find((chain) => chain.id === chainId);
      if (!chain) return undefined;
      // Base Sepolia's is in no registry.
      if (isCashoutUsdc({ chainId, token })) return SALE_USDC;
      if (token.toLowerCase() !== ERC5564_NATIVE_TOKEN) return listedTokenInfo(token, chainId);
      return { symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals };
    },
    [config],
  );
  return { clientFor, reads, tokenInfo };
}
