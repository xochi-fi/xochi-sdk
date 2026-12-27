/**
 * Live rates from the Chainlink feeds a Stealth cash-out uses (item 719), read as Peer's
 * escrow reads them: through the pinned oracle adapter (`cashoutMarket.ts`).
 */

import { encodeAbiParameters, isAddressEqual, parseAbi, size, slice, type Hex } from "viem";
import { cashoutMarket, type RateFeed } from "./cashoutMarket.js";
import type { MakerPublicClient } from "./liveReads.js";

const ABI = parseAbi([
  "function validateConfig(bytes config) view returns (bytes)",
  "function getRate(bytes config) view returns (bool valid, uint256 rate, uint256 updatedAt)",
]);

/** How far a feed's clock may be ahead of ours, as Riddler allows. */
const AHEAD_S = 30;

/** The adapter's config as `createDeposit` takes it. */
export const feedConfig = ({ feed, invert }: RateFeed): Hex =>
  encodeAbiParameters([{ type: "address" }, { type: "bool" }], [feed, invert]);

/** The feed has no answer fresh enough to sell by. */
export class RatePaused extends Error {}

/** The feed's rate, times 1e18: `RatePaused` when invalid or older than `maxAge` seconds. */
export async function feedRate(
  client: Pick<MakerPublicClient, "readContract">,
  source: RateFeed,
  maxAge: number,
  now: number = Date.now(),
): Promise<bigint> {
  const read = { address: cashoutMarket().adapter, abi: ABI } as const;
  // `getRate` takes only the short form: feed, its decimals, invert.
  const config = await client.readContract({
    ...read,
    functionName: "validateConfig",
    args: [feedConfig(source)],
  });
  if (
    size(config) !== 22 ||
    !isAddressEqual(slice(config, 0, 20), source.feed) ||
    slice(config, 21) !== (source.invert ? "0x01" : "0x00")
  )
    throw new Error("capability_unavailable");
  const [valid, rate, updatedAt] = await client.readContract({
    ...read,
    functionName: "getRate",
    args: [config],
  });
  const age = Math.floor(now / 1000) - Number(updatedAt);
  if (!valid || rate <= 0n || age > maxAge || age < -AHEAD_S) throw new RatePaused();
  return rate;
}
