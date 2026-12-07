/**
 * What the token picker's info menus show and link: a token's contract address
 * and a chain's explorer. Every URL is built from `@xochi/client`'s explorer
 * config (`CHAIN_EXPLORERS`, `TRON_EXPLORER`, `CANTON_EXPLORER`,
 * `getExplorerAddressUrl`); nothing here names an explorer itself.
 */

import {
  CANTON_EXPLORER,
  CHAIN_EXPLORERS,
  TRON_EXPLORER,
  getExplorerAddressUrl,
  isCantonDestinationChainId,
  isChainId,
  isTronChainId,
  type SelectableChainId,
} from "@xochi/client";
import { getAddress, isAddress } from "viem";
import type { Token } from "../types/intent.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const NATIVE_SENTINEL = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

/**
 * The address to show and copy for a token, or null when it has none: a native
 * asset (ETH, POL, xDAI, TRX: no contract), a Canton instrument (a party id, not
 * a contract address), or a shielded Xochi token (chain 0, no explorer). EVM
 * addresses come back checksummed; Tron base58 is case-sensitive and verbatim.
 */
export function tokenContractAddress(token: Pick<Token, "address" | "chainId">): string | null {
  const { address, chainId } = token;
  if (isCantonDestinationChainId(chainId)) return null;
  if (isTronChainId(chainId)) return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address) ? address : null;
  if (!isChainId(chainId)) return null;
  const lower = address.toLowerCase();
  if (lower === ZERO || lower === NATIVE_SENTINEL || !isAddress(address, { strict: false })) {
    return null;
  }
  return getAddress(address);
}

/** `0x1234…abcd`: enough to tell two contracts apart at a glance. */
export function shortAddress(address: string): string {
  return address.length <= 12 ? address : `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** The token's page on its chain's explorer ("" when the chain has none). */
export function tokenExplorerUrl(chainId: SelectableChainId, address: string): string {
  return getExplorerAddressUrl(chainId, address);
}

/** The chain's explorer home ("" when there is none). */
export function chainExplorerUrl(chainId: SelectableChainId): string {
  if (isTronChainId(chainId)) return TRON_EXPLORER;
  if (isCantonDestinationChainId(chainId)) return CANTON_EXPLORER;
  return isChainId(chainId) ? CHAIN_EXPLORERS[chainId] : "";
}
