import {
  findTokenByAddress,
  getTokenInfoForChain as registryTokenInfo,
  isChainId,
  type TokenInfo,
} from "@xochi/client";
import { expandedTradeRoutes } from "../config.js";

/** A long-tail token is one the widget knows only while the host's `longTailOriginsLive` is on. */
export const tokenListed = (token: Pick<TokenInfo, "longTail"> | undefined): boolean =>
  !token?.longTail || expandedTradeRoutes.longTail;

/** `@xochi/client`'s lookup, less the tokens this host does not list. */
export const getTokenInfoForChain: typeof registryTokenInfo = (address, chainId) =>
  isChainId(chainId) && !tokenListed(findTokenByAddress(chainId, address))
    ? undefined
    : registryTokenInfo(address, chainId);
