import { announcedPayout } from "@xochi/signer";
import { listedTokenInfo } from "./tokenInfo.js";
import { tokenLabel } from "@xochi/client";
import { formatTokenAmount } from "../utils/format.js";
import type { ChainStealthPayment } from "../hooks/useStealthScanner.js";

/** The registry token a payment pays out in, or null when it cannot be shown honestly. */
function paymentToken(
  payment: ChainStealthPayment,
): { symbol: string; decimals: number; amount: bigint } | null {
  // Read with the layout the matched scheme implies: 109-byte Xochi or 57-byte ERC-5564.
  const announced = announcedPayout(payment);
  const token = announced?.token ?? payment.tokenAddress;
  const amount = announced ? announced.amount : payment.amount ? BigInt(payment.amount) : undefined;
  if (!token || amount === undefined) return null;
  const info = listedTokenInfo(token, payment.chainId);
  return info ? { ...info, amount } : null;
}

/**
 * Render the payout this announcement describes.
 *
 * Reads the ERC-5564 metadata rather than `payment.amount`/`payment.tokenAddress`,
 * which are optional on StealthPayment and which nothing populates: the scanner
 * sets neither. The announcement carries both on chain, which is also the figure
 * the claim's verification checks the operation against.
 */
export function formatPaymentAmount(payment: ChainStealthPayment): string | null {
  const token = paymentToken(payment);
  return token
    ? `${formatTokenAmount(token.amount, token.decimals, token.decimals)} ${tokenLabel(token.symbol)}`
    : null;
}

/** One order's stealth payout: its chain, registry token symbol and exact base-unit amount. */
export interface StealthPayout {
  chainId: number;
  symbol: string;
  amount: bigint;
}

/** Whether `payment` is exactly `payout`: same chain, token and amount to the base unit. */
export function paysOut(payment: ChainStealthPayment, payout: StealthPayout): boolean {
  const token = paymentToken(payment);
  return (
    payment.chainId === payout.chainId &&
    token?.symbol === payout.symbol &&
    token.amount === payout.amount
  );
}

/**
 * Whether the live balance is below what the announcement says was paid. The
 * sponsored claim moves exactly the announced amount, so such a row can only be
 * claimed with the standalone claim, which moves the live balance. Unknown
 * (no announced amount, or no balance read) is false: the sponsor decides.
 */
export function belowAnnouncedPayout(payment: ChainStealthPayment): boolean {
  const announced = announcedPayout(payment);
  if (!announced || payment.amount === undefined) return false;
  return BigInt(payment.amount) < announced.amount;
}
