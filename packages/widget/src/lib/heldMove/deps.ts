import { parseAbi, type Address, type PublicClient } from "viem";
import { ENTRYPOINT_V08_ADDRESS } from "@xochi/signer";
import { HELD_MOVE_7702_DELEGATES, TRUSTED_ERC20_PAYMASTERS } from "@xochi/client";
import { API_URL } from "../../config.js";
import { authFetch } from "../authFetch.js";
import { balanceAt } from "../restealth.js";
import { createHeldMoveClient, type HeldPost } from "./client.js";
import type { HeldDeps } from "./flow.js";
import type { PendingReads } from "./pending.js";

const ENTRYPOINT_ABI = parseAbi([
  "function getNonce(address sender, uint192 key) view returns (uint256)",
]);

/** Base's block time; only a hint, since the block it leads to is checked. */
const BLOCK_SECONDS = 2;

export const workerPost: HeldPost = async (path, body) => {
  const response = await authFetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
};

export function heldDeps(
  clientFor: (chainId: number) => PublicClient | undefined,
  post: HeldPost = workerPost,
): HeldDeps {
  return {
    client: createHeldMoveClient(post),
    balance: async (row) => {
      const client = clientFor(row.chainId);
      if (!client) throw new Error("no client");
      return balanceAt(client, row.token, row.address as `0x${string}`);
    },
    blockNumber: async (chainId) => {
      const client = clientFor(chainId);
      if (!client) throw new Error("no client");
      return client.getBlockNumber({ cacheTime: 0 });
    },
    trustedDelegates: (chainId) => HELD_MOVE_7702_DELEGATES[chainId] ?? [],
    paymasters: (chainId) => TRUSTED_ERC20_PAYMASTERS[chainId] ?? [],
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

export function pendingReads(
  clientFor: (chainId: number) => PublicClient | undefined,
  openedDeposits: (
    client: PublicClient,
    address: Address,
    fromBlock: bigint,
    toBlock: bigint,
  ) => Promise<string[]>,
): PendingReads {
  const client = (chainId: number) => {
    const found = clientFor(chainId);
    if (!found) throw new Error("no client");
    return found;
  };
  return {
    block: async (chainId) => {
      const { number, timestamp } = await client(chainId).getBlock();
      return { number, time: Number(timestamp) };
    },
    finalBlock: async (chainId, after) => {
      const rpc = client(chainId);
      const { number, timestamp } = await rpc.getBlock({ blockTag: "finalized" });
      if (Number(timestamp) <= after) return null;
      // Days later, a block soon after `after` does as well and leaves less to search.
      const spare = Math.floor((Number(timestamp) - after) / BLOCK_SECONDS) - 30;
      if (spare <= 0) return { number };
      const earlier = await rpc.getBlock({ blockNumber: number - BigInt(spare) });
      return { number: Number(earlier.timestamp) > after ? earlier.number : number };
    },
    opened: (row, fromBlock, toBlock) =>
      openedDeposits(client(row.chainId), row.address as Address, fromBlock, toBlock),
    nonce: (chainId, sender, blockNumber) =>
      client(chainId).readContract({
        address: ENTRYPOINT_V08_ADDRESS,
        abi: ENTRYPOINT_ABI,
        functionName: "getNonce",
        args: [sender as `0x${string}`, 0n],
        ...(blockNumber !== undefined && { blockNumber }),
      }),
    balance: (row, blockNumber) =>
      balanceAt(client(row.chainId), row.token, row.address as `0x${string}`, blockNumber),
  };
}
