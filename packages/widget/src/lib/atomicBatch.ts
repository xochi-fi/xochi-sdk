/**
 * EIP-5792: whether the connected wallet sends a batch of calls atomically on
 * `chainId` as it is (`wallet_getCapabilities` `atomic.status` of `supported`).
 * `ready` is not enough: it means the wallet would first upgrade the account
 * (an EIP-7702 delegation) in the batch prompt, a lasting account change that
 * saving one prompt does not justify. Anything else, a refusal included (a
 * host bridge before widget-lib's batch methods, a wallet without EIP-5792),
 * means separate prompts.
 */

import type { Config } from "wagmi";
import { getCapabilities } from "wagmi/actions";
import type { Address } from "viem";

export async function walletBatchesAtomically(
  config: Config,
  chainId: number,
  account: Address,
): Promise<boolean> {
  try {
    const capabilities = await getCapabilities(config, { account, chainId });
    const status = (capabilities as { atomic?: { status?: unknown } } | undefined)?.atomic?.status;
    return status === "supported";
  } catch (err) {
    console.info("[atomicBatch] no EIP-5792 batches on this wallet; sending separately:", err);
    return false;
  }
}
