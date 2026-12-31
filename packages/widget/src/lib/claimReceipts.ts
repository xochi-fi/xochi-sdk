import { ENTRYPOINT_V08_ADDRESS } from "@xochi/signer";
import { parseEventLogs, sha256, stringToBytes, type TransactionReceipt } from "viem";
import { entryPoint08Abi } from "viem/account-abstraction";
import type { SwapActivityItem } from "../types/activity.js";

/** Only held by the current scanner authority. No payment, keys, parties or explorer links. */
export interface ClaimReceipt {
  id: string;
  timestamp: number;
  chainId: number;
  amount: string;
  symbol: string | null;
  fill: string | null;
}

// A successful bundle can include a reverted operation. Check the locally verified
// operation hash, never a hash supplied by the submit response alone.
export function claimLanded(receipt: TransactionReceipt, txHash: string, opHash: string): boolean {
  if (
    receipt.status !== "success" ||
    !/^0x[0-9a-f]{64}$/i.test(txHash) ||
    !/^0x[0-9a-f]{64}$/i.test(opHash) ||
    !Array.isArray(receipt.logs) ||
    typeof receipt.transactionHash !== "string" ||
    receipt.transactionHash.toLowerCase() !== txHash.toLowerCase()
  )
    return false;
  return parseEventLogs({
    abi: entryPoint08Abi,
    eventName: "UserOperationEvent",
    // Reject removed, cross-transaction and noncanonical event encodings before decoding.
    logs: receipt.logs.filter(
      (log) =>
        typeof log?.address === "string" &&
        log.address.toLowerCase() === ENTRYPOINT_V08_ADDRESS &&
        !log.removed &&
        (log.transactionHash == null ||
          (typeof log.transactionHash === "string" &&
            log.transactionHash.toLowerCase() === txHash.toLowerCase())) &&
        Array.isArray(log.topics) &&
        log.topics.length === 4 &&
        log.topics.every((topic) => typeof topic === "string" && /^0x[0-9a-f]{64}$/i.test(topic)) &&
        typeof log.data === "string" &&
        /^0x[0-9a-f]{256}$/i.test(log.data),
    ),
  }).some(({ args }) => args.success && args.userOpHash.toLowerCase() === opHash.toLowerCase());
}

// Keep only a comparison key. An amount, symbol or chain alone cannot identify a fill.
export function fillKey(chain: number, tx: string, token: string, amount: string): string | null {
  if (!/^0x[\da-f]{64}$/i.test(tx) || !/^0x[\da-f]{40}$/i.test(token) || !/^[1-9]\d*$/.test(amount))
    return null;
  return sha256(stringToBytes([chain, tx, token, amount].join(":").toLowerCase()));
}

export function claimedSwaps(
  swaps: readonly SwapActivityItem[],
  receipts: readonly ClaimReceipt[],
  wallet: string | undefined,
): ReadonlySet<string> {
  const claimed = new Set<string>();
  if (!wallet || !receipts.length) return claimed;
  const matches = new Map<string, string | null>();
  for (const { id, ownerWallet, data, intentStatus } of swaps) {
    if (
      ownerWallet?.toLowerCase() !== wallet.toLowerCase() ||
      intentStatus !== "completed" ||
      data.settlementType !== "stealth" ||
      data.stealthPayee === "other" ||
      data.sendRecipientDisplay ||
      data.settlementChainId !== data.toChainId ||
      !data.settlementTxHash ||
      !data.toAmount
    )
      continue;
    const key = fillKey(data.toChainId, data.settlementTxHash, data.toToken, data.toAmount);
    if (key) matches.set(key, matches.has(key) ? null : id);
  }
  const seen = new Set<string>();
  for (const { fill } of receipts) {
    if (!fill) continue;
    const id = matches.get(fill);
    if (!id) continue;
    if (seen.has(fill)) claimed.delete(id);
    else claimed.add(id);
    seen.add(fill);
  }
  return claimed;
}
