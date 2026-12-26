/**
 * Peer's payee identity. A maker's payment account is recorded on-chain as
 * `keccak256` of its handle's UTF-8 (`hashedOnchainId`, the deposit's
 * `payeeDetailsHash`, the intent's `payeeId`): `keccak256("and7080")` is the
 * payee hash of the Revolut deposit that handle registered (Base, 2026-12-26).
 * Peer's attestation proves a Revolut payment by hashing its
 * `recipient.username` the same way (provider template `transfer_revolut`,
 * `"hash": true`), so a payment pays the order exactly when that hash is the
 * intent's.
 */
import { keccak256, toHex } from "viem";

export function peerPayeeHash(handle: string): string {
  return keccak256(toHex(handle));
}

/** Forms a handle may be written in: as given, trimmed, without a link or `@`, lowercased. */
function handleForms(handle: string): string[] {
  const trimmed = handle.trim();
  const bare = trimmed
    .replace(/^(?:https?:\/\/)?(?:www\.)?revolut\.me\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "");
  return [...new Set([handle, trimmed, bare, bare.toLowerCase(), trimmed.toLowerCase()])];
}

/**
 * `handle` in the form whose hash is `payeeHash` (what the buyer must pay), or
 * `undefined` when no form of it is that payee.
 */
export function handleForPayee(handle: string, payeeHash: string): string | undefined {
  const expected = payeeHash.toLowerCase();
  return handleForms(handle).find((form) => form && peerPayeeHash(form) === expected);
}

/**
 * Whether a payment-app recipient is the intent's payee: its hash as listed, or
 * without `@` and lowercased (how a handle is registered), is `payeeHash`.
 */
export function recipientIsPayee(recipient: unknown, payeeHash: string): boolean {
  if (typeof recipient !== "string" || !recipient.trim() || recipient.length > 256) return false;
  const expected = payeeHash.toLowerCase();
  const listed = recipient.trim();
  return [listed, listed.replace(/^@/, "").toLowerCase()].some(
    (form) => peerPayeeHash(form) === expected,
  );
}
