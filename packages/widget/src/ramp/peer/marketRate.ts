/**
 * The market rate Cash out sells at: fiat per USDC, 18 decimals, no premium.
 * EUR and GBP follow the Chainlink feed Peer's escrow reads (the pinned SDK's
 * oracle config), with a floor below the rate shown; USD is fixed at 1.
 */
import { getSpreadOracleConfig } from "@zkp2p/sdk";
import {
  decodeFunctionResult,
  encodeFunctionData,
  multicall3Abi,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import type { MakerPublicClient } from "./liveReads.js";
import type { PayoutCurrency } from "./payouts.js";

const ONE = 10n ** 18n;
const DAY_S = 86_400;
/** The most the feed may have moved since its reading a day earlier. */
const MAX_DAY_MOVE_PERCENT = 3n;
/** What a following rate may fall to: 1% below the rate shown. */
const FLOOR_PERCENT = 99n;
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
/** Rounds back to look for a day-old reading: EUR posts about hourly, GBP daily. */
const ROUNDS_BACK = [
  ...Array.from({ length: 48 }, (_, i) => BigInt(i + 1)),
  ...[56n, 64n, 80n, 96n, 128n, 192n, 256n, 384n, 512n],
];
const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function getRoundData(uint80) view returns (uint80, int256, uint256, uint256, uint80)",
]);

function broken(): never {
  throw new Error("capability_unavailable");
}
const divideUp = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** The feed behind a currency, or undefined for USD. */
function marketFeed(currency: PayoutCurrency) {
  if (currency === "USD") return undefined;
  const config = getSpreadOracleConfig(currency);
  // The feeds quote USD per unit of fiat; a rate is the inverse.
  return config?.invert ? config : broken();
}

/** The current market rate; refuses a feed over a day old or one that jumped. */
export async function readMarketRate(
  client: Pick<MakerPublicClient, "readContract">,
  currency: PayoutCurrency,
  blockNumber: bigint,
): Promise<bigint> {
  const feed = marketFeed(currency);
  if (!feed) return ONE;
  const target = feed.feed as Address;
  // Aged by the block's clock, as the escrow ages it; a device's can be wrong.
  const [[round, answer, , updatedAt], blockTime] = await Promise.all([
    client.readContract({
      address: target,
      abi: feedAbi,
      functionName: "latestRoundData",
      blockNumber,
    }),
    client.readContract({
      address: MULTICALL3,
      abi: multicall3Abi,
      functionName: "getCurrentBlockTimestamp",
      blockNumber,
    }),
  ]);
  if (answer <= 0n || blockTime - updatedAt > BigInt(feed.maxStaleness)) broken();
  const past = await client.readContract({
    address: MULTICALL3,
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [
      ROUNDS_BACK.filter((back) => back < round).map((back) => ({
        target,
        allowFailure: true,
        callData: encodeFunctionData({
          abi: feedAbi,
          functionName: "getRoundData",
          args: [round - back],
        }),
      })),
    ],
    blockNumber,
  });
  let dayEarlier: bigint | undefined;
  for (const { success, returnData } of past) {
    // A round before the feed's current contract has no answer.
    if (!success) continue;
    const [, value, , at] = decodeFunctionResult({
      abi: feedAbi,
      functionName: "getRoundData",
      data: returnData,
    });
    if (value > 0n && at > 0n && at <= updatedAt - BigInt(DAY_S)) {
      dayEarlier = value;
      break;
    }
  }
  if (dayEarlier === undefined) broken();
  const move = answer > dayEarlier ? answer - dayEarlier : dayEarlier - answer;
  if (move * 100n > dayEarlier * MAX_DAY_MOVE_PERCENT) broken();
  // Rounded as Peer's rate adapter rounds it.
  return divideUp(ONE * 10n ** BigInt(feed.decimals), answer);
}

/** EUR and GBP as the escrow stores them: the feed, and a floor under it. USD: undefined. */
export function followingRate(currency: PayoutCurrency, rate: bigint) {
  const feed = marketFeed(currency);
  if (!feed) return undefined;
  return {
    minConversionRate: divideUp(rate * FLOOR_PERCENT, 100n),
    oracleRateConfig: {
      adapter: feed.adapter,
      adapterConfig: feed.adapterConfig as Hex,
      spreadBps: 0,
      maxStaleness: feed.maxStaleness,
    },
  };
}

/** The least a shown estimate can pay, or undefined when its rate is fixed. */
export function minimumPayout(currency: string, receiveAtomic: string): string | undefined {
  if (currency !== "EUR" && currency !== "GBP") return undefined;
  return ((BigInt(receiveAtomic) * FLOOR_PERCENT) / 100n).toString();
}
