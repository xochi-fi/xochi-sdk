/**
 * The restealth half of the scan set (`@xochi/spec` SPEC §2.4, item 416 stage 0).
 *
 * A claim's private default sends the payout to `P''`, a fresh stealth address of the
 * receiver's OWN meta-address, from the deterministic ephemeral
 * `r = keccak256(viewingPriv || address(P') || "xochi-restealth-v1") mod n`. Stage 0
 * announces nothing on-chain for it (no new on-chain link), so nothing indexes it: the
 * client recomputes it from the payouts it matched, which is what this does.
 *
 * Recovery walks every hop (SPEC §2.4): from each matched `address(P')`, follow the
 * restealth destination while the address it came from was spent from (nonce > 0, the
 * signal a claimed EIP-7702 EOA leaves). A hop holding a balance is listed as held.
 *
 * Riddler sponsors claims of its own payout records only, so a held `P''` is never a
 * sponsored claim: the widget moves it as path 4a of docs/guides/claim-without-xochi.md
 * (`heldMove.ts`), or the self-claim CLI does.
 */

import { erc20Abi, type Hex, type PublicClient } from "viem";
import { ERC5564_NATIVE_TOKEN, restealthDestination, type StealthKeys } from "@xochi/signer";
import type { MatchedSource } from "./stealth.js";

/** Hops walked from one payout. A chain of claims longer than this is not Xochi's doing. */
export const MAX_RESTEALTH_HOPS = 8;

/** Funds at a restealth destination: the receiver's, at an address nothing announced. */
export interface HeldPayment {
  chainId: number;
  /** `P''` (or a later hop), lowercase. */
  address: string;
  /** The address whose claim paid this hop (`address(P')` or the hop before). */
  source: string;
  token: string;
  amount: bigint;
}

type RestealthKeys = Pick<
  StealthKeys,
  "spendingKey" | "viewingKey" | "spendingPubKey" | "viewingPubKey"
>;

/**
 * The private default destination for claiming the payout owned by `owner`
 * (`address(P')`, the stealth EOA: for a legacy payout, the SimpleAccount's owner).
 * Throws when the keys do not round-trip, before anything signs a transfer to it.
 */
export function privateDestination(keys: RestealthKeys, owner: string): Hex {
  return restealthDestination(keys, owner).stealthAddress as Hex;
}

export async function balanceAt(
  client: PublicClient,
  token: string,
  holder: Hex,
  blockNumber?: bigint,
): Promise<bigint> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  if (token.toLowerCase() === ERC5564_NATIVE_TOKEN)
    return client.getBalance({ address: holder, ...at });
  return client.readContract({
    address: token as Hex,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [holder],
    ...at,
  });
}

/**
 * Walk every matched source's restealth hops on one chain. Throws on any failed read:
 * an unread hop cannot be reported as empty, so the caller marks the scan incomplete.
 */
export async function scanRestealth(
  sources: readonly MatchedSource[],
  keys: RestealthKeys,
  client: PublicClient,
  chainId: number,
  /**
   * Filled with every hop that has sent an op, holding a balance or not: the only
   * addresses an open Peer sale can belong to (item 719).
   */
  moved?: HeldPayment[],
): Promise<HeldPayment[]> {
  const held: HeldPayment[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const root = `${source.owner.toLowerCase()}:${source.token.toLowerCase()}`;
    if (seen.has(root)) continue;
    seen.add(root);
    let from: string = source.owner;
    for (let hop = 0; hop < MAX_RESTEALTH_HOPS; hop++) {
      const next = privateDestination(keys, from);
      const amount = await balanceAt(client, source.token, next);
      const row = {
        chainId,
        address: next.toLowerCase(),
        source: from.toLowerCase(),
        token: source.token,
        amount,
      };
      if (amount > 0n) held.push(row);
      // A claimed hop has sent at least one op (its nonce moved); an unclaimed one
      // ends the walk.
      const nonce = await client.getTransactionCount({ address: next });
      if (nonce === 0) break;
      moved?.push(row);
      from = next;
    }
  }
  return held;
}
