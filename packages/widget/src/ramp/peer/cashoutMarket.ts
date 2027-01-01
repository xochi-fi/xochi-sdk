/**
 * Where a held Stealth address sells its USDC (item 719), and every address such a sale signs
 * or is read from. One table for each chain, pinned here. A server's own are only compared with
 * these (`servedMarket`), never used in their place.
 *
 * A production build sells on Base, in Peer's own escrow. A staging build sells only on Base
 * Sepolia, in Riddler's copy of that escrow, so it can take no real money.
 */

import { zeroAddress, type Address } from "viem";
import { z } from "zod";
import { CASHOUT_CHAIN } from "../../config.js";

export interface RateFeed {
  feed: Address;
  invert: boolean;
}

export interface CashoutMarket {
  chainId: number;
  escrow: Address;
  /**
   * The oldest deposit searched for ours, pinned by hand: no build sold before it. Raising it
   * hides older sales that are still open.
   */
  firstDeposit: bigint;
  usdc: Address;
  gatingService: Address;
  /** Peer's Chainlink adapter: this app reads the feed through it. */
  adapter: Address;
  /** Dollars per USDC. */
  usdFeed: RateFeed;
}

export const CASHOUT_MARKETS = {
  8453: {
    chainId: 8453,
    escrow: "0x777777779d229cdF3110e9de47943791c26300Ef",
    // The escrow's `depositCounter` on 1 January 2027, before any release could sell.
    firstDeposit: 12_025n,
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    gatingService: "0x396D31055Db28C0C6f36e8b36f18FE7227248a97",
    // The one Peer's SDK sells with (`getSpreadOracleConfig`) and the only one Riddler takes.
    // `getContracts` lists another with the same code.
    adapter: "0xfc81D1b5841e697973AF3072fc8E03Af76cb39EF",
    usdFeed: { feed: "0x7e860098F58bBFC8648a4311b374B1D669a2bc6B", invert: false },
  },
  84532: {
    chainId: 84532,
    // Riddler's copy of EscrowV2, and its CREATE2 copy of Peer's adapter (f62b2f1).
    escrow: "0x1867ca7B74d3143b80fA74b93f0Ae51Ebacf19Bc",
    firstDeposit: 0n,
    // Circle's test USDC: symbol USDC, 6 decimals.
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    gatingService: zeroAddress,
    adapter: "0x43608D2aC2B25D58F16F7C113cC64e4DE8567FB9",
    usdFeed: { feed: "0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165", invert: false },
  },
} satisfies Record<typeof CASHOUT_CHAIN, CashoutMarket>;

/**
 * The most an open leaves at its address while no server limits say: Riddler's fee limit (0.25
 * USDC) and reserve (0.10), as of January 2027. Only for what the lists leave out.
 */
export const OPEN_LEAVES = 350_000n;

/** The one market this build sells on. Call it when needed: settings come after module load. */
export const cashoutMarket = (): CashoutMarket => CASHOUT_MARKETS[CASHOUT_CHAIN];

const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The USDC this build can sell. */
export const isCashoutUsdc = ({ chainId, token }: { chainId: number; token: string }): boolean => {
  const { chainId: sold, usdc } = cashoutMarket();
  return chainId === sold && isSame(token, usdc);
};

const servedSchema = z.object({
  escrow: z.string(),
  token: z.string(),
  gatingService: z.string(),
  oracleAdapter: z.string(),
  oracleFeeds: z.object({ USD: z.object({ address: z.string(), invert: z.boolean() }) }),
});

/**
 * Whether the addresses the server sells by (`heldCashoutMarkets`, by chain id) are the pinned
 * ones. One that serves none leaves the pins to stand. A sale needs all of them; taking one back
 * needs only its escrow and USDC, so a new price adapter strands no open sale.
 */
export function servedMarket(markets: unknown): { opens: boolean; withdraws: boolean } {
  if (markets === undefined || markets === null) return { opens: true, withdraws: true };
  const { chainId, escrow, usdc, gatingService, adapter, usdFeed } = cashoutMarket();
  const market = (markets as Record<string, unknown>)[chainId];
  const back = servedSchema.pick({ escrow: true, token: true }).safeParse(market);
  const withdraws =
    back.success && isSame(back.data.escrow, escrow) && isSame(back.data.token, usdc);
  const served = servedSchema.safeParse(market);
  return {
    withdraws,
    opens:
      withdraws &&
      served.success &&
      isSame(served.data.gatingService, gatingService) &&
      isSame(served.data.oracleAdapter, adapter) &&
      isSame(served.data.oracleFeeds.USD.address, usdFeed.feed) &&
      served.data.oracleFeeds.USD.invert === usdFeed.invert,
  };
}
