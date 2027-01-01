/**
 * Peer as a held Stealth address `P''` sees it (item 719): the address is the maker, and
 * nothing here takes, knows or sends the connected wallet.
 *
 * - `terms` registers the typed payout name (only on Continue) and returns the sale's terms:
 *   the pinned escrow and gating service (`cashoutMarket.ts`), no guardian, the payout hash Peer
 *   answered, and main's fixed dollar. Revolut's hash is checked against the name, as in the
 *   public Cash out; Peer publishes no formula for Zelle's and Chime's, so those are trusted.
 * - Peer is never told which addresses, or which sales, belong together: `openSales` downloads
 *   every open sale and matches ours here, and a sale is then followed on chain alone
 *   (`escrowSales.ts`).
 * - No referral code: Peer's index publishes it on the sale (`attributionCodes`).
 *
 * Apps: Venmo, Cash App, PayPal and X Money need Peer's Seller Autopilot and Wise an identity
 * attestation; neither is proven for a private address, so they are left out.
 */

import { isAddressEqual, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { APIError, NetworkError, resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import { z } from "zod";
import { PEER_ENVIRONMENT } from "../../config.js";
import type { CashoutTerms } from "../../lib/heldMove/capabilities.js";
import { intentRange, type SaleTerms } from "../../lib/heldMove/cashout.js";
import { peerConfiguration } from "../peer/discovery.js";
import {
  createDefaultMakerReads,
  createMakerIndexer,
  type MakerPublicClient,
} from "../peer/liveReads.js";
import { cashoutMarket } from "../peer/cashoutMarket.js";
import { feedRate } from "../peer/oracle.js";
import { peerPayeeId } from "../peer/offramp.js";
import { registerPayee } from "../peer/sdkMaker.js";
import { buildRampIntent } from "../availability/model.js";
import { escrowSales, type ListedSale, type OpenSale, type SaleFacts } from "./escrowSales.js";
import { createLiveMakerSDK } from "./port.js";

/**
 * The apps a private address can sell to, in tile order, each with its field's hint: the ones the
 * owner approved. One the server takes besides (Venmo) is not offered.
 */
export const PRIVATE_SALE_APPS: Readonly<Record<string, string>> = {
  revolut: "Revolut tag",
  zelle: "Zelle email",
  chime: "Chime sign",
};

/** Peer refused the payout name; anything else that fails may pass later. */
export class PayoutNameRefused extends Error {}
/** Under the smallest part a buyer may take. Nothing was registered. */
export class SaleTooSmall extends Error {}

/** A registration that failed for a reason other than the name: Peer down, busy or unreachable. */
const passes = (error: unknown) =>
  error instanceof NetworkError ||
  (error instanceof APIError && ![400, 404, 422].includes(error.status ?? 0));

export interface PrivatePeer {
  readonly escrow: Address;
  terms(
    address: Address,
    app: string,
    name: string,
    amount: bigint,
    limits: CashoutTerms,
  ): Promise<SaleTerms>;
  /** The deposit a landed op opened for `address`. */
  opened(address: Address, txHash: Hex): Promise<string>;
  facts(sale: OpenSale): Promise<SaleFacts>;
  /**
   * Which of `addresses` have an open sale; `whole` is false when an older one may be missing.
   * Rejects when nothing could be read.
   */
  openSales(addresses: readonly string[]): Promise<{ sales: OpenSale[]; whole: boolean }>;
}

export const SALE_CURRENCY = resolveFiatCurrencyBytes32("USD") as Hex;
const PAGE = 1000;
/** Peer had about 1,000 open sales in December 2026. */
const MAX_PAGES = 10;
/** The newest deposits, open or not, searched on chain: where the list can trail, and instead of it. */
const TRAILING = 200;
const NEWEST = 3_000;

const atomic = z
  .string()
  .regex(/^\d{1,78}$/)
  .transform(BigInt);
const openPage = z.object({
  Deposit: z
    .array(
      z.object({
        depositId: z.string().regex(/^\d{1,78}$/),
        depositor: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
        remainingDeposits: atomic,
        outstandingIntentAmount: atomic,
        totalAmountTaken: atomic,
        totalWithdrawn: atomic,
      }),
    )
    .max(PAGE),
});

/** Newest first, each page from the last one's end: a sale that closes meanwhile shifts none. */
const OPEN_QUERY = `query OpenSales($escrow: String!, $before: numeric!) {
 Deposit(where: {chainId: {_eq: 8453}, escrowAddress: {_ilike: $escrow}, depositId: {_lt: $before}, status: {_eq: "ACTIVE"}, _or: [{remainingDeposits: {_gt: "0"}}, {outstandingIntentAmount: {_gt: "0"}}]}, order_by: {depositId: desc}, limit: ${PAGE}) { depositId depositor remainingDeposits outstandingIntentAmount totalAmountTaken totalWithdrawn }
}`;
const PAST_ALL = "9".repeat(30);

/**
 * No guardian: a buyer then holds a reserved part for an hour at most, where Peer's own
 * guardian can extend it to 5 days. The owner decides (Riddler item 720, question 2).
 */
export const NO_GUARDIAN = zeroAddress;

/** Riddler takes a rate only near what a USDC is worth on Chainlink's feed. */
const inBand = (rate: bigint, reference: bigint, limits: CashoutTerms) =>
  rate * 10_000n >= reference * BigInt(10_000 - limits.maxBelowReferenceBps) &&
  rate * 10_000n <= reference * BigInt(10_000 + limits.maxAboveReferenceBps);

export const ownSales = (sales: readonly ListedSale[], addresses: readonly string[]) => {
  const own = new Set(addresses.map((address) => address.toLowerCase()));
  return sales.filter(({ address }) => own.has(address));
};

export function createPrivatePeer(options: {
  publicClient: MakerPublicClient & { request: (...args: never[]) => unknown };
  environment?: typeof PEER_ENVIRONMENT;
  fetch?: typeof fetch;
}): PrivatePeer {
  const { publicClient, environment = PEER_ENVIRONMENT } = options;
  const config = peerConfiguration({ environment });
  const { chainId, escrow, gatingService, usdFeed } = cashoutMarket();
  // Peer's reads below are of its SDK's escrow: the pin must be the same one.
  if (chainId !== 8453 || !isAddressEqual(escrow, config.escrow as Address))
    throw new Error("capability_unavailable");
  const indexer = createMakerIndexer({
    environment,
    ...(options.fetch && { fetch: options.fetch }),
  });
  const onChain = escrowSales(publicClient as unknown as PublicClient);

  const price = async (address: Address, app: string, amount: bigint, limits: CashoutTerms) => {
    const reads = createDefaultMakerReads({
      publicClient,
      indexer,
      wallet: address,
      environment,
      registered: () => undefined,
    });
    const [evidence, reference] = await Promise.all([
      reads.makerEvidence(
        buildRampIntent({
          direction: "offramp",
          amount: amount.toString(),
          currency: "USD",
          recipient: address,
          settlement: config.settlement,
        }),
        app,
      ),
      feedRate(publicClient, usdFeed, limits.usdFeedMaxStaleness),
    ]);
    const minConversionRate = BigInt(evidence.rate.numerator);
    if (!inBand(minConversionRate, reference, limits)) throw new Error("capability_unavailable");
    const live = { min: BigInt(evidence.bounds.minimum), max: BigInt(evidence.bounds.maximum) };
    return { minConversionRate, ...intentRange(amount, live, limits) };
  };

  /** Every open sale on Peer's list. */
  const listed = async (): Promise<ListedSale[]> => {
    const found: ListedSale[] = [];
    let before = PAST_ALL;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { Deposit } = openPage.parse(
        await indexer(OPEN_QUERY, { escrow: escrow.toLowerCase(), before }),
      );
      for (const row of Deposit)
        found.push({
          address: row.depositor.toLowerCase(),
          depositId: row.depositId,
          left: row.remainingDeposits + row.outstandingIntentAmount,
          filled: row.totalAmountTaken,
          withdrawn: row.totalWithdrawn,
        });
      if (Deposit.length < PAGE) return found;
      before = Deposit.at(-1)!.depositId;
    }
    throw new Error("peer_in_doubt");
  };

  return {
    escrow,
    async terms(address, app, name, amount, limits) {
      const method = config.rails[app]?.paymentMethodHash;
      if (!Object.hasOwn(PRIVATE_SALE_APPS, app) || !method)
        throw new Error("capability_unavailable");
      const priced = await price(address, app, amount, limits);
      if (amount < priced.intentMin) throw new SaleTooSmall();
      const sdk = createLiveMakerSDK(address, publicClient, environment);
      const payeeDetails = await registerPayee(sdk, app, peerPayeeId(app, name)).catch(
        (error: unknown) => {
          throw passes(error) ? error : new PayoutNameRefused();
        },
      );
      return {
        escrow,
        paymentMethod: method as Hex,
        payeeDetails: payeeDetails as Hex,
        gatingService,
        currency: SALE_CURRENCY,
        amount,
        ...priced,
        intentGuardian: NO_GUARDIAN,
      };
    },
    opened: onChain.opened,
    facts: onChain.facts,
    async openSales(addresses) {
      if (addresses.length === 0) return { sales: [], whole: true };
      const all = await listed().catch(() => null);
      const newest = await onChain.newest(all ? TRAILING : NEWEST).catch((error: unknown) => {
        if (all) return [];
        throw error;
      });
      const known = new Set(all?.map(({ depositId }) => depositId));
      const found = [...(all ?? []), ...newest.filter(({ depositId }) => !known.has(depositId))];
      const sales = ownSales(found, addresses);
      return { sales: onChain.listed(sales), whole: all !== null };
    },
  };
}
