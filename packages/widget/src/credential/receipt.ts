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
 *
 * Without a kept hash (a new device, cleared site data, or a renewal sent
 * elsewhere), `findReceiptTx` finds the transaction on chain: the Oracle's
 * `ComplianceVerified` log indexes the holder, jurisdiction and the live
 * attestation's proof hash, read in one 50-block window around the block
 * whose timestamp is the attestation's (found back from the head, never from
 * genesis, which public nodes prune). The hash it finds is held to the same
 * checks.
 */

import {
  decodeFunctionData,
  encodeEventTopics,
  getAbiItem,
  getAddress,
  isHex,
  keccak256,
  numberToHex,
  parseAbiItem,
  sliceHex,
  toEventSelector,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { getBlock, getTransaction, getTransactionReceipt } from "viem/actions";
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

const COMPLIANCE_VERIFIED = getAbiItem({ abi: ORACLE_ABI, name: "ComplianceVerified" });
/**
 * The pre-ERC-8262#54 event (no `proofType`) the v2 Oracle emits. Holder,
 * jurisdiction and proof hash are indexed the same in both, and only the
 * log's transaction hash is read, so one query asks for either topic0.
 */
const LEGACY_COMPLIANCE_VERIFIED = parseAbiItem(
  "event ComplianceVerified(address indexed subject, uint8 indexed jurisdictionId, bool meetsThreshold, bytes32 indexed proofHash, uint256 expiresAt, uint256 previousExpiresAt)",
);

/**
 * Most blocks one `eth_getLogs` asks for: under every public RPC's range cap
 * (sepolia.base.org 200, drpc free 100, 1rpc 50).
 */
export const RECEIPT_LOG_SPAN = 50n;
/** Blocks back from the head used to measure the block time (recent, never pruned). */
const BLOCK_TIME_SAMPLE = 1_000n;
/** Block reads spent finding the recording block. */
const MAX_PROBES = 48;

interface Probe {
  n: bigint;
  t: number;
}

/**
 * The block whose timestamp is `timestamp` (the attestation's, which is its
 * recording block's), searched back from the head: a first guess from the
 * head's block time, then interpolation and bisection inside the bracket.
 * Reads only blocks near the head and near the answer, never genesis, so a
 * node with pruned history still answers. Null when no block has that
 * timestamp.
 */
export async function findBlockAt(
  publicClient: PublicClient,
  timestamp: number,
): Promise<{ block: bigint; head: bigint } | null> {
  const latest = await getBlock(publicClient, { blockTag: "latest" });
  const head: Probe = { n: latest.number, t: Number(latest.timestamp) };
  if (head.t === timestamp) return { block: head.n, head: head.n };
  if (head.t < timestamp) return null;
  const back = head.n < BLOCK_TIME_SAMPLE ? head.n : BLOCK_TIME_SAMPLE;
  if (back === 0n) return null;
  const read = async (n: bigint): Promise<Probe> => ({
    n,
    t: Number((await getBlock(publicClient, { blockNumber: n })).timestamp),
  });
  const sample = await read(head.n - back);
  const blockTime = Math.max(1e-3, (head.t - sample.t) / Number(back));
  let hi = head;
  let lo: Probe | null = sample.t < timestamp ? sample : null;
  if (sample.t === timestamp) return { block: sample.n, head: head.n };
  if (lo === null) hi = sample;
  let step = 1;
  for (let probes = 0; probes < MAX_PROBES; probes += 1) {
    let n: bigint;
    if (lo === null) {
      // Walk back from the oldest block read so far, doubling the stride.
      const guess = BigInt(Math.max(1, Math.round((hi.t - timestamp) / blockTime))) * BigInt(step);
      n = hi.n > guess ? hi.n - guess : 0n;
      step *= 2;
    } else {
      if (hi.n - lo.n <= 1n) return null;
      const span = hi.n - lo.n;
      // Interpolate, but bisect every other probe so a drifting chain still converges.
      const share = (timestamp - lo.t) / Math.max(1, hi.t - lo.t);
      n = probes % 2 === 0 ? lo.n + BigInt(Math.round(share * Number(span))) : lo.n + span / 2n;
      if (n <= lo.n) n = lo.n + 1n;
      if (n >= hi.n) n = hi.n - 1n;
    }
    const probe = await read(n);
    if (probe.t === timestamp) return { block: probe.n, head: head.n };
    if (probe.t < timestamp) lo = probe;
    else {
      hi = probe;
      if (probe.n === 0n) return null;
    }
  }
  return null;
}

/**
 * The hash of the transaction that recorded the live attestation, from the
 * Oracle's `ComplianceVerified` log, current or pre-ERC-8262#54 (holder,
 * jurisdiction and proof hash are indexed the same in both), or null when
 * none matches. It finds the recording block by the
 * attestation's timestamp (`findBlockAt`) and asks for the log in one window
 * of `RECEIPT_LOG_SPAN` blocks around it (blocks can share a timestamp).
 * Throws on an RPC failure. The caller still holds the hash to the
 * attestation (`readReceiptRecord`), so a wrong hit reads as no record.
 */
export async function findReceiptTx(params: {
  publicClient: PublicClient;
  key: ReceiptKey;
  /** The live attestation's `proofHash`. */
  proofHash: Hex;
  /** The attestation's `timestamp`: the recording block's (chain seconds). */
  recordedAt: number;
}): Promise<Hex | null> {
  const { publicClient, key } = params;
  const found = await findBlockAt(publicClient, params.recordedAt);
  if (found === null) return null;
  const half = RECEIPT_LOG_SPAN / 2n;
  const fromBlock = found.block > half ? found.block - half : 0n;
  const last = fromBlock + RECEIPT_LOG_SPAN - 1n;
  const toBlock = last > found.head ? found.head : last;
  const [, ...indexed] = encodeEventTopics({
    abi: [COMPLIANCE_VERIFIED],
    eventName: "ComplianceVerified",
    args: {
      subject: key.holder,
      jurisdictionId: key.jurisdictionId,
      proofHash: params.proofHash,
    },
  });
  const logs = await publicClient.request({
    method: "eth_getLogs",
    params: [
      {
        address: key.oracle,
        topics: [
          [toEventSelector(COMPLIANCE_VERIFIED), toEventSelector(LEGACY_COMPLIANCE_VERIFIED)],
          ...indexed,
        ],
        fromBlock: numberToHex(fromBlock),
        toBlock: numberToHex(toBlock),
      },
    ],
  });
  return logs.at(-1)?.transactionHash ?? null;
}
