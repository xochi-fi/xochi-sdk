import { ed25519 } from "@noble/curves/ed25519";
import { base58, bech32, bech32m } from "@scure/base";
import { UINT256_MAX, uintSpelling } from "./uint";

export const BITCOIN_MAINNET_CHAIN_ID = 8253038;
export const SOLANA_MAINNET_CHAIN_ID = 792703809;
export const NATIVE_ETH_ASSET_ID = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

export function isBitcoinRecipient(address: string): boolean {
  const segwit = bech32.decodeUnsafe(address);
  if (segwit?.prefix === "bc" && segwit.words[0] === 0) {
    const program = bech32.fromWordsUnsafe(segwit.words.slice(1));
    return program?.length === 20 || program?.length === 32;
  }
  const taproot = bech32m.decodeUnsafe(address);
  return (
    taproot?.prefix === "bc" &&
    taproot.words[0] === 1 &&
    bech32m.fromWordsUnsafe(taproot.words.slice(1))?.length === 32
  );
}

export function sameBitcoinRecipient(left: string, right: string): boolean {
  return (
    isBitcoinRecipient(left) &&
    isBitcoinRecipient(right) &&
    left.toLowerCase() === right.toLowerCase()
  );
}

export function isSolanaPublicKey(address: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) && base58.decode(address).length === 32;
}

export function isSolanaRecipient(address: string): boolean {
  if (!isSolanaPublicKey(address)) return false;
  try {
    const point = ed25519.ExtendedPoint.fromHex(base58.decode(address));
    return !point.isSmallOrder();
  } catch {
    return false;
  }
}

export function assertFirmPayoutFloor(quote: {
  guaranteedToAmount?: unknown;
  delivery?: unknown;
  expectedToAmount?: unknown;
  expiresAt?: unknown;
  signedDeadline?: unknown;
  toAmount?: unknown;
  signedToAmount?: unknown;
}): string {
  const amount = quote.guaranteedToAmount;
  const expected = quote.expectedToAmount;
  if (
    typeof expected !== "string" ||
    !/^[1-9][0-9]{0,77}$/.test(expected) ||
    typeof quote.expiresAt !== "number" ||
    !Number.isSafeInteger(quote.expiresAt) ||
    quote.expiresAt <= 0 ||
    String(quote.expiresAt) !== String(quote.signedDeadline) ||
    (quote.delivery !== "exact" && quote.delivery !== "at_least") ||
    typeof amount !== "string" ||
    !/^[1-9][0-9]{0,77}$/.test(amount) ||
    BigInt(expected) > UINT256_MAX ||
    BigInt(expected) < BigInt(amount) ||
    (quote.delivery === "exact" && expected !== amount) ||
    amount !== quote.toAmount ||
    BigInt(amount) !== uintSpelling(quote.signedToAmount)
  ) {
    throw new Error("Firm quote does not bind an enforced payout minimum");
  }
  return amount;
}
