import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { classifyRecipientInput, type RecipientDeps } from "../../../lib/recipient/index.js";
import { hasStealthClaim } from "../../../lib/stealthClaimMarks.js";
import { ANNOUNCE_CHAINS } from "../../../lib/heldMove/wire.js";
import type { HeldMoveFlags } from "../../../lib/heldMove/capabilities.js";
import { parseStealthMetaAddress, type StealthRecipient } from "../stealthRecipient.js";
import { lookupSendRecipient } from "../useSendRecipient.js";
import type { SendableRow } from "./rows.js";

export interface PlainTarget {
  kind: "address";
  address: Address;
  own: boolean;
  paidBefore: boolean;
  label: string;
}

export interface StealthTarget {
  kind: "stealth";
  recipient: StealthRecipient;
  label: string;
}

export type Target =
  | PlainTarget
  | StealthTarget
  | { kind: "not_found" }
  | { kind: "cant_send" }
  | { kind: "unavailable" };

export type Route =
  | { kind: "plain"; target: PlainTarget }
  | { kind: "one_time"; target: StealthTarget }
  | { kind: "cant_pay" };

export function plainTarget(address: Address, wallet: Address, label: string): PlainTarget {
  const own = address.toLowerCase() === wallet.toLowerCase();
  return { kind: "address", address, own, paidBefore: !own && hasStealthClaim(address), label };
}

const short = (address: string) => `${address.slice(0, 10)}…${address.slice(-8)}`;

export async function resolveTarget(
  input: string,
  row: SendableRow,
  wallet: Address,
  deps: RecipientDeps,
  signal: AbortSignal,
): Promise<Target> {
  const value = input.trim();
  const kind = classifyRecipientInput(value);
  if (kind === "zkmoney") return { kind: "cant_send" };
  const lookup = await lookupSendRecipient(value, row.chainId, deps, signal);
  if (lookup.status === "unavailable") return { kind: "unavailable" };
  if (lookup.status !== "resolved") return { kind: "not_found" };
  const { recipient, networkMismatch } = lookup;
  // Stealth that can't be read is still Stealth: never their public address.
  if (recipient.stealthUnreadable) return { kind: "cant_send" };
  const label = recipient.name ?? short(recipient.address ?? value);
  const normal = !networkMismatch && recipient.address ? usable(recipient.address, row) : undefined;
  if (recipient.stealthMetaAddress) {
    const parsed = parseStealthMetaAddress(recipient.stealthMetaAddress);
    if (parsed.ok) return { kind: "stealth", recipient: parsed.recipient, label };
  }
  if (recipient.shieldedAlias || networkMismatch) return { kind: "cant_send" };
  return normal ? plainTarget(normal, wallet, label) : { kind: "not_found" };
}

function usable(address: string, row: SendableRow): Address | undefined {
  if (!isAddress(address, { strict: false }) || address === zeroAddress) return undefined;
  return address.toLowerCase() === row.token.toLowerCase() ? undefined : getAddress(address);
}

/**
 * A held move announces only where Riddler pins the announcer and says it can. A claimable
 * payout (P') announces through `/claim/prepare` once `claimAnnouncement` is on.
 */
const oneTimeAllowed = (row: SendableRow, flags: HeldMoveFlags) =>
  row.kind === "held"
    ? flags.heldMoveAnnouncement && ANNOUNCE_CHAINS.has(row.chainId)
    : flags.claimAnnouncement;

/**
 * A recipient with Stealth is paid only at a new one-time address. Where none can be used,
 * the payment is refused: never their normal, public address (owner's decision).
 */
export function routeFor(
  target: PlainTarget | StealthTarget,
  row: SendableRow,
  flags: HeldMoveFlags,
): Route {
  if (target.kind === "address") return { kind: "plain", target };
  return oneTimeAllowed(row, flags) ? { kind: "one_time", target } : { kind: "cant_pay" };
}
