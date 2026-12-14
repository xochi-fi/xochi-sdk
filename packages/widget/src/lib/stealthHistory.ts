import { ERC5564_ANNOUNCER, STEALTH_SCHEME_ID, type StealthAnnouncement } from "@xochi/signer";
import { parseAbiItem, type PublicClient } from "viem";

/** Bound each user-requested historical scan and never silently truncate it. */
export const STEALTH_HISTORY_MAX_BLOCKS = 2_000;
const MAX_LOGS = 1_000;
const announcement = parseAbiItem(
  "event Announcement(uint256 indexed schemeId, address indexed stealthAddress, address indexed caller, bytes ephemeralPubKey, bytes metadata)",
);

export interface StealthHistoryRange {
  chainId: number;
  fromBlock: bigint;
  toBlock: bigint;
}

export async function readStealthHistory(
  client: Pick<PublicClient, "getBlock" | "getLogs">,
  range: StealthHistoryRange,
): Promise<StealthAnnouncement[]> {
  const { fromBlock, toBlock } = range;
  if (
    fromBlock < 0n ||
    toBlock < fromBlock ||
    toBlock - fromBlock >= BigInt(STEALTH_HISTORY_MAX_BLOCKS)
  ) {
    throw new Error("Choose an ordered Stealth history range of at most 2,000 blocks.");
  }
  // Unsupported finality or an unavailable RPC fails closed. The regular index
  // scan still shows pending rows separately.
  const finalized = await client.getBlock({ blockTag: "finalized" });
  if (finalized.number === null || toBlock > finalized.number) {
    throw new Error("Choose a Stealth history range within finalized blocks.");
  }
  const logs = await client.getLogs({
    address: ERC5564_ANNOUNCER,
    event: announcement,
    args: { schemeId: BigInt(STEALTH_SCHEME_ID) },
    fromBlock,
    toBlock,
    strict: true,
  });
  if (logs.length >= MAX_LOGS)
    throw new Error("Stealth history is too dense. Try a smaller range.");
  return logs.map((log) => {
    if (
      log.removed ||
      log.address.toLowerCase() !== ERC5564_ANNOUNCER.toLowerCase() ||
      log.args.schemeId !== BigInt(STEALTH_SCHEME_ID) ||
      log.blockNumber === null ||
      log.blockNumber < fromBlock ||
      log.blockNumber > toBlock ||
      log.blockNumber > BigInt(Number.MAX_SAFE_INTEGER) ||
      log.transactionHash === null ||
      log.logIndex === null
    ) {
      throw new Error("The network returned an invalid Stealth announcement.");
    }
    return {
      schemeId: STEALTH_SCHEME_ID,
      stealthAddress: log.args.stealthAddress,
      caller: log.args.caller,
      ephemeralPubKey: log.args.ephemeralPubKey,
      metadata: log.args.metadata,
      blockNumber: Number(log.blockNumber),
      txHash: log.transactionHash,
      logIndex: log.logIndex,
    };
  });
}
