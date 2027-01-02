/**
 * Stealth announcement scanning (ERC-5564), the on-chain half.
 *
 * The pure crypto (key derivation, view tags, the stealth owner derivation and
 * the metadata layouts) lives in `@xochi/signer`. What stays here reads the
 * chain: the factory's `getAddress` for the counterfactual match, behind the
 * factory trust check, and the balance that filters swept payments.
 *
 * Two payout shapes share scheme 1 and are both matched:
 *
 * - standard ERC-5564: funds and announcement at `address(P')`, 57-byte metadata.
 *   What every scheme-1 wallet sends, and what Riddler pays on a chain switched to
 *   EIP-7702 (`XOCHI_STEALTH_PAYOUT_CHAINS`). Matched FIRST, purely, with no RPC, on
 *   every chain that pins a Simple7702 delegate (`standardPayouts`).
 * - legacy Xochi: funds and announcement at the counterfactual SimpleAccount owned
 *   by `address(P')`, 109-byte metadata. Every payment announced before the flip,
 *   on-chain and immutable, so this fallback stays for good.
 *
 * Both matchers are permanent (`@xochi/spec` SPEC §2.4, item 416): a build without
 * either hides real payouts, and `stealth-matchers.test.ts` fails if one is removed.
 *
 * @see https://eips.ethereum.org/EIPS/eip-5564
 */

import { bytesToHex, parseAbi, type Hex, type PublicClient } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import {
  announcedPayout,
  checkViewTag,
  deriveStealthOwner,
  ERC5564_NATIVE_TOKEN,
  STEALTH_SCHEME_ID,
  type StealthAnnouncement,
  type StealthPayment,
} from "@xochi/signer";
import { SIMPLE_ACCOUNT_FACTORY, isTrustedStealthFactory } from "@xochi/client";
import {
  addressMarkId,
  announcementMarkId,
  checkedEmptyScheme,
  legacyBalanceMarks,
  markStealthSettled,
  settledScheme,
} from "./stealthSettled.js";

// getAddress(owner, salt) -> counterfactual SimpleAccount address.
// Riddler derives the same value via an on-chain eth_call to this method
// (simple_account.ex), NOT an offline CREATE2 formula, so we do the same to
// guarantee byte-exact parity and avoid replicating ERC1967 proxy bytecode.
const SIMPLE_ACCOUNT_FACTORY_ABI = [
  {
    type: "function",
    name: "getAddress",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "salt", type: "uint256" },
    ],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

export interface CounterfactualAddressParams {
  /**
   * Stealth EOA that owns the SimpleAccount. This is the ERC-5564 stealth
   * address derived client-side (address(P')), used as the SimpleAccount owner.
   */
  owner: Hex;
  /**
   * viem public client bound to the DESTINATION chain. The derivation is an
   * on-chain `eth_call`, so the client must target the chain where the
   * SimpleAccount will be deployed.
   */
  client: PublicClient;
  /**
   * SimpleAccountFactory address. Defaults to the pinned v0.8 factory; pass the
   * factory from `/xochi/capabilities` once Riddler exposes it.
   */
  factory?: Hex;
  /** CREATE2 salt. One account per stealth EOA -> 0. */
  salt?: bigint;
  /**
   * Destination chain id. LOAD-BEARING: the factory allowlist is per-chain, so
   * this is what the trust check is evaluated against. Omitting it fails closed
   * rather than skipping the check.
   */
  chainId: number;
}

/**
 * Compute the counterfactual SimpleAccount address for a stealth owner.
 *
 * Parity with Riddler is guaranteed by calling the factory's `getAddress`
 * on-chain (viem `readContract`) on the destination chain rather than
 * reimplementing the CREATE2 + ERC1967 proxy derivation. This is an RPC call,
 * so it is async and cannot be exercised offline.
 */
export async function computeCounterfactualAddress(
  params: CounterfactualAddressParams,
): Promise<Hex> {
  const { owner, client, factory = SIMPLE_ACCOUNT_FACTORY as Hex, salt = 0n, chainId } = params;

  // THE chokepoint. This is the single place a factory address becomes a payout
  // destination, so the trust check belongs here rather than at each caller.
  // Gating callers instead left `scanAnnouncements` and this function exported
  // with `factory` as a plain parameter: any future caller could pass an
  // unvetted factory and every call-site check would be irrelevant.
  //
  // Throws rather than returning a sentinel: there is no sensible address to
  // return, and a caller that ignores the result would derive against the
  // attacker's factory anyway. Callers already treat derivation as fallible.
  if (!isTrustedStealthFactory(factory, chainId)) {
    throw new Error(
      `Refusing to derive a stealth payout against an untrusted SimpleAccountFactory ` +
        `(${factory} on chain ${chainId}). See TRUSTED_STEALTH_FACTORIES.`,
    );
  }

  const address = await client.readContract({
    address: factory,
    abi: SIMPLE_ACCOUNT_FACTORY_ABI,
    functionName: "getAddress",
    args: [owner, salt],
  });

  return address;
}

/**
 * Check if we can spend from a stealth announcement.
 *
 * A standard payment announces `address(P')` itself, so it matches on the derived
 * EOA alone (pure). Otherwise the announcement may be a legacy counterfactual
 * SimpleAccount owned by that EOA: compute it via the factory (on-chain) and match
 * the announced address against it. The result's `accountScheme` records which.
 *
 * Async because the fallback is an `eth_call`; the pure match never reaches it.
 */
export async function canSpendFromAddress(
  announcement: StealthAnnouncement,
  spendingPrivKey: Uint8Array,
  viewingPrivKey: Uint8Array,
  client: PublicClient,
  factory: Hex | undefined,
  chainId: number,
  options: StealthScanOptions = {},
): Promise<StealthPayment | null> {
  return matchAnnouncement(
    announcement,
    spendingPrivKey,
    viewingPrivKey,
    client,
    [factory],
    chainId,
    options,
  );
}

/** What a scan matches beyond the legacy counterfactual. */
export interface StealthScanOptions {
  /**
   * Match standard ERC-5564 payments to `address(P')`, before the counterfactual. On
   * by default; the scanner turns it off only on a chain that pins no Simple7702
   * delegate, where such a payment could never be claimed.
   */
  standardPayouts?: boolean;
  /**
   * Collects every matched payment's owner `address(P')` and token, swept or not:
   * the roots of the restealth scan (`restealth.ts`). Keys are never collected.
   */
  sources?: MatchedSource[];
  /** A local match whose balance read succeeded and returned exactly zero. */
  onEmpty?: (announcement: StealthAnnouncement) => void;
  /** Scan-local matches, including settled and empty accounts hidden from the payment list. */
  matchedAnnouncements?: Set<StealthAnnouncement>;
  /**
   * Marks from `readStealthSettled()` (`stealthSettled.ts`). An announcement mark
   * (a claim from this browser, final) is skipped before the match, so it costs no
   * RPC; its restealth root is still collected, purely, from the marked scheme. An
   * address mark (the service said already claimed) skips nothing: it sets
   * `serviceClaimed` while the live balance is below the announced amount.
   */
  settled?: ReadonlySet<Hex>;
  /**
   * Read every balance, marked or not: the history scan, which is the cache's
   * reset path. A mark the balance disproves goes to `disproved`.
   */
  ignoreSettled?: boolean;
  /** Collects superseded legacy ids and marks disproved by a live balance. */
  disproved?: Hex[];
  /** Guard legacy cache updates across an asynchronous balance read. */
  isCurrent?: () => boolean;
}

/** A scanned payment, with what the service said about its address. */
export interface ScannedStealthPayment extends StealthPayment {
  /**
   * The service answered `already_claimed` for this address, and the live balance
   * is still below the announced amount: nothing here is claimable with sponsorship.
   */
  serviceClaimed?: boolean;
}

/** A matched payment's owner and token: where a claim of it may have restealthed to. */
export interface MatchedSource {
  owner: Hex;
  token: string;
}

async function matchAnnouncement(
  announcement: StealthAnnouncement,
  spendingPrivKey: Uint8Array,
  viewingPrivKey: Uint8Array,
  client: PublicClient,
  factories: readonly (Hex | undefined)[],
  chainId: number,
  { standardPayouts = true }: StealthScanOptions,
): Promise<StealthPayment | null> {
  const { stealthPrivKey, stealthEOA } = deriveStealthOwner(
    announcement,
    spendingPrivKey,
    viewingPrivKey,
  );
  const announced = announcement.stealthAddress.toLowerCase();

  if (standardPayouts && stealthEOA.toLowerCase() === announced) {
    return { announcement, stealthPrivKey, accountScheme: "eip7702" };
  }

  try {
    for (const factory of factories) {
      const counterfactual = await computeCounterfactualAddress({
        owner: stealthEOA as Hex,
        client,
        factory,
        chainId,
      });
      if (counterfactual.toLowerCase() === announced) {
        return { announcement, stealthPrivKey, accountScheme: "simple_account" };
      }
    }
  } catch (err) {
    stealthPrivKey.fill(0);
    throw err;
  }

  stealthPrivKey.fill(0);
  return null;
}

/**
 * A scan that finished but could not check every announcement: a legacy
 * counterfactual derivation failed (RPC error, untrusted factory). `payments` are
 * the ones it did match, so a failed fallback never hides a payment matched
 * without it. `message` is the first failure's, unchanged.
 */
export class StealthScanIncompleteError extends Error {
  readonly payments: StealthPayment[];

  constructor(cause: unknown, payments: StealthPayment[]) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "StealthScanIncompleteError";
    this.payments = payments;
  }
}

const ERC20_BALANCE_OF_ABI = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
]);

/**
 * Read the announced address's balance of what the announcement names: the token
 * (read under the matched scheme's metadata layout) or, for an ERC-5564 native ETH
 * payment, ether.
 *
 * `undefined` means "could not tell" (the metadata is too short for its layout, or
 * the call failed), which is deliberately distinct from `0n`. A payment is only
 * dropped as swept on a definite zero: an RPC hiccup must never hide a real
 * claimable payment, because the user's only route to those funds is this list.
 */
async function readSettledBalance(
  payment: StealthPayment,
  client: PublicClient,
): Promise<{ token: string; balance: bigint } | undefined> {
  const { announcement } = payment;
  const payout = announcedPayout(payment);
  if (!payout) return undefined;

  try {
    const holder = announcement.stealthAddress as Hex;
    const balance =
      payout.token === ERC5564_NATIVE_TOKEN
        ? await client.getBalance({ address: holder })
        : await client.readContract({
            address: payout.token as Hex,
            abi: ERC20_BALANCE_OF_ABI,
            functionName: "balanceOf",
            args: [holder],
          });
    return { token: payout.token, balance };
  } catch {
    return undefined;
  }
}

/**
 * Scan announcements for payments to us.
 *
 * Three passes, cheapest first: the view tag (pure, no RPC), the address match
 * (pure for a standard `address(P')` payment, else one `eth_call` per candidate
 * factory for a legacy counterfactual), then the on-chain balance (one more call)
 * to drop payments that have already been swept. Multiple trusted factories keep
 * legacy payments discoverable across a factory rotation.
 *
 * A failed counterfactual derivation still fails the scan, but no longer stops
 * it: every other announcement is checked, and the throw is a
 * {@link StealthScanIncompleteError} carrying what did match, so an RPC failure
 * on the legacy fallback cannot hide a standard payment.
 *
 * The balance pass exists because a match alone says "this payment was sent to
 * an address you control", not "these funds are still there". A claimed payment
 * kept matching forever and kept a live CLAIM button, and clicking it spent a
 * claim rate-limit token to receive an error: Riddler drops the intent out of
 * `claimable?` once `receiving_tx_hash` is set, so the answer is always a
 * refusal. With `claimAll` walking the list top-down, every dead row was a
 * guaranteed wasted token before any real payment was reached (#470).
 */
export async function scanAnnouncements(
  announcements: StealthAnnouncement[],
  spendingPrivKey: Uint8Array,
  viewingPrivKey: Uint8Array,
  client: PublicClient,
  factories: Hex | readonly Hex[] | undefined,
  chainId: number,
  options: StealthScanOptions = {},
): Promise<ScannedStealthPayment[]> {
  const candidates: readonly (Hex | undefined)[] =
    typeof factories === "string" || factories === undefined ? [factories] : factories;
  const payments: ScannedStealthPayment[] = [];
  let failure: { cause: unknown } | undefined;

  for (const announcement of announcements) {
    if (announcement.schemeId !== STEALTH_SCHEME_ID) continue;

    try {
      if (!checkViewTag(announcement, viewingPrivKey)) continue;
    } catch {
      continue;
    }

    // Claimed from this browser and final: no counterfactual derivation, no balance
    // read, and never listed, so never prepared. The restealth root still has to be
    // collected: the claim may have parked the funds at the user's own `P''`.
    const settled =
      options.settled && !options.ignoreSettled
        ? settledScheme(options.settled, viewingPrivKey, chainId, announcement)
        : null;
    // A prior zero also avoids a factory lookup, but is never operation proof.
    const skippedScheme =
      settled ??
      (options.settled && !options.ignoreSettled
        ? checkedEmptyScheme(options.settled, viewingPrivKey, chainId, announcement)
        : null);
    if (skippedScheme) {
      if (!settled) options.onEmpty?.(announcement);
      options.matchedAnnouncements?.add(announcement);
      const { stealthPrivKey, stealthEOA } = deriveStealthOwner(
        announcement,
        spendingPrivKey,
        viewingPrivKey,
      );
      stealthPrivKey.fill(0);
      const payout = announcedPayout({ announcement, accountScheme: skippedScheme });
      if (options.sources && payout) {
        options.sources.push({ owner: stealthEOA as Hex, token: payout.token });
      }
      continue;
    }

    // Full check: address(P') (pure), then the counterfactual (on-chain).
    let payment: StealthPayment | null;
    try {
      payment = await matchAnnouncement(
        announcement,
        spendingPrivKey,
        viewingPrivKey,
        client,
        candidates,
        chainId,
        options,
      );
    } catch (cause) {
      failure ??= { cause };
      continue;
    }
    if (!payment) {
      continue;
    }

    options.matchedAnnouncements?.add(announcement);
    const payout = announcedPayout(payment);
    if (options.sources && payout) {
      options.sources.push({
        owner: privateKeyToAddress(bytesToHex(payment.stealthPrivKey)),
        token: payout.token,
      });
    }

    const marks =
      options.settled?.size && payment.accountScheme
        ? legacyBalanceMarks(
            options.settled,
            viewingPrivKey,
            chainId,
            announcement,
            payment.accountScheme,
          )
        : undefined;
    const balance = await readSettledBalance(payment, client);
    if (marks && balance && options.isCurrent?.() !== false) {
      if (marks.needsCheck) {
        options.disproved?.push(marks.legacy);
        if (balance.balance === 0n) markStealthSettled(marks.empty);
      }
      if (marks.checkedEmpty && balance.balance > 0n) options.disproved?.push(marks.empty);
    }
    if (!balance && payout) {
      failure ??= { cause: new Error("Some Stealth balances could not be checked.") };
    }
    if (balance?.balance === 0n) {
      payment.stealthPrivKey.fill(0);
      options.onEmpty?.(announcement);
      continue;
    }

    // A balance below the announced amount stays listed: fee-on-transfer and
    // share-rounding tokens, over-announcing senders and dust left after a claim
    // all read that way, and the funds are still the user's. The claims list routes
    // it to the standalone claim instead of the sponsored one, which moves exactly
    // the announced amount (`belowAnnouncedPayout`). At or above it, any mark on
    // this payment is disproved: a reused address got a second payment, or a
    // recorded claim did not stick.
    const reachesAnnounced = !!balance && !!payout && balance.balance >= payout.amount;
    let serviceClaimed = false;
    if (options.settled) {
      const addressId = addressMarkId(viewingPrivKey, chainId, announcement.stealthAddress);
      if (options.settled.has(addressId)) {
        if (reachesAnnounced) options.disproved?.push(addressId);
        else serviceClaimed = true;
      }
      if (options.ignoreSettled && reachesAnnounced && payment.accountScheme) {
        const id = announcementMarkId(viewingPrivKey, chainId, announcement, payment.accountScheme);
        if (options.settled.has(id)) options.disproved?.push(id);
      }
    }

    // Carry the token and the live balance through. Both fields have been on
    // StealthPayment all along and nothing ever populated them, so the claims
    // list had no amount to show.
    const scanned: ScannedStealthPayment =
      balance === undefined
        ? payment
        : { ...payment, tokenAddress: balance.token, amount: balance.balance.toString() };
    payments.push(serviceClaimed ? { ...scanned, serviceClaimed } : scanned);
  }

  if (failure) throw new StealthScanIncompleteError(failure.cause, payments);
  return payments;
}
