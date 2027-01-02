/**
 * Peer as a held Stealth address `P''` sees it (item 719): the address is the maker, and
 * nothing here takes, knows or sends the connected wallet.
 *
 * - `terms` registers the typed payout name (only on Continue) and returns the sale's terms:
 *   the pinned escrow and gating service (`cashoutMarket.ts`), no guardian, the payout hash Peer
 *   answered, and main's fixed dollar. Revolut's hash is checked against the name, as in the
 *   public Cash out; Peer publishes no formula for Zelle's and Chime's, so those are trusted.
 * - Sales are found and followed on chain alone (`escrowSales.ts`): Peer hears nothing from
 *   someone who never sold, nor which addresses or sales belong together.
 * - No referral code: Peer's index publishes it on the sale (`attributionCodes`).
 *
 * Apps: Venmo, Cash App, PayPal and X Money need Peer's Seller Autopilot and Wise an identity
 * attestation; neither is proven for a private address, so they are left out.
 */

import { isAddressEqual, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { APIError, NetworkError, resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import { PEER_ENVIRONMENT } from "../../config.js";
import type { CashoutTerms } from "../../lib/heldMove/capabilities.js";
import { intentRange, type SaleTerms } from "../../lib/heldMove/cashout.js";
import { peerConfiguration } from "../peer/discovery.js";
import { createDefaultMakerReads, type MakerPublicClient } from "../peer/liveReads.js";
import { cashoutMarket } from "../peer/cashoutMarket.js";
import { feedRate } from "../peer/oracle.js";
import { peerPayeeId } from "../peer/offramp.js";
import { registerPayee } from "../peer/sdkMaker.js";
import { buildRampIntent } from "../availability/model.js";
import { escrowSales, type OpenSale, type SaleFacts } from "./escrowSales.js";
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
  /** The open sales of `addresses`; rejects when one may be missing. */
  openSales(addresses: readonly string[]): Promise<OpenSale[]>;
}

export const SALE_CURRENCY = resolveFiatCurrencyBytes32("USD") as Hex;

/**
 * No guardian: a buyer then holds a reserved part for an hour at most, where Peer's own
 * guardian can extend it to 5 days. The owner decides (Riddler item 720, question 2).
 */
export const NO_GUARDIAN = zeroAddress;

/** Riddler takes a rate only near what a USDC is worth on Chainlink's feed. */
const inBand = (rate: bigint, reference: bigint, limits: CashoutTerms) =>
  rate * 10_000n >= reference * BigInt(10_000 - limits.maxBelowReferenceBps) &&
  rate * 10_000n <= reference * BigInt(10_000 + limits.maxAboveReferenceBps);

export function createPrivatePeer(options: {
  publicClient: MakerPublicClient & { request: (...args: never[]) => unknown };
  environment?: typeof PEER_ENVIRONMENT;
}): PrivatePeer {
  const { publicClient, environment = PEER_ENVIRONMENT } = options;
  const config = peerConfiguration({ environment });
  const { chainId, escrow, gatingService, usdFeed } = cashoutMarket();
  // Peer's reads below are of its SDK's escrow: the pin must be the same one.
  if (chainId !== 8453 || !isAddressEqual(escrow, config.escrow as Address))
    throw new Error("capability_unavailable");

  const price = async (address: Address, app: string, amount: bigint, limits: CashoutTerms) => {
    const reads = createDefaultMakerReads({
      publicClient,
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

  return {
    ...escrowSales(publicClient as unknown as PublicClient),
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
  };
}
