/**
 * Sales as Peer's escrow itself has them (item 719), on Base and on Riddler's copy: finding,
 * following and withdrawing one needs nothing else, and tells Peer nothing.
 */

import {
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  zeroAddress,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { getContracts } from "@zkp2p/sdk";
import { PEER_ENVIRONMENT } from "../../config.js";
import { cashoutMarket } from "../peer/cashoutMarket.js";
import type { MakerPhase } from "../peer/offramp.js";

/** Amounts in USDC base units. */
export interface SaleFacts {
  /** For sale or reserved. */
  remaining: string;
  /** What a Withdraw returns now: held by no buyer, or by one whose time is up. */
  unmatched: string;
  filled: string;
  withdrawn: string;
  /** A last bit the escrow sent to Peer when it closed the sale. */
  swept: string;
  activeIntents: number;
  /** Closed to new buyers, as a Withdraw leaves a sale that one still holds a part of. */
  stopped: boolean;
  /** The block all this is from. */
  block: bigint;
}

export interface OpenSale {
  address: string;
  depositId: string;
}

const VIEWS = parseAbi([
  "struct Range { uint256 min; uint256 max; }",
  "struct Deposit { address depositor; address delegate; address token; Range intentAmountRange; bool acceptingIntents; uint256 remainingDeposits; uint256 outstandingIntentAmount; address intentGuardian; bool retainOnEmpty; }",
  "function depositCounter() view returns (uint256)",
  "function getDeposit(uint256 depositId) view returns (Deposit)",
  "function getDepositIntentHashes(uint256 depositId) view returns (bytes32[])",
  "function getExpiredIntents(uint256 depositId) view returns (bytes32[] expired, uint256 reclaimable)",
]);

/** Under the range every public RPC takes for one `eth_getLogs`; about an hour of blocks. */
const LOG_BLOCKS = 2_000n;
/** Deposits read in one call. */
const BATCH = 1_000n;

/** The escrow's events `name` matching `args` in these blocks, both included. */
async function escrowEvents<Args>(
  client: Pick<PublicClient, "getLogs">,
  name: string,
  args: Record<string, unknown>,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<Args[]> {
  const event = getContracts(8453, PEER_ENVIRONMENT).abis.escrowV2?.find(
    (entry) => entry.type === "event" && entry.name === name,
  ) as AbiEvent | undefined;
  const { escrow } = cashoutMarket();
  if (!event || fromBlock > toBlock) throw new Error("peer_in_doubt");
  const found: Args[] = [];
  for (let from = fromBlock; from <= toBlock; from += LOG_BLOCKS) {
    const last = from + LOG_BLOCKS - 1n;
    const logs = await client.getLogs({
      address: escrow,
      event,
      args,
      fromBlock: from,
      toBlock: last < toBlock ? last : toBlock,
      strict: true,
    });
    for (const log of logs as unknown as { args: Args }[]) found.push(log.args);
  }
  return found;
}

/** The deposits `address` opened in these blocks, both included, from the escrow's own events. */
export async function openedDeposits(
  client: Pick<PublicClient, "getLogs">,
  address: Address,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<string[]> {
  const opened = await escrowEvents<{ depositId: bigint }>(
    client,
    "DepositReceived",
    { depositor: address },
    fromBlock,
    toBlock,
  );
  return [...new Set(opened.map(({ depositId }) => depositId.toString()))];
}

const least = (a: bigint, b: bigint) => (a < b ? a : b);

export function escrowSales(client: PublicClient) {
  const { escrow, firstDeposit } = cashoutMarket();
  const views = { address: escrow, abi: VIEWS } as const;
  /**
   * Each sale as last read here. The escrow keeps no history and forgets a deposit once it is
   * empty, so what moved since is told by its events; what moved before is not known.
   */
  const known = new Map<
    string,
    { block: bigint; left: bigint; filled: bigint; withdrawn: bigint; swept: bigint }
  >();

  return {
    /** The deposit a landed op opened for `address`; a bundler sent it, so only the event says. */
    async opened(address: Address, txHash: Hex): Promise<string> {
      const { status, logs } = await client.getTransactionReceipt({ hash: txHash });
      const events = parseEventLogs({
        abi: getContracts(8453, PEER_ENVIRONMENT).abis.escrowV2 as Abi,
        eventName: "DepositReceived",
        logs: logs.filter((log) => isAddressEqual(log.address, escrow)),
      }) as unknown as { args: { depositId: bigint; depositor: Address } }[];
      const [own, ...more] = events.filter(({ args }) => isAddressEqual(args.depositor, address));
      if (status !== "success" || !own || more.length > 0) throw new Error("peer_in_doubt");
      return own.args.depositId.toString();
    },

    /**
     * The open sales of `addresses`: every deposit since `firstDeposit` is read and matched here,
     * so the search tells the node nothing of ours (following a sale does). Rejects when any
     * could not be read, or the node does not have the block it is all read at.
     */
    async openSales(addresses: readonly string[]): Promise<OpenSale[]> {
      if (addresses.length === 0) return [];
      const own = new Set(addresses.map((address) => address.toLowerCase()));
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      const next = await client.readContract({
        ...views,
        functionName: "depositCounter",
        blockNumber,
      });
      if (next < firstDeposit) throw new Error("peer_in_doubt");
      const found: OpenSale[] = [];
      for (let from = firstDeposit; from < next; from += BATCH) {
        const ids = Array.from(
          { length: Number(least(BATCH, next - from)) },
          (_, i) => from + BigInt(i),
        );
        const deposits = await client.multicall({
          allowFailure: false,
          batchSize: 0,
          blockNumber,
          contracts: ids.map(
            (id) => ({ ...views, functionName: "getDeposit", args: [id] }) as const,
          ),
        });
        deposits.forEach(({ depositor, remainingDeposits, outstandingIntentAmount }, i) => {
          const address = depositor.toLowerCase();
          if (own.has(address) && remainingDeposits + outstandingIntentAmount > 0n)
            found.push({ address, depositId: String(ids[i]) });
        });
      }
      return found;
    },

    async facts({ address, depositId }: OpenSale): Promise<SaleFacts> {
      const id = BigInt(depositId);
      const block = await client.getBlockNumber({ cacheTime: 0 });
      const at = { ...views, args: [id], blockNumber: block } as const;
      const [now, hashes, [, reclaimable]] = await Promise.all([
        client.readContract({ ...at, functionName: "getDeposit" }),
        client.readContract({ ...at, functionName: "getDepositIntentHashes" }),
        client.readContract({ ...at, functionName: "getExpiredIntents" }),
      ]);
      const last = known.get(depositId);
      // No depositor: closed, or not opened yet as far as this node knows.
      const ours = isAddressEqual(now.depositor, zeroAddress)
        ? last ||
          id <
            (await client.readContract({
              ...views,
              functionName: "depositCounter",
              blockNumber: block,
            }))
        : isAddressEqual(now.depositor, address as Address);
      if (!ours) throw new Error("peer_in_doubt");
      const left = now.remainingDeposits + now.outstandingIntentAmount;
      let { filled, withdrawn, swept } = last ?? { filled: 0n, withdrawn: 0n, swept: 0n };
      const gone = last ? last.left - left : 0n;
      // A node behind the last read has nothing new to say.
      if (last && (gone < 0n || block < last.block)) throw new Error("peer_in_doubt");
      let told = true;
      if (last && gone > 0n) {
        const sum = (name: string) =>
          escrowEvents<{ amount?: bigint; dustAmount?: bigint }>(
            client,
            name,
            { depositId: id },
            last.block + 1n,
            block,
          ).then((events) => events.reduce((n, e) => n + (e.amount ?? e.dustAmount ?? 0n), 0n));
        try {
          const [back, dust] = await Promise.all([sum("DepositWithdrawn"), sum("DustCollected")]);
          const returned = least(gone, back);
          const kept = least(gone - returned, dust);
          withdrawn += returned;
          swept += kept;
          filled += gone - returned - kept;
        } catch (error) {
          // Withdraw needs no history: only a sale that is over waits for it.
          if (left === 0n) throw error;
          told = false;
        }
      }
      if (told) known.set(depositId, { block, left, filled, withdrawn, swept });
      return {
        remaining: String(left),
        unmatched: String(now.remainingDeposits + reclaimable),
        filled: String(filled),
        withdrawn: String(withdrawn),
        swept: String(swept),
        activeIntents: hashes.length,
        stopped: !now.acceptingIntents,
        block,
      };
    },
  };
}

/**
 * Where a sale is; the public cash-out's own rules. One that closed before it was ever read
 * counts as returned: its address is read again and the sale is not listed.
 */
export function salePhase(facts: SaleFacts): MakerPhase {
  const filled = BigInt(facts.filled) > 0n;
  if (BigInt(facts.remaining) === 0n && facts.activeIntents === 0)
    return filled ? "delivered" : "returned";
  if (filled) return "delivering";
  return facts.activeIntents > 0 ? "matched" : "awaiting_buyer";
}

/** What was put up for sale, as far as this page saw it: after a reload, what was left by then. */
export const saleSold = (facts: SaleFacts) =>
  BigInt(facts.remaining) + BigInt(facts.filled) + BigInt(facts.withdrawn) + BigInt(facts.swept);
