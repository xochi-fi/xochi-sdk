import { tokenLabel } from "@xochi/client";
import { formatUnits } from "viem";
import type { ArrivingPayment, ChainStealthPayment } from "../../../hooks/useStealthScanner.js";
import type { HeldPayment } from "../../../lib/restealth.js";

export interface TokenInfo {
  symbol: string;
  decimals: number;
}

interface RowBase {
  id: string;
  chainId: number;
  token: string;
  amount: bigint;
  info: TokenInfo;
}

export type SendableRow =
  | (RowBase & { kind: "held"; held: HeldPayment })
  | (RowBase & { kind: "payout"; payment: ChainStealthPayment });

export type StealthRow =
  | SendableRow
  | { id: string; kind: "arriving"; arrival: ArrivingPayment; info?: TokenInfo };

export interface RowSources {
  held: readonly HeldPayment[];
  /** Read since the scan; they replace its amounts. */
  balances?: ReadonlyMap<HeldPayment, bigint>;
  payments: readonly ChainStealthPayment[];
  settled: ReadonlySet<ChainStealthPayment>;
  arriving: readonly ArrivingPayment[];
  tokenInfo: (token: string, chainId: number) => TokenInfo | undefined;
}

export const payoutId = ({ chainId, announcement }: ChainStealthPayment) =>
  `${chainId}:${announcement.txHash}:${String(announcement.logIndex)}`;

export const heldId = ({ chainId, address, token }: HeldPayment) =>
  `held:${chainId}:${address.toLowerCase()}:${token.toLowerCase()}`;

/** The whole amount, every digit. */
export const formatFull = (amount: bigint, info: TokenInfo) =>
  `${formatUnits(amount, info.decimals)} ${tokenLabel(info.symbol)}`;

const SIGNIFICANT = 6;

/** At most 6 significant digits, rounded down; the whole integer part always shows. */
export function shortUnits(amount: bigint, decimals: number): string {
  const full = formatUnits(amount, decimals);
  const [whole = "0", fraction = ""] = full.split(".");
  if (!fraction) return whole;
  const lead = whole === "0" ? (/^0*/u.exec(fraction)?.[0].length ?? 0) : 0;
  const keep = whole === "0" ? lead + SIGNIFICANT : Math.max(0, SIGNIFICANT - whole.length);
  const kept = fraction.slice(0, keep).replace(/0+$/u, "");
  return kept ? `${whole}.${kept}` : whole;
}

/** The amount as shown: shortened to 6 significant digits (see {@link formatFull}). */
export const formatAmount = (amount: bigint, info: TokenInfo) =>
  `${shortUnits(amount, info.decimals)} ${tokenLabel(info.symbol)}`;

export function stealthRows(sources: RowSources): StealthRow[] {
  const known = (token: string | undefined, chainId: number, amount: bigint) => {
    const info = token ? sources.tokenInfo(token, chainId) : undefined;
    return info && token && amount > 0n ? { token, info, amount, chainId } : null;
  };
  const held = sources.held.flatMap((row) => {
    const base = known(row.token, row.chainId, sources.balances?.get(row) ?? row.amount);
    return base ? [{ ...base, kind: "held" as const, id: heldId(row), held: row }] : [];
  });
  const payouts = sources.payments.flatMap((payment) => {
    if (sources.settled.has(payment) || !payment.amount) return [];
    const base = known(payment.tokenAddress, payment.chainId, BigInt(payment.amount));
    return base ? [{ ...base, kind: "payout" as const, id: payoutId(payment), payment }] : [];
  });
  const arriving = sources.arriving.map((arrival) => ({
    kind: "arriving" as const,
    id: arrival.id,
    arrival,
    info: arrival.token ? sources.tokenInfo(arrival.token, arrival.chainId) : undefined,
  }));
  return [...held, ...payouts, ...arriving];
}
