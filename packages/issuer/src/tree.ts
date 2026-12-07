/**
 * Per-epoch credential tree, built exactly as ERC-8262 `scripts/credential-tree.ts`
 * builds it (the refresh timer's builder), so a root this service publishes and a
 * root the timer publishes for the same issuance and epoch are the same root.
 * `test/credential-tree-vector.test.ts` holds this to ERC-8262's script.
 *
 * - leaf `i` (issuance order): `pedersen([MKL_VAL, credential_hash])`, with
 *   `credential_hash` from `@xochi/sdk` `computeCredentialHash` (the circuit's);
 * - the epoch leaf at index `2^20 - 1`:
 *   `pedersen([MKL_VAL, pedersen([TREE_EPOCH, provider_id, epoch])])`, so every
 *   epoch has a new root (the Oracle refuses a repeated root);
 * - internal nodes `pedersen([MKL_INT, left, right])`; an absent subtree is `0`.
 */

import type { Barretenberg } from "@aztec-foundation/bb.js";
import { pedersenHash } from "@xochi/provider";
import {
  DOMAIN_INTERNAL,
  DOMAIN_LEAF_VALUE,
  MERKLE_DEPTH,
  computeCredentialHash,
} from "@xochi/sdk";
import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";

/** ASCII "TREE_EPOCH" (ERC-8262 `credential-tree.ts`); off-circuit, tags the epoch leaf. */
export const DOMAIN_TREE_EPOCH = 0x545245455f45504f4348n;
export const EPOCH_LEAF_INDEX = (1n << BigInt(MERKLE_DEPTH)) - 1n;
const BN254_R = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/, "expected a decimal string");

/** One entry of an ERC-8262 issuance file. */
export const IssuanceEntrySchema = z
  .object({
    submitter: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/, "expected an address")
      .transform((value) => getAddress(value)),
    credentialType: z.number().int().min(1).max(4),
    credentialAttribute: decimal,
    expiryTimestamp: z.number().int().positive(),
  })
  .strict();

/** ERC-8262 `credential-tree.ts` input: `{ providerId, credentials: [...] }`. */
export const IssuanceSchema = z
  .object({
    providerId: z.number().int().positive(),
    credentials: z.array(IssuanceEntrySchema),
  })
  .strict();

export type IssuanceEntry = z.output<typeof IssuanceEntrySchema>;
export type Issuance = z.output<typeof IssuanceSchema>;

export interface CredentialWitness extends IssuanceEntry {
  index: string;
  credentialHash: Hex;
  merklePath: Hex[];
}

export interface EpochCredentialTree {
  providerId: number;
  epoch: string;
  root: Hex;
  cid: string;
  credentials: CredentialWitness[];
}

/** CID convention for test-issuer roots (ERC-8262 `testIssuerCid`). */
export function testIssuerCid(providerId: number, epoch: bigint): string {
  return `erc8262-test-issuer:v1:provider-${String(providerId)}:epoch-${epoch.toString()}`;
}

function toHex(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function field(value: bigint, what: string): bigint {
  if (value < 0n || value >= BN254_R) throw new Error(`${what} must be a BN254 field element`);
  return value;
}

async function pedersen(api: Barretenberg, inputs: bigint[]): Promise<bigint> {
  const hash = await pedersenHash(api, inputs);
  return hash.reduce((acc, byte) => (acc << 8n) | BigInt(byte), 0n);
}

/** Build the tree for `issuance` at `epoch`. */
export async function buildEpochTree(
  api: Barretenberg,
  issuance: Issuance,
  epoch: bigint,
): Promise<EpochCredentialTree> {
  const providerId = BigInt(issuance.providerId);
  field(epoch, "epoch");
  if (issuance.credentials.length === 0) throw new Error("issuance has no credentials");
  if (BigInt(issuance.credentials.length) >= EPOCH_LEAF_INDEX) {
    throw new Error("too many credentials");
  }

  const hashes: bigint[] = [];
  for (const entry of issuance.credentials) {
    hashes.push(
      await computeCredentialHash(api, {
        providerId,
        submitter: entry.submitter as Address,
        credentialType: entry.credentialType,
        credentialAttribute: field(BigInt(entry.credentialAttribute), "credentialAttribute"),
        expiryTimestamp: BigInt(entry.expiryTimestamp),
      }),
    );
  }
  const leaves = new Map<bigint, bigint>();
  for (const [index, hash] of hashes.entries()) {
    leaves.set(BigInt(index), await pedersen(api, [DOMAIN_LEAF_VALUE, hash]));
  }
  const epochHash = await pedersen(api, [DOMAIN_TREE_EPOCH, providerId, epoch]);
  leaves.set(EPOCH_LEAF_INDEX, await pedersen(api, [DOMAIN_LEAF_VALUE, epochHash]));

  const levels: Map<bigint, bigint>[] = [leaves];
  for (let depth = 0; depth < MERKLE_DEPTH; depth += 1) {
    const below = levels[depth] ?? new Map<bigint, bigint>();
    const parents = new Map<bigint, bigint>();
    const parentIndices = [...new Set([...below.keys()].map((index) => index >> 1n))].sort(
      (a, b) => (a < b ? -1 : a > b ? 1 : 0),
    );
    for (const parent of parentIndices) {
      const left = below.get(parent << 1n) ?? 0n;
      const right = below.get((parent << 1n) | 1n) ?? 0n;
      parents.set(parent, await pedersen(api, [DOMAIN_INTERNAL, left, right]));
    }
    levels.push(parents);
  }
  const root = levels[MERKLE_DEPTH]?.get(0n);
  if (root === undefined) throw new Error("empty tree");

  const pathFor = (index: bigint): Hex[] =>
    levels
      .slice(0, MERKLE_DEPTH)
      .map((level, depth) => toHex(level.get((index >> BigInt(depth)) ^ 1n) ?? 0n));

  return {
    providerId: issuance.providerId,
    epoch: epoch.toString(),
    root: toHex(root),
    cid: testIssuerCid(issuance.providerId, epoch),
    credentials: issuance.credentials.map((entry, index) => ({
      ...entry,
      index: String(index),
      credentialHash: toHex(hashes[index] ?? 0n),
      merklePath: pathFor(BigInt(index)),
    })),
  };
}
