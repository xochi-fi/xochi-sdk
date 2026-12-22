/**
 * One "Move to my wallet": switch the wallet to the row's chain, top `P''` up with
 * only the gas it lacks, then sign `P''`'s own transfer to the wallet (`heldMove.ts`).
 *
 * Safe to retry at any step: the shortfall is read live, a top-up still in flight in
 * this tab is waited for, and an unmined transfer from `P''` stops a second one.
 */

import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex, PublicClient } from "viem";
import type { StealthKeys } from "@xochi/signer";
import type { HeldPayment } from "./restealth.js";
import { heldPrivateKey, l1DataFee, planMove, type NoPlan } from "./heldMove.js";

export type MoveFailure = NoPlan | "locked" | "busy" | "declined" | "switch" | "no_gas" | "failed";

export type MoveResult = { moved: true; txHash: Hex } | { moved: false; reason: MoveFailure };

export interface MoveDeps {
  client: PublicClient;
  wallet: Address;
  walletChainId: number | undefined;
  switchChain: (chainId: number) => Promise<void>;
  sendGas: (to: Address, value: bigint) => Promise<Hex>;
  isRejection: (error: unknown) => boolean;
  /** Top-ups sent from this tab and not seen mined yet, by lowercase held address. */
  inFlight: Map<string, Hex>;
}

const fail = (reason: MoveFailure): MoveResult => ({ moved: false, reason });

/** What one plain ETH send costs the wallet at `maxFeePerGas`, L1 data fee included. */
async function topUpCost(
  client: PublicClient,
  chainId: number,
  to: Address,
  value: bigint,
  maxFeePerGas: bigint,
): Promise<bigint> {
  const gas = 21_000n;
  const l1 = await l1DataFee(client, {
    type: "eip1559",
    chainId,
    to,
    value,
    gas,
    maxFeePerGas,
    maxPriorityFeePerGas: maxFeePerGas,
    nonce: 0,
  });
  return gas * maxFeePerGas + l1;
}

async function topUp(
  deps: MoveDeps,
  to: Address,
  value: bigint,
  chainId: number,
  maxFeePerGas: bigint,
): Promise<true | MoveFailure> {
  const { client, wallet } = deps;
  const [balance, cost] = await Promise.all([
    client.getBalance({ address: wallet }),
    topUpCost(client, chainId, to, value, maxFeePerGas),
  ]);
  if (balance < value + cost) return "no_gas";
  let hash: Hex;
  try {
    hash = await deps.sendGas(to, value);
  } catch (error) {
    return deps.isRejection(error) ? "declined" : "failed";
  }
  deps.inFlight.set(to.toLowerCase(), hash);
  return settleTopUp(deps, to);
}

/** Waits for this tab's top-up to `to`, if any. Unseen stays recorded, so no second one. */
async function settleTopUp(deps: MoveDeps, to: Address): Promise<true | MoveFailure> {
  const key = to.toLowerCase();
  const hash = deps.inFlight.get(key);
  if (!hash) return true;
  let status: "success" | "reverted";
  try {
    ({ status } = await deps.client.waitForTransactionReceipt({ hash }));
  } catch {
    return "pending";
  }
  deps.inFlight.delete(key);
  return status === "success" ? true : "failed";
}

export async function moveHeld(
  row: HeldPayment,
  keys: StealthKeys | null,
  deps: MoveDeps,
): Promise<MoveResult> {
  if (!keys) return fail("locked");
  const { client, wallet } = deps;
  if (deps.walletChainId !== row.chainId) {
    try {
      await deps.switchChain(row.chainId);
    } catch (error) {
      return fail(deps.isRejection(error) ? "declined" : "switch");
    }
  }
  let key: Hex;
  try {
    key = heldPrivateKey(keys, row);
  } catch {
    return fail("failed");
  }
  try {
    const from = row.address as Address;
    const settled = await settleTopUp(deps, from);
    if (settled === "pending") return fail(settled);
    const plan = await planMove(client, row, wallet);
    if (typeof plan === "string") return fail(plan);
    if (plan.shortfallWei > 0n) {
      const funded = await topUp(deps, from, plan.shortfallWei, row.chainId, plan.tx.maxFeePerGas);
      if (funded !== true) return fail(funded);
      if ((await client.getBalance({ address: from })) < plan.costWei) return fail("failed");
    }
    const serializedTransaction = await privateKeyToAccount(key).signTransaction(plan.tx);
    const txHash = await client.sendRawTransaction({ serializedTransaction });
    try {
      const receipt = await client.waitForTransactionReceipt({ hash: txHash });
      return receipt.status === "success" ? { moved: true, txHash } : fail("failed");
    } catch {
      return fail("pending");
    }
  } catch {
    return fail("failed");
  }
}
