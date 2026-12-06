/**
 * The oracle receipt's chain data: what the holder's 0x04 transaction put on
 * chain, read back from the transaction itself and held to the Oracle's
 * attestation.
 *
 * The attestation stores only `publicInputsHash`, so the provider, credential
 * type and root come from the `submitCompliance` calldata of the transaction
 * that recorded it. The widget keeps that transaction's hash in this
 * browser's `localStorage` (nothing else, nowhere else); a hash is used only
 * when its transaction succeeded, was sent by the holder to this Oracle as a
 * 0x04 for this jurisdiction, and `keccak256(publicInputs)` equals the live
 * attestation's `publicInputsHash`. Anything else reads as no record, so a
 * renewal from another device never shows a stale provider or type.
 */

import {
  decodeFunctionData,
  getAddress,
  isHex,
  keccak256,
  sliceHex,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { getTransaction, getTransactionReceipt } from "viem/actions";
import { ORACLE_ABI } from "@xochi/sdk/abis";

import { CREDENTIAL_PROOF_TYPE } from "./flow.js";

/** The public inputs of a recorded 0x04, decoded from its transaction. */
export interface ReceiptRecord {
  txHash: Hex;
  providerId: bigint;
  credentialType: number;
  credentialRoot: Hex;
}

/** Where one holder's last 0x04 transaction hash is kept, per chain, Oracle and jurisdiction. */
export interface ReceiptKey {
  chainId: number;
  oracle: Address;
  jurisdictionId: number;
  holder: Address;
}

/** The 0x04 layout: provider_id, credential_type, is_valid, credential_root, current_timestamp, submitter. */
const ATTESTATION_WORDS = 6;

const STORAGE_PREFIX = "xochi:credential-receipt:";

export function receiptStorageKey(key: ReceiptKey): string {
  return [
    STORAGE_PREFIX.slice(0, -1),
    String(key.chainId),
    getAddress(key.oracle),
    String(key.jurisdictionId),
    getAddress(key.holder),
  ].join(":");
}

/**
 * Keep the hash of the transaction that recorded the holder's proof, and drop
 * any kept for another wallet, so this browser never holds two wallets' proof
 * transactions side by side. `storage` defaults to `window.localStorage`, read
 * inside the guard: a sandboxed frame throws on the property itself.
 */
export function saveReceiptTx(key: ReceiptKey, txHash: Hex, storage?: Storage): void {
  try {
    const store = storage ?? window.localStorage;
    const holder = `:${getAddress(key.holder)}`;
    const others = Array.from({ length: store.length }, (_, index) => store.key(index)).filter(
      (name): name is string =>
        name !== null && name.startsWith(STORAGE_PREFIX) && !name.endsWith(holder),
    );
    others.forEach((name) => store.removeItem(name));
    store.setItem(receiptStorageKey(key), txHash);
  } catch (err) {
    // Private windows and blocked site data throw; the receipt then shows no tx.
    console.error("[xochi-widget] could not keep the credential receipt tx", err);
  }
}

export function loadReceiptTx(key: ReceiptKey, storage?: Storage): Hex | null {
  try {
    const value = (storage ?? window.localStorage).getItem(receiptStorageKey(key));
    return value !== null && isHex(value) && value.length === 66 ? value : null;
  } catch (err) {
    console.error("[xochi-widget] could not read the credential receipt tx", err);
    return null;
  }
}

/**
 * The record a transaction carries, or null when it is not the holder's 0x04
 * to this Oracle whose public inputs the live attestation stores.
 */
export function decodeReceiptTx(params: {
  key: ReceiptKey;
  publicInputsHash: Hex;
  tx: { hash: Hex; from: Address; to: Address | null; input: Hex };
  succeeded: boolean;
}): ReceiptRecord | null {
  const { key, tx } = params;
  if (!params.succeeded || tx.to === null) return null;
  if (getAddress(tx.to) !== getAddress(key.oracle)) return null;
  if (getAddress(tx.from) !== getAddress(key.holder)) return null;
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: ORACLE_ABI, data: tx.input });
  } catch (err) {
    console.warn("[xochi-widget] the kept credential tx is not an Oracle call", err);
    return null;
  }
  if (decoded.functionName !== "submitCompliance") return null;
  const [jurisdictionId, proofType, , publicInputs] = decoded.args;
  if (jurisdictionId !== key.jurisdictionId || proofType !== CREDENTIAL_PROOF_TYPE) return null;
  if (keccak256(publicInputs) !== params.publicInputsHash.toLowerCase()) return null;
  if ((publicInputs.length - 2) / 64 !== ATTESTATION_WORDS) return null;
  const word = (index: number): Hex => sliceHex(publicInputs, index * 32, (index + 1) * 32);
  return {
    txHash: tx.hash,
    providerId: BigInt(word(0)),
    credentialType: Number(BigInt(word(1))),
    credentialRoot: word(3),
  };
}

/**
 * Read the kept transaction back from the chain and hold it to the live
 * attestation. Null when the chain does not know it; throws on an RPC failure.
 */
export async function readReceiptRecord(params: {
  publicClient: PublicClient;
  key: ReceiptKey;
  txHash: Hex;
  publicInputsHash: Hex;
}): Promise<ReceiptRecord | null> {
  const { publicClient, txHash } = params;
  let tx, receipt;
  try {
    [tx, receipt] = await Promise.all([
      getTransaction(publicClient, { hash: txHash }),
      getTransactionReceipt(publicClient, { hash: txHash }),
    ]);
  } catch (err) {
    // Not on chain (dropped, or still pending): no record. Any other failure is
    // a read error the caller shows with a retry.
    if (err instanceof TransactionNotFoundError || err instanceof TransactionReceiptNotFoundError) {
      return null;
    }
    throw err;
  }
  return decodeReceiptTx({
    key: params.key,
    publicInputsHash: params.publicInputsHash,
    tx,
    succeeded: receipt.status === "success",
  });
}
