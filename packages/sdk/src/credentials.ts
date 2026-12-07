/**
 * ATTESTATION (0x04) credential trees: the issuer side of the credential proof.
 *
 * A provider issues a credential by adding `leaf_hash_value(credential_hash)`
 * to its depth-20 credentials tree and publishing the root through
 * `ERC8262Oracle.publishCredentialRoot` (signed by its credential signer, see
 * `@xochi/provider` `signCredentialRoot`). The holder proves inclusion with
 * `ERC8262Prover.proveAttestation`, using the index and path this module
 * returns.
 *
 * Mirrors ERC-8262 `circuits/attestation/src/main.nr` (`compute_credential_hash`)
 * and `circuits/shared/src/merkle.nr` (`leaf_hash_value`, `internal_hash`,
 * `compute_merkle_root`). Empty subtrees hash as the literal `0`, the
 * convention the circuit's singleton test tree uses (an all-zero path).
 */

import type { Barretenberg } from "@aztec-foundation/bb.js";
import type { Address, Hex } from "viem";

import { bytesToHex, fieldToBytes } from "./inputs/field-bytes.js";
import { validateCredentialType, validateSubmitter } from "./inputs/validate.js";

/** Domain tag for credential hashes, ASCII "CRED_H". */
export const DOMAIN_CREDENTIAL = 0x435245445f48n;
/** Domain tag for value-style Merkle leaves, ASCII "MKL_VAL". */
export const DOMAIN_LEAF_VALUE = 0x4d4b4c5f56414cn;
/** Domain tag for internal Merkle nodes, ASCII "MKL_INT". */
export const DOMAIN_INTERNAL = 0x4d4b4c5f494e54n;
/** Depth of every ERC-8262 Merkle tree. */
export const MERKLE_DEPTH = 20;

/** noir `std::hash::pedersen_hash` generator index. */
const NOIR_PEDERSEN_HASH_INDEX = 0;

/** What a provider attests about one holder. */
export interface Credential {
  /** Issuing provider; must own the published root on the Oracle. */
  providerId: bigint;
  /** The holder: only this address can prove the credential (the Oracle checks msg.sender). */
  submitter: Address;
  /** 1 = KYC basic, 4 = institutional (2/3 reserved). */
  credentialType: number;
  /** Opaque private attribute (e.g. KYC level). */
  credentialAttribute: bigint;
  /** Unix seconds; the proof's timestamp must be before it. */
  expiryTimestamp: bigint;
}

/** Everything the holder needs to prove a credential (`proveAttestation` inputs minus time). */
export interface IssuedCredential extends Credential {
  /** Root of the tree the credential sits in (what the provider publishes). */
  credentialRoot: Hex;
  merkleIndex: bigint;
  merklePath: Hex[];
}

async function pedersen(api: Barretenberg, inputs: bigint[]): Promise<bigint> {
  const result = await api.pedersenHash({
    inputs: inputs.map(fieldToBytes),
    hashIndex: NOIR_PEDERSEN_HASH_INDEX,
  });
  return BigInt(bytesToHex(result.hash));
}

/** `compute_credential_hash` from the attestation circuit. */
export async function computeCredentialHash(
  api: Barretenberg,
  credential: Credential,
): Promise<bigint> {
  validateCredentialType(credential.credentialType);
  validateSubmitter(credential.submitter);
  return pedersen(api, [
    DOMAIN_CREDENTIAL,
    credential.providerId,
    BigInt(credential.submitter),
    BigInt(credential.credentialType),
    credential.credentialAttribute,
    credential.expiryTimestamp,
  ]);
}

/** The tree leaf for a credential: `leaf_hash_value(credential_hash)`. */
export async function credentialLeaf(api: Barretenberg, credential: Credential): Promise<bigint> {
  return pedersen(api, [DOMAIN_LEAF_VALUE, await computeCredentialHash(api, credential)]);
}

/**
 * A provider's credentials tree: leaves in issuance order at indices
 * `0..n-1`, empty slots `0`. Recompute after adding a credential, then
 * publish the new root.
 */
export class CredentialTree {
  private constructor(
    private readonly levels: bigint[][],
    readonly credentials: readonly Credential[],
  ) {}

  /** Build the tree over `credentials` (at most 2^20, all from one provider). */
  static async build(
    api: Barretenberg,
    credentials: readonly Credential[],
  ): Promise<CredentialTree> {
    if (credentials.length === 0)
      throw new Error("a credential tree needs at least one credential");
    if (credentials.length > 2 ** MERKLE_DEPTH) {
      throw new Error(`a credential tree holds at most 2^${String(MERKLE_DEPTH)} credentials`);
    }
    const providerId = credentials[0]?.providerId;
    if (credentials.some((credential) => credential.providerId !== providerId)) {
      throw new Error("every credential in one tree must come from the same provider");
    }
    const leaves: bigint[] = [];
    for (const credential of credentials) leaves.push(await credentialLeaf(api, credential));
    const levels: bigint[][] = [leaves];
    for (let depth = 0; depth < MERKLE_DEPTH; depth += 1) {
      const below = levels[depth] ?? [];
      const above: bigint[] = [];
      for (let index = 0; index < below.length; index += 2) {
        above.push(
          await pedersen(api, [DOMAIN_INTERNAL, below[index] ?? 0n, below[index + 1] ?? 0n]),
        );
      }
      levels.push(above);
    }
    return new CredentialTree(levels, [...credentials]);
  }

  /** The root to publish with `publishCredentialRoot`. */
  get root(): Hex {
    return toField(this.levels[MERKLE_DEPTH]?.[0] ?? 0n);
  }

  /** The holder's proof material for the credential at `index`. */
  issued(index: number): IssuedCredential {
    const credential = this.credentials[index];
    if (credential === undefined) throw new Error(`no credential at index ${String(index)}`);
    const merklePath: Hex[] = [];
    let position = index;
    for (let depth = 0; depth < MERKLE_DEPTH; depth += 1) {
      merklePath.push(toField(this.levels[depth]?.[position ^ 1] ?? 0n));
      position >>= 1;
    }
    return { ...credential, credentialRoot: this.root, merkleIndex: BigInt(index), merklePath };
  }
}

function toField(value: bigint): Hex {
  return bytesToHex(fieldToBytes(value));
}
