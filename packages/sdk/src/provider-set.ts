/**
 * `provider_set_hash`: ERC-8262 `circuits/shared/src/providers.nr`
 * `compute_provider_set_hash`, Noir `pedersen_hash` (generator 0) over 16
 * slots `[id_0, weight_0, id_1, weight_1, ..., 0, ...]` for up to 8
 * providers.
 *
 * A config's canonical provider set (`canonicalProviderSetHash`) pairs the
 * config's on-chain provider expansion (`getProviderConfigExpansion`, in
 * order, padded to 8) with the config's own 8 weights, the values whose
 * Pedersen hash is the `config_hash` (`computeConfigHash`). For the testnet
 * config `0x1857...8405` (weights `[100, 0, ...]`, expansion `[1, 2, 3]`)
 * that is `0x1e31e80def51dadadb4125509d0359354b07c3b09f6ff28f555e0db6ff236f5b`;
 * a 0x09 proof carries that config hash with that set hash.
 *
 * The Oracle cannot recompute it (trust-on-publish): an Oracle with the
 * provider-set registry accepts a proof only if the registrar bound its
 * `provider_set_hash` to the proof's config hash, and a schema-2 deployment
 * file lists the bound values (`providerConfig.providerSetHashes`). The
 * single-provider witness (provider 1, weight 100) is
 * `0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2`,
 * the value ERC-8262's deployment config registers by default.
 * `computeProviderSetHash` takes an explicit set (ids with their weights);
 * `canonicalProviderSetHash` derives a config's set.
 */

import type { Barretenberg } from "@aztec-foundation/bb.js";
import type { Hex } from "viem";

import { bytesToHex, fieldToBytes } from "./inputs/field-bytes.js";

/** Providers one provider-set hash commits to (16 slots, two per provider). */
export const MAX_PROVIDER_SET_SIZE = 8;

/** noir `std::hash::pedersen_hash` generator index. */
const NOIR_PEDERSEN_HASH_INDEX = 0;

/** `compute_provider_set_hash(provider_ids, weights)`, as lowercase bytes32. */
export async function computeProviderSetHash(
  api: Barretenberg,
  providerIds: readonly (bigint | number)[],
  weights: readonly (bigint | number)[],
): Promise<Hex> {
  if (providerIds.length !== weights.length) {
    throw new Error("providerIds and weights must have the same length");
  }
  if (providerIds.length === 0 || providerIds.length > MAX_PROVIDER_SET_SIZE) {
    throw new Error(`a provider set has 1 to ${String(MAX_PROVIDER_SET_SIZE)} providers`);
  }
  if (providerIds.some((id) => BigInt(id) <= 0n)) throw new Error("provider ids must be positive");
  return slotsHash(api, providerIds, weights);
}

/** Pedersen over `[id_0, w_0, ..., id_7, w_7]`, missing entries 0. */
async function slotsHash(
  api: Barretenberg,
  providerIds: readonly (bigint | number)[],
  weights: readonly (bigint | number)[],
): Promise<Hex> {
  const slots = Array<bigint>(2 * MAX_PROVIDER_SET_SIZE).fill(0n);
  for (let index = 0; index < MAX_PROVIDER_SET_SIZE; index += 1) {
    const weight = BigInt(weights[index] ?? 0);
    if (weight < 0n || weight >= 1n << 32n) throw new Error("weights must fit u32");
    slots[2 * index] = BigInt(providerIds[index] ?? 0);
    slots[2 * index + 1] = weight;
  }
  const result = await api.pedersenHash({
    inputs: slots.map(fieldToBytes),
    hashIndex: NOIR_PEDERSEN_HASH_INDEX,
  });
  return bytesToHex(result.hash).toLowerCase() as Hex;
}

/** Weights per config (`config_hash` = Pedersen over exactly 8). */
export const CONFIG_WEIGHT_COUNT = 8;

/** The weights of `DEFAULT_CONFIG_HASH`: provider slot 0 at 100. */
export const DEFAULT_CONFIG_WEIGHTS: readonly number[] = [100, 0, 0, 0, 0, 0, 0, 0];

/** `config_hash` of 8 weights: Noir `pedersen_hash` (generator 0), lowercase bytes32. */
export async function computeConfigHash(
  api: Barretenberg,
  weights: readonly (bigint | number)[],
): Promise<Hex> {
  if (weights.length !== CONFIG_WEIGHT_COUNT) {
    throw new Error(`a config has exactly ${String(CONFIG_WEIGHT_COUNT)} weights`);
  }
  const result = await api.pedersenHash({
    inputs: weights.map((weight) => fieldToBytes(BigInt(weight))),
    hashIndex: NOIR_PEDERSEN_HASH_INDEX,
  });
  return bytesToHex(result.hash).toLowerCase() as Hex;
}

/**
 * The canonical provider-set hash of a config: its provider expansion (in
 * on-chain order) slotted with its own weights. Refuses weights that do not
 * hash to `configHash`, and an expansion longer than the weights.
 */
export async function canonicalProviderSetHash(
  api: Barretenberg,
  config: {
    configHash: Hex;
    providerIds: readonly (bigint | number)[];
    weights: readonly (bigint | number)[];
  },
): Promise<Hex> {
  const computed = await computeConfigHash(api, config.weights);
  if (computed !== config.configHash.toLowerCase()) {
    throw new Error(`weights hash to config ${computed}, not ${config.configHash}`);
  }
  if (config.providerIds.length > CONFIG_WEIGHT_COUNT) {
    throw new Error(`a config expands to at most ${String(CONFIG_WEIGHT_COUNT)} providers`);
  }
  if (config.providerIds.some((id) => BigInt(id) <= 0n)) {
    throw new Error("provider ids must be positive");
  }
  // The expansion padded to 8 with zero ids, against all 8 config weights.
  return slotsHash(api, config.providerIds, config.weights);
}
