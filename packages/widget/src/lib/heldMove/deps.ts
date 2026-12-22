import type { PublicClient } from "viem";
import { HELD_MOVE_7702_DELEGATES, TRUSTED_ERC20_PAYMASTERS } from "@xochi/client";
import { API_URL } from "../../config.js";
import { authFetch } from "../authFetch.js";
import { balanceAt } from "../restealth.js";
import { createHeldMoveClient, type HeldPost } from "./client.js";
import type { HeldDeps } from "./flow.js";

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
    trustedDelegates: (chainId) => HELD_MOVE_7702_DELEGATES[chainId] ?? [],
    paymasters: (chainId) => TRUSTED_ERC20_PAYMASTERS[chainId] ?? [],
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
