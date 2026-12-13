// Last resort: L1 forced inclusion, for a rollup sequencer that refuses `P'`'s transactions.
// Slow (Arbitrum: ~24 h before force-inclusion; OP Stack: up to the sequencing window, 12 h)
// and costs L1 gas. Both are sent FROM `P'` ON ETHEREUM MAINNET, so `P'` needs L1 ETH from
// an unlinked source; no new address is linked to the payment.
//
// - 42161: `Inbox.sendL2Message(0x04 || signedL2Tx)` carries the signed path-(a) transfer
//   (`claim eoa`'s `signedTx`). `P'` still pays its L2 gas from its L2 ETH balance. After the
//   delay anyone may call `SequencerInbox.forceInclusion` (the Arbitrum SDK's
//   `InboxTools.forceInclude` builds it).
// - 8453: `OptimismPortal.depositTransaction(token, 0, gasLimit, false, transfer(to, amount))`.
//   An EOA's deposit executes on L2 from the same address, so it is `P'` calling `transfer`.

import { ethers } from "ethers";
import { ARBITRUM_L2_MESSAGE_SIGNED_TX, FORCE_INCLUSION } from "./constants.js";
import { encodeTransfer, type StealthKey } from "./common.js";

const INBOX = new ethers.Interface(["function sendL2Message(bytes messageData) returns (uint256)"]);
const PORTAL = new ethers.Interface([
  "function depositTransaction(address _to, uint256 _value, uint64 _gasLimit, bool _isCreation, bytes _data) payable",
]);

export interface ForceInclusionParams {
  l1Provider: ethers.JsonRpcProvider;
  /** The L2 the payment is on (42161 or 8453). */
  chainId: number;
  key: StealthKey;
  /** 42161: the signed L2 transfer from `claim eoa`. */
  signedL2Tx?: string;
  /** 8453: what the deposit transfers. */
  token?: string;
  to?: string;
  amount?: bigint;
  /** 8453: L2 gas the deposit buys. */
  l2GasLimit?: bigint;
}

export interface ForceInclusion {
  path: "l1-forced-inclusion";
  chainId: number;
  l1ChainId: 1;
  from: string;
  l1To: string;
  data: string;
  signedL1Tx: string;
  requiredWei: bigint;
  balanceWei: bigint;
  fundWei: bigint;
}

/** The L1 calldata alone, network-free (tested against the bridge ABIs). */
export function forceInclusionCalldata(params: Omit<ForceInclusionParams, "l1Provider" | "key">): {
  l1To: string;
  data: string;
} {
  const target = FORCE_INCLUSION[params.chainId];
  if (!target) throw new Error(`no L1 forced-inclusion route for chain ${params.chainId}`);
  if (target.kind === "arbitrum-inbox") {
    if (!params.signedL2Tx) throw new Error("42161 needs --signed-tx (from claim eoa)");
    const tx = ethers.Transaction.from(params.signedL2Tx);
    if (tx.chainId !== BigInt(params.chainId)) {
      throw new Error(`signed tx is for chain ${tx.chainId}, not ${params.chainId}`);
    }
    return {
      l1To: target.address,
      data: INBOX.encodeFunctionData("sendL2Message", [
        ethers.concat([ARBITRUM_L2_MESSAGE_SIGNED_TX, params.signedL2Tx]),
      ]),
    };
  }
  if (!params.token || !params.to || params.amount === undefined) {
    throw new Error("8453 needs --token, --to and --amount");
  }
  return {
    l1To: target.address,
    data: PORTAL.encodeFunctionData("depositTransaction", [
      params.token,
      0n,
      params.l2GasLimit ?? 150_000n,
      false,
      encodeTransfer(params.to, params.amount),
    ]),
  };
}

export async function buildForceInclusion(params: ForceInclusionParams): Promise<ForceInclusion> {
  const { l1Provider, key } = params;
  const network = await l1Provider.getNetwork();
  if (network.chainId !== 1n) throw new Error(`L1 RPC is on chain ${network.chainId}, not 1`);
  const { l1To, data } = forceInclusionCalldata(params);
  if (params.signedL2Tx) {
    const from = ethers.Transaction.from(params.signedL2Tx).from;
    if (from?.toLowerCase() !== key.address.toLowerCase()) {
      throw new Error(`signed tx is from ${from}, not ${key.address}`);
    }
  }
  const gasLimit =
    ((await l1Provider.estimateGas({ from: key.address, to: l1To, data })) * 12n) / 10n;
  const fees = await l1Provider.getFeeData();
  if (fees.maxFeePerGas === null || fees.maxPriorityFeePerGas === null) {
    throw new Error("L1 RPC returned no EIP-1559 fee data");
  }
  const tx = ethers.Transaction.from({
    type: 2,
    chainId: 1,
    nonce: await l1Provider.getTransactionCount(key.address, "pending"),
    to: l1To,
    data,
    value: 0n,
    gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
  const signedL1Tx = await new ethers.Wallet(key.privateKey).signTransaction(tx);
  const requiredWei = gasLimit * fees.maxFeePerGas;
  const balanceWei = await l1Provider.getBalance(key.address);
  return {
    path: "l1-forced-inclusion",
    chainId: params.chainId,
    l1ChainId: 1,
    from: key.address,
    l1To,
    data,
    signedL1Tx,
    requiredWei,
    balanceWei,
    fundWei: balanceWei >= requiredWei ? 0n : requiredWei - balanceWei,
  };
}
