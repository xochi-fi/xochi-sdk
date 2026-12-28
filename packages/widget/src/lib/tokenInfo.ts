import { findTokenByAddress, getTokenInfoForChain, isChainId, type TokenInfo } from "@xochi/client";
import { expandedTradeRoutes } from "../config.js";

/** A long-tail token is one the widget knows only while the host's `longTailOriginsLive` is on. */
export const tokenListed = (token: Pick<TokenInfo, "longTail"> | undefined): boolean =>
  !token?.longTail || expandedTradeRoutes.longTail;

/** `getTokenInfoForChain`, less the tokens this host does not list. */
export const listedTokenInfo: typeof getTokenInfoForChain = (address, chainId) =>
  isChainId(chainId) && !tokenListed(findTokenByAddress(chainId, address))
    ? undefined
    : getTokenInfoForChain(address, chainId);
