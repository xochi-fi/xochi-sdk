/**
 * The oracle receipt's chain data: what the holder's 0x04 or 0x09 transaction
 * put on chain, read back from the transaction itself and held to the
 * Oracle's attestation.
 *
 * The attestation stores only `publicInputsHash`, so the provider, credential
 * type and root (0x04), or the signing providers and M (0x09, each active
 * `signer_pubkey_hash` named by the deployment's registered providers), come
 * from the `submitCompliance` calldata of the transaction that recorded it. The widget keeps that transaction's hash in this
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

import type { DeploymentProvider } from "@xochi/sdk/deployments";

import { COMPLIANCE_MULTI_PROOF_TYPE, CREDENTIAL_PROOF_TYPE, type PanelProofType } from "./flow.js";

/** The public inputs of a recorded 0x04, decoded from its transaction. */
export interface CredentialReceiptRecord {
  proofType: typeof CREDENTIAL_PROOF_TYPE;
  txHash: Hex;
  providerId: bigint;
  credentialType: number;
  credentialRoot: Hex;
}

/** The public inputs of a recorded 0x09, decoded from its transaction. */
export interface ComplianceReceiptRecord {
  proofType: typeof COMPLIANCE_MULTI_PROOF_TYPE;
  txHash: Hex;
  /** Providers whose keys signed (the active slots), in slot order. */
  signers: bigint[];
  thresholdM: number;
}

export type ReceiptRecord = CredentialReceiptRecord | ComplianceReceiptRecord;

/**
 * Where one holder's last transaction hash is kept, per chain, Oracle,
 * jurisdiction and proof type (0x04 when absent).
 */
export interface ReceiptKey {
  chainId: number;
  oracle: Address;
  jurisdictionId: number;
  proofType?: PanelProofType;
  holder: Address;
}

/** The 0x04 layout: provider_id, credential_type, is_valid, credential_root, current_timestamp, submitter. */
const ATTESTATION_WORDS = 6;
/** The 0x09 layout: ..., threshold_m at 5, signer_pubkey_hash_0..4 at 6..10, ..., submitter at 13. */
const MULTI_WORDS = 14;
const MULTI_THRESHOLD_WORD = 5;
const MULTI_FIRST_SIGNER_WORD = 6;
const MULTI_SLOTS = 5;
const ZERO_WORD = `0x${"0".repeat(64)}`;

const STORAGE_PREFIX = "xochi:credential-receipt:";

/** 0x04 keys keep their original shape; other types add the type before the holder. */
export function receiptStorageKey(key: ReceiptKey): string {
  const proofType = key.proofType ?? CREDENTIAL_PROOF_TYPE;
  return [
    STORAGE_PREFIX.slice(0, -1),
    String(key.chainId),
    getAddress(key.oracle),
    String(key.jurisdictionId),
    ...(proofType === CREDENTIAL_PROOF_TYPE ? [] : [String(proofType)]),
    getAddress(key.holder),
  ].join(":");
}

/**
 * Keep the hash of the transaction that recorded the holder's proof, and drop
 * any kept for another wallet, so this browser never holds two wallets' proof
 * transactions side by side. `storage` defaults to `globalThis.localStorage`, read
 * inside the guard: a sandboxed frame throws on the property itself.
 */
export function saveReceiptTx(key: ReceiptKey, txHash: Hex, storage?: Storage): void {
  try {
    const store = storage ?? globalThis.localStorage;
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
    const value = (storage ?? globalThis.localStorage).getItem(receiptStorageKey(key));
    return value !== null && isHex(value) && value.length === 66 ? value : null;
  } catch (err) {
    console.error("[xochi-widget] could not read the credential receipt tx", err);
    return null;
  }
}

/**
 * The record a transaction carries, or null when it is not the holder's proof
 * of the key's type to this Oracle whose public inputs the live attestation
 * stores. A 0x09 signer the deployment does not register reads as no record.
 */
export function decodeReceiptTx(params: {
  key: ReceiptKey;
  publicInputsHash: Hex;
  tx: { hash: Hex; from: Address; to: Address | null; input: Hex };
  succeeded: boolean;
  /** The deployment's registered providers, to name 0x09 signers. */
  providers?: readonly DeploymentProvider[];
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
  const expectedType = key.proofType ?? CREDENTIAL_PROOF_TYPE;
  if (jurisdictionId !== key.jurisdictionId || proofType !== expectedType) return null;
  if (keccak256(publicInputs) !== params.publicInputsHash.toLowerCase()) return null;
  const words = (publicInputs.length - 2) / 64;
  const word = (index: number): Hex => sliceHex(publicInputs, index * 32, (index + 1) * 32);
  if (expectedType === COMPLIANCE_MULTI_PROOF_TYPE) {
    if (words !== MULTI_WORDS) return null;
    const signers: bigint[] = [];
    for (let slot = 0; slot < MULTI_SLOTS; slot += 1) {
      const hash = word(MULTI_FIRST_SIGNER_WORD + slot).toLowerCase();
      if (hash === ZERO_WORD) continue;
      const provider = params.providers?.find((entry) => entry.signerPubkeyHash === hash);
      if (provider === undefined) return null;
      signers.push(BigInt(provider.id));
    }
    return {
      proofType: COMPLIANCE_MULTI_PROOF_TYPE,
      txHash: tx.hash,
      signers,
      thresholdM: Number(BigInt(word(MULTI_THRESHOLD_WORD))),
    };
  }
  if (words !== ATTESTATION_WORDS) return null;
  return {
    proofType: CREDENTIAL_PROOF_TYPE,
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
  providers?: readonly DeploymentProvider[];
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
    ...(params.providers === undefined ? {} : { providers: params.providers }),
  });
}
