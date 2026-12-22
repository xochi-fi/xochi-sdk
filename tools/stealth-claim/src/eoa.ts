// Path (a) for an `eip7702` payout: `P'` is an ordinary EOA, so it can send `transfer()`
// itself once it holds a little ETH for gas. No bundler, paymaster or delegation.
//
// The gas money must come from a source unlinked to the recipient (a privacy-pool withdrawal,
// a fresh exchange withdrawal), never the recipient's main wallet: the funding transfer is a
// public edge into `P'`.

import { ethers } from "ethers";
import { OP_GAS_PRICE_ORACLE, OP_STACK_CHAINS } from "./constants.js";
import { encodeTransfer, type StealthKey } from "./common.js";
import { tokenBalance } from "./scan.js";

const ORACLE = new ethers.Interface(["function getL1Fee(bytes) view returns (uint256)"]);

export interface EoaClaimParams {
  provider: ethers.JsonRpcProvider;
  chainId: number;
  key: StealthKey;
  token: string;
  to: string;
  /** Defaults to the full token balance of `P'`. */
  amount?: bigint;
}

export interface EoaClaim {
  path: "eoa-transfer";
  chainId: number;
  from: string;
  to: string;
  token: string;
  amount: bigint;
  /** The signed transfer from `P'`. Sending it is all `--broadcast` does. */
  signedTx: string;
  txHash: string;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  /** OP Stack L1 data fee, doubled for headroom. Zero elsewhere. */
  l1FeeWei: bigint;
  /** Native gas token (ETH; POL on 137) `P'` must hold before broadcasting. */
  requiredWei: bigint;
  balanceWei: bigint;
  /** What to send to `P'` from an unlinked source first (0 when already funded). */
  fundWei: bigint;
}

export async function buildEoaClaim(params: EoaClaimParams): Promise<EoaClaim> {
  const { provider, chainId, key, token, to } = params;
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(chainId)) {
    throw new Error(`RPC is on chain ${network.chainId}, not ${chainId}`);
  }
  const amount = params.amount ?? (await tokenBalance(provider, token, key.address));
  if (amount === 0n) throw new Error(`${key.address} holds no ${token}: nothing to claim`);

  const data = encodeTransfer(to, amount);
  const estimated = await provider.estimateGas({ from: key.address, to: token, data });
  // 20% headroom: the estimate runs before the funding lands, and token gas varies.
  const gasLimit = (estimated * 12n) / 10n;
  const fees = await provider.getFeeData();
  if (fees.maxFeePerGas === null || fees.maxPriorityFeePerGas === null) {
    throw new Error("RPC returned no EIP-1559 fee data");
  }
  const nonce = await provider.getTransactionCount(key.address, "pending");

  const tx = ethers.Transaction.from({
    type: 2,
    chainId,
    nonce,
    to: token,
    data,
    value: 0n,
    gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });

  let l1FeeWei = 0n;
  if (OP_STACK_CHAINS.has(chainId)) {
    const result = await provider.call({
      to: OP_GAS_PRICE_ORACLE,
      data: ORACLE.encodeFunctionData("getL1Fee", [tx.unsignedSerialized]),
    });
    l1FeeWei = BigInt(ORACLE.decodeFunctionResult("getL1Fee", result)[0]) * 2n;
  }

  const wallet = new ethers.Wallet(key.privateKey);
  const signedTx = await wallet.signTransaction(tx);
  const requiredWei = gasLimit * fees.maxFeePerGas + l1FeeWei;
  const balanceWei = await provider.getBalance(key.address);

  return {
    path: "eoa-transfer",
    chainId,
    from: key.address,
    to,
    token,
    amount,
    signedTx,
    txHash: ethers.keccak256(signedTx),
    gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    l1FeeWei,
    requiredWei,
    balanceWei,
    fundWei: balanceWei >= requiredWei ? 0n : requiredWei - balanceWei,
  };
}

/** Sends the signed transfer. Refuses while `P'` is short of gas money. */
export async function broadcastEoaClaim(
  provider: ethers.JsonRpcProvider,
  claim: EoaClaim,
): Promise<{ txHash: string; status: number | null; blockNumber: number | null }> {
  const balance = await provider.getBalance(claim.from);
  if (balance < claim.requiredWei) {
    throw new Error(
      `${claim.from} holds ${balance} wei, needs ${claim.requiredWei}: fund it from an unlinked source first`,
    );
  }
  const response = await provider.broadcastTransaction(claim.signedTx);
  const receipt = await response.wait();
  return {
    txHash: response.hash,
    status: receipt?.status ?? null,
    blockNumber: receipt?.blockNumber ?? null,
  };
}
