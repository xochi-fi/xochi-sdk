// ERC-5564 stealth-address crypto for the Xochi gasless claim flow.
//
// Mirrors the recipient-side derivation in Riddler's
// `Riddler.Integrations.Xochi.StealthAccount.derive_stealth_private_key/3` and the
// raw UserOp signing in `Riddler.EVM.ERC4337.UserOperation.sign/3` (v0.8
// SimpleAccount -- ECDSA over the EIP-712 userOpHash with NO EIP-191 prefix).
//
// The client only needs to (1) reconstruct the stealth signing key and (2) sign
// the unsigned userOpHash the server returns from POST /xochi/claim/prepare. The
// server builds the UserOperation and computes the counterfactual address;
// ERC-4337 is not reimplemented here.

import { ethers } from "ethers";
import { assertValidPrivateKey } from "./private-key.js";
import { N, sharedSecretHash } from "./stealth-ecdh.js";

// Receiver-side stealth private key:
//   shared        = compress(ECDH(viewing_priv, ephemeral_pub))   (33-byte SEC1)
//   stealth_priv  = (spending_priv + keccak256(shared)) mod n
//
// `sharedSecretHash` hashes the compressed point ephemeral_pub * viewing_priv -- the same
// bytes Riddler hashes (ExSecp256k1.public_key_compress over the ECDH point). All inputs
// are 0x-prefixed hex; spending/viewing are 32-byte private keys, ephemeral_pub is a
// 33-byte compressed public key.
export function deriveStealthPrivateKey(
  spendingPrivHex: string,
  viewingPrivHex: string,
  ephemeralPubHex: string,
): string {
  const spendingPrivateKey = assertValidPrivateKey(spendingPrivHex, "spendingPrivHex");
  const viewingPrivateKey = assertValidPrivateKey(viewingPrivHex, "viewingPrivHex");

  const hashSs = BigInt(sharedSecretHash(ephemeralPubHex, ethers.getBytes(viewingPrivateKey)));
  const spendingInt = BigInt(spendingPrivateKey);
  const stealthInt = (spendingInt + hashSs) % N;
  return "0x" + stealthInt.toString(16).padStart(64, "0");
}

// Stealth EOA address from its private key (last 20 bytes of keccak256 of the
// uncompressed pubkey). Used to verify the derived key controls the intent's
// stealth address before signing anything.
export function stealthAddressFromPrivateKey(privHex: string): string {
  const privateKey = assertValidPrivateKey(privHex, "privHex");
  return new ethers.Wallet(privateKey).address;
}

// Sign the 32-byte userOpHash with the stealth key. Raw ECDSA over the digest --
// NO toEthSignedMessageHash / EIP-191 wrapper -- matching v0.8 SimpleAccount.
// Returns 0x + r(32) + s(32) + v(1), with v in {27,28}; ethers normalizes to
// low-s, which OpenZeppelin ECDSA.recover requires.
export function signUserOpHash(userOpHash: string, stealthPrivHex: string): string {
  const privateKey = assertValidPrivateKey(stealthPrivHex, "stealthPrivHex");
  return new ethers.SigningKey(privateKey).sign(userOpHash).serialized;
}

/**
 * What a prepared claim op does. Anything other than `transfer` binds the action (v2).
 * `sweep` (Riddler item 535) moves the account's whole balance of every token it holds,
 * plus optionally its native ETH, to the recipient, and always requires the proof.
 */
export type ClaimAction = "transfer" | "approve_permit2" | "sweep";

// The canonical claim-prepare challenge, byte-for-byte as Riddler builds it
// (`Xochi.Adapter.ClaimProof.challenge/5`).
//
// Two versions, and the choice is not stylistic: `transfer` keeps the v1 string
// so already-deployed clients and the published vectors stay valid, while any
// other action uses v2, which inserts the action between the counterfactual and
// the recipient. That is what stops a captured `transfer` proof from preparing
// an `approve_permit2` (Riddler#1103), or a `sweep` (item 535):
// `xochi-claim-prepare-v2:{chain_id}:{counterfactual}:sweep:{recipient}:{issued_at}`.
//
// Both addresses are lowercased: the server does the same before hashing, so a
// checksummed address here produces a digest it will not recover from.
// `chainId` is the DESTINATION chain (`intent.to_chain_id`).
//
// Conformance vectors: Riddler `priv/conformance/claim_prepare_proof.json`,
// vendored byte-for-byte at `packages/signer/test/vectors/` and pinned by
// `packages/signer/test/claim-proof.test.ts`. Riddler also routes it as
// `/xochi/vectors/claim-prepare-proof.json`.
export function claimPrepareChallenge(params: {
  chainId: number;
  counterfactualAddress: string;
  recipientAddress: string;
  issuedAt: number;
  action?: ClaimAction;
}): string {
  const action = params.action ?? "transfer";
  const parts =
    action === "transfer"
      ? [
          "xochi-claim-prepare-v1",
          String(params.chainId),
          params.counterfactualAddress.toLowerCase(),
          params.recipientAddress.toLowerCase(),
          String(params.issuedAt),
        ]
      : [
          "xochi-claim-prepare-v2",
          String(params.chainId),
          params.counterfactualAddress.toLowerCase(),
          action,
          params.recipientAddress.toLowerCase(),
          String(params.issuedAt),
        ];
  return parts.join(":");
}

// Sign a claim-prepare proof of control with the derived stealth key: 65-byte
// r||s||v over keccak256(challenge).
//
// RAW keccak of the string, with NO EIP-191 personal_sign wrapper -- the same
// choice as `signUserOpHash` above, and the server recovers with
// `ExSecp256k1.recover_compact` over exactly those 32 bytes.
//
// Single-use: the server keys its replay guard on the digest, so every prepare
// needs a fresh `issuedAt`. The freshness window is 300s back / 120s forward of
// SERVER time while `issuedAt` comes from the CLIENT's clock, so a device
// running fast is the documented failure mode -- prefer a server-anchored time
// over `Date.now()` where one is available.
export function signClaimPrepareProof(
  stealthPrivHex: string,
  params: {
    chainId: number;
    counterfactualAddress: string;
    recipientAddress: string;
    issuedAt: number;
    action?: ClaimAction;
  },
): string {
  const privateKey = assertValidPrivateKey(stealthPrivHex, "stealthPrivHex");
  const digest = ethers.keccak256(ethers.toUtf8Bytes(claimPrepareChallenge(params)));
  return new ethers.SigningKey(privateKey).sign(digest).serialized;
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * Sign the ownership proof for a full sweep (`action: "sweep"`, Riddler item 535): the v2
 * challenge `xochi-claim-prepare-v2:{chain_id}:{counterfactual}:sweep:{recipient}:{issued_at}`,
 * signed exactly as {@link signClaimPrepareProof} signs it. A sweep always requires the proof.
 *
 * The recipient is the one field the proof binds that decides where every balance goes, so it
 * is refused here, before anything is signed, when it is not an EVM address, is the zero
 * address (a burn) or is the account itself (a no-op the sponsor pays for). Pass the same
 * `recipientAddress` to `verifySweepUserOp` before signing the op.
 */
export function signClaimSweepProof(
  stealthPrivHex: string,
  params: {
    chainId: number;
    counterfactualAddress: string;
    recipientAddress: string;
    issuedAt: number;
  },
): string {
  const evm = /^0x[0-9a-fA-F]{40}$/;
  if (!evm.test(params.counterfactualAddress)) {
    throw new Error("counterfactualAddress is not an EVM address; refusing to sign a sweep proof");
  }
  if (!evm.test(params.recipientAddress)) {
    throw new Error("recipientAddress is not an EVM address; refusing to sign a sweep proof");
  }
  const recipient = params.recipientAddress.toLowerCase();
  if (recipient === ZERO_ADDRESS) {
    throw new Error("a sweep to the zero address burns the balance; refusing to sign");
  }
  if (recipient === params.counterfactualAddress.toLowerCase()) {
    throw new Error("a sweep to the swept account itself moves nothing; refusing to sign");
  }
  return signClaimPrepareProof(stealthPrivHex, { ...params, action: "sweep" });
}
