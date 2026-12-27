/**
 * Where a held Stealth address sells its USDC (item 719), and every address such a sale signs
 * or is read from. One table for each chain, pinned here and never taken from a server.
 *
 * A production build sells on Base, in Peer's own escrow. A staging build sells only on Base
 * Sepolia, in Riddler's copy of that escrow, so it can take no real money.
 */

import { zeroAddress, type Address } from "viem";
import { CASHOUT_CHAIN } from "../../config.js";

export interface RateFeed {
  feed: Address;
  invert: boolean;
}

export interface CashoutMarket {
  chainId: number;
  /** Null: nothing is sold on this chain. */
  escrow: Address | null;
  usdc: Address;
  gatingService: Address;
  /** Peer's Chainlink adapter: the escrow and this app both read the feeds through it. */
  adapter: Address;
  /** Fiat per dollar or, for USD, dollars per USDC. A currency without one is not sold. */
  feeds: { USD: RateFeed; EUR?: RateFeed };
}

/**
 * PLACEHOLDER: Riddler's EscrowV2 copy on Base Sepolia, once deployed. It is the
 * `@base_sepolia_escrow` of Riddler's `peer_sale/config.ex`; null keeps Cash out off there.
 */
const BASE_SEPOLIA_ESCROW: Address | null = null;

export const CASHOUT_MARKETS = {
  8453: {
    chainId: 8453,
    escrow: "0x777777779d229cdF3110e9de47943791c26300Ef",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    gatingService: "0x396D31055Db28C0C6f36e8b36f18FE7227248a97",
    // The one Peer's SDK sells with (`getSpreadOracleConfig`) and the only one Riddler takes.
    // `getContracts` lists another with the same code.
    adapter: "0xfc81D1b5841e697973AF3072fc8E03Af76cb39EF",
    feeds: {
      USD: { feed: "0x7e860098F58bBFC8648a4311b374B1D669a2bc6B", invert: false },
      EUR: { feed: "0xc91D87E81faB8f93699ECf7Ee9B44D11e1D53F0F", invert: true },
    },
  },
  84532: {
    chainId: 84532,
    escrow: BASE_SEPOLIA_ESCROW as Address | null,
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    gatingService: zeroAddress,
    adapter: "0x43608D2aC2B25D58F16F7C113cC64e4DE8567FB9",
    feeds: { USD: { feed: "0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165", invert: false } },
  },
} satisfies Record<typeof CASHOUT_CHAIN, CashoutMarket>;

/** The one market this build sells on. Call it when needed: settings come after module load. */
export const cashoutMarket = (): CashoutMarket => CASHOUT_MARKETS[CASHOUT_CHAIN];

/** The USDC this build can sell. */
export const isCashoutUsdc = ({ chainId, token }: { chainId: number; token: string }): boolean => {
  const { chainId: sold, usdc, escrow } = cashoutMarket();
  return escrow !== null && chainId === sold && token.toLowerCase() === usdc.toLowerCase();
};
