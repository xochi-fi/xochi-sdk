/**
 * Provider side of the cross-package bundle vectors (`@xochi/spec`
 * erc8262/bundle-vectors.json, derived independently with bb.js and noble):
 * the local signer over each vector's test key must reproduce the signed
 * digest, the RFC 6979 low-S signature and the signer_pubkey_hash, for 0x07
 * and every 0x09 slot, on both testnet chains.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { Barretenberg } from "@aztec-foundation/bb.js";
import { mnemonicToAccount } from "viem/accounts";

import {
  RawPrivateKeyLoader,
  bytesToHex,
  loadLocalSigner,
  signSignals,
  signSlotPayload,
  type DestroyableDigestSigner,
} from "../src/index.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- vector JSON */
const VECTORS = JSON.parse(
  readFileSync(new URL("../../spec/erc8262/bundle-vectors.json", import.meta.url), "utf8"),
) as { vectors: any[] };

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

let api: Barretenberg;
const signers = new Map<number, DestroyableDigestSigner>();

async function signerFor(block: any): Promise<DestroyableDigestSigner> {
  expect(block.signer_is_test_key).toBe(true);
  const index = block.mnemonic_index as number;
  const cached = signers.get(index);
  if (cached) return cached;
  const account = mnemonicToAccount(TEST_MNEMONIC, { addressIndex: index });
  expect(account.address).toBe(block.address);
  const key = account.getHdKey().privateKey;
  if (!key) throw new Error("test mnemonic produced no private key");
  const signer = await loadLocalSigner(new RawPrivateKeyLoader(key, `vector-${String(index)}`));
  signers.set(index, signer);
  return signer;
}

beforeAll(async () => {
  api = await Barretenberg.new();
}, 30_000);

afterAll(async () => {
  for (const signer of signers.values()) signer.destroy();
  await api.destroy();
});

const words = (values: string[]): bigint[] => values.map(BigInt);

describe("bundle vectors: provider signatures", () => {
  it.each(VECTORS.vectors.filter((vector) => vector.proof_type === 7))("$name", async (vector) => {
    const { provider } = vector;
    const signed = await signSignals(api, await signerFor(provider.signer), {
      proofType: 0x07,
      chainId: BigInt(vector.chain_id),
      oracleAddress: BigInt(vector.oracle_address),
      providerSetHash: BigInt(provider.request.provider_set_hash),
      signals: words(provider.request.signals),
      weights: words(provider.request.weights),
      timestamp: BigInt(provider.request.timestamp),
      submitter: BigInt(provider.request.submitter),
    });
    expect(bytesToHex(signed.payloadHash)).toBe(provider.payload_hash);
    expect(bytesToHex(signed.signature)).toBe(provider.signature);
    expect(bytesToHex(signed.signerPubkeyHash)).toBe(provider.signer.signer_pubkey_hash);
    expect(bytesToHex(signed.pubkeyX)).toBe(provider.signer.pubkey_x);
    expect(bytesToHex(signed.pubkeyY)).toBe(provider.signer.pubkey_y);
  });

  it.each(VECTORS.vectors.filter((vector) => vector.proof_type === 9))("$name", async (vector) => {
    const { provider } = vector;
    for (const slot of provider.slots) {
      const signed = await signSlotPayload(api, await signerFor(slot.signer), {
        slotIndex: slot.slot_index,
        chainId: BigInt(vector.chain_id),
        oracleAddress: BigInt(vector.oracle_address),
        jurisdictionId: provider.request.jurisdiction_id,
        providerSetHash: BigInt(provider.request.provider_set_hash),
        configHash: BigInt(provider.request.config_hash),
        signals: words(provider.request.signals),
        weights: words(provider.request.weights),
        timestamp: BigInt(provider.request.timestamp),
        submitter: BigInt(provider.request.submitter),
      });
      expect(bytesToHex(signed.payloadHash)).toBe(slot.payload_hash);
      expect(bytesToHex(signed.signature)).toBe(slot.signature);
      expect(bytesToHex(signed.signerPubkeyHash)).toBe(slot.signer.signer_pubkey_hash);
    }
  });
});
