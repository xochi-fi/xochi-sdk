/**
 * Moving a held `P''` balance to the connected wallet: path 4a of
 * docs/guides/claim-without-xochi.md, in the widget. `P''` is an ordinary EOA of the
 * user's own keys, so it sends its own `transfer()` once it holds the gas; the wallet
 * sends it only the shortfall. Every number is read live, so a retry after the gas
 * landed sends no gas again.
 *
 * The gas comes from the connected wallet, a public edge that links `P''` to it: the
 * UI says so before the move.
 */

import {
  bytesToHex,
  encodeFunctionData,
  erc20Abi,
  parseAbi,
  serializeTransaction,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionSerializableEIP1559,
} from "viem";
import {
  deriveStealthOwner,
  ERC5564_NATIVE_TOKEN,
  restealthDestination,
  type StealthKeys,
} from "@xochi/signer";
import type { HeldPayment } from "./restealth.js";

/** OP Stack chains whose transactions also pay an L1 data fee. */
export const OP_STACK_CHAINS: ReadonlySet<number> = new Set([10, 8453, 84532]);

/** OP Stack `GasPriceOracle` predeploy. */
export const OP_GAS_PRICE_ORACLE: Address = "0x420000000000000000000000000000000000000F";

const ORACLE_ABI = parseAbi(["function getL1Fee(bytes) view returns (uint256)"]);

type MoveKeys = Pick<
  StealthKeys,
  "spendingKey" | "viewingKey" | "spendingPubKey" | "viewingPubKey"
>;

/**
 * The private key of a held row's address, from the keys that found it. Throws unless
 * it controls exactly `row.address`.
 */
export function heldPrivateKey(keys: MoveKeys, row: Pick<HeldPayment, "address" | "source">): Hex {
  const { stealthAddress, ephemeralPubKey } = restealthDestination(keys, row.source);
  if (stealthAddress.toLowerCase() !== row.address.toLowerCase())
    throw new Error("Held address is not a restealth destination of these keys");
  const owner = deriveStealthOwner({ ephemeralPubKey }, keys.spendingKey, keys.viewingKey);
  if (owner.stealthEOA.toLowerCase() !== row.address.toLowerCase())
    throw new Error("Derived key does not control the held address");
  const key = bytesToHex(owner.stealthPrivKey);
  owner.stealthPrivKey.fill(0);
  return key;
}

export interface MovePlan {
  /** The unsigned transfer `P''` signs. */
  tx: TransactionSerializableEIP1559 & {
    chainId: number;
    nonce: number;
    gas: bigint;
    maxFeePerGas: bigint;
  };
  /** What reaches the wallet. */
  amount: bigint;
  /** The most the transfer can cost `P''`: gas at the max fee plus the L1 data fee. */
  costWei: bigint;
  /** ETH the wallet must send `P''` first; 0 when it already holds the gas. */
  shortfallWei: bigint;
}

/** Why there is no plan: nothing there, a balance below its own gas, or an unmined send. */
export type NoPlan = "nothing" | "too_little" | "pending";

/** OP Stack L1 data fee for `tx`, doubled for headroom (the CLI's margin). Zero elsewhere. */
export async function l1DataFee(
  client: PublicClient,
  tx: TransactionSerializableEIP1559,
): Promise<bigint> {
  if (tx.chainId === undefined || !OP_STACK_CHAINS.has(tx.chainId)) return 0n;
  const fee = await client.readContract({
    address: OP_GAS_PRICE_ORACLE,
    abi: ORACLE_ABI,
    functionName: "getL1Fee",
    args: [serializeTransaction(tx)],
  });
  return fee * 2n;
}

const isNative = (token: string) => token.toLowerCase() === ERC5564_NATIVE_TOKEN;

/** The transfer from `row.address` of its whole live balance to `to`, and the gas it lacks. */
export async function planMove(
  client: PublicClient,
  row: Pick<HeldPayment, "chainId" | "address" | "token">,
  to: Address,
): Promise<MovePlan | NoPlan> {
  const from = row.address as Address;
  const [latest, pending] = await Promise.all([
    client.getTransactionCount({ address: from, blockTag: "latest" }),
    client.getTransactionCount({ address: from, blockTag: "pending" }),
  ]);
  if (pending > latest) return "pending";
  const ethBalance = await client.getBalance({ address: from });
  const native = isNative(row.token);
  const amount = native
    ? ethBalance
    : await client.readContract({
        address: row.token as Address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [from],
      });
  if (amount === 0n) return "nothing";

  const { maxFeePerGas, maxPriorityFeePerGas } = await client.estimateFeesPerGas();
  const call = native
    ? { to, value: amount, data: undefined }
    : {
        to: row.token as Address,
        value: 0n,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
      };
  // Estimated before the gas lands; 20% headroom, as the CLI.
  const estimated = await client.estimateGas({
    account: from,
    to: call.to,
    data: call.data,
    value: native ? 0n : undefined,
  });
  const tx = {
    type: "eip1559" as const,
    chainId: row.chainId,
    nonce: latest,
    to: call.to,
    data: call.data,
    value: call.value,
    gas: (estimated * 12n) / 10n,
    maxFeePerGas,
    maxPriorityFeePerGas,
  };
  const costWei = tx.gas * maxFeePerGas + (await l1DataFee(client, tx));
  if (native) {
    if (amount <= costWei) return "too_little";
    return {
      tx: { ...tx, value: amount - costWei },
      amount: amount - costWei,
      costWei,
      shortfallWei: 0n,
    };
  }
  return {
    tx,
    amount,
    costWei,
    shortfallWei: ethBalance >= costWei ? 0n : costWei - ethBalance,
  };
}
