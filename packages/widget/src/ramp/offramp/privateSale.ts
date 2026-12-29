/**
 * Peer as a held Stealth address `P''` sees it (item 719): the address is the maker, and
 * nothing here takes, knows or sends the connected wallet.
 *
 * - `terms` registers the typed payout name (only on Continue) and returns the sale's terms:
 *   the pinned escrow and gating service (`cashoutMarket.ts`), no guardian, the payout hash Peer
 *   answered, and the rate. In USD that is fixed at 1; in EUR the escrow
 *   asks the pinned feed when a buyer comes, and the floor is a little under it now. No
 *   page asks for EUR yet (`saleCurrency` in StealthFundsSend). Peer publishes no formula for the hash of
 *   every app, so a hash is trusted as Peer's answer for that name.
 * - `openSales` downloads every open sale and matches our addresses here: asking Peer for
 *   them by address would tell it they belong together.
 * - No referral code: Peer's index publishes it on the sale (`attributionCodes`).
 *
 * Apps: Venmo, Cash App, PayPal and X Money need Peer's Seller Autopilot and Wise an identity
 * attestation; neither is proven for a private address, so they are left out.
 */

import {
  isAddressEqual,
  zeroAddress,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { APIError, getContracts, NetworkError, resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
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
import { peerPayeeId, type MakerDepositFacts, type MakerPhase } from "../peer/offramp.js";
import { buildRampIntent } from "../availability/model.js";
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

export type SaleCurrency = "USD" | "EUR";

export type SaleFacts = MakerDepositFacts & {
  /** Sold at the live rate while the feed has none: no buyer can come. */
  ratePaused?: boolean;
};

/** A sale's terms, and the fiat a USDC is worth now, times 1e18. */
export type PricedSale = SaleTerms & { rate: bigint };

export interface OpenSale {
  address: string;
  depositId: string;
}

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
    currency?: SaleCurrency,
  ): Promise<PricedSale>;
  /** The deposit a landed op opened for `address`. */
  opened(address: Address, txHash: Hex): Promise<string>;
  facts(sale: OpenSale): Promise<SaleFacts>;
  /** Which of `addresses` have an open sale. Rejects when Peer's list could not be read whole. */
  openSales(addresses: readonly string[]): Promise<OpenSale[]>;
}

const USD = resolveFiatCurrencyBytes32("USD") as Hex;
const PAGE = 1000;
/** Peer had about 1,000 open sales in December 2026. */
const MAX_PAGES = 10;

const openPage = z.object({
  Deposit: z
    .array(
      z.object({
        depositId: z.string().regex(/^\d{1,78}$/),
        depositor: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      }),
    )
    .max(PAGE),
});

const openQuery = (offset: number) => `query OpenSales($escrow: String!) {
 Deposit(where: {chainId: {_eq: 8453}, escrowAddress: {_ilike: $escrow}, status: {_eq: "ACTIVE"}, _or: [{remainingDeposits: {_gt: "0"}}, {outstandingIntentAmount: {_gt: "0"}}]}, order_by: {depositId: desc}, limit: ${PAGE}, offset: ${offset}) { depositId depositor }
}`;

/** Under the range every public Base RPC takes for one `eth_getLogs`. */
const LOG_BLOCKS = 2_000n;

/** The escrow's events `name` matching `args` in these blocks, both included. */
export async function escrowEvents<Args>(
  client: Pick<PublicClient, "getLogs">,
  name: string,
  args: Record<string, unknown>,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<Args[]> {
  const event = getContracts(8453, PEER_ENVIRONMENT).abis.escrowV2?.find(
    (entry) => entry.type === "event" && entry.name === name,
  ) as AbiEvent | undefined;
  const { escrow } = cashoutMarket();
  if (!event || fromBlock > toBlock) throw new Error("peer_in_doubt");
  const found: Args[] = [];
  for (let from = fromBlock; from <= toBlock; from += LOG_BLOCKS) {
    const last = from + LOG_BLOCKS - 1n;
    const logs = await client.getLogs({
      address: escrow,
      event,
      args,
      fromBlock: from,
      toBlock: last < toBlock ? last : toBlock,
      strict: true,
    });
    for (const log of logs as unknown as { args: Args }[]) found.push(log.args);
  }
  return found;
}

/** The deposits `address` opened in these blocks, both included, from the escrow's own events. */
export async function openedDeposits(
  client: Pick<PublicClient, "getLogs">,
  address: Address,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<string[]> {
  const opened = await escrowEvents<{ depositId: bigint }>(
    client,
    "DepositReceived",
    { depositor: address },
    fromBlock,
    toBlock,
  );
  return [...new Set(opened.map(({ depositId }) => depositId.toString()))];
}

/**
 * No guardian: a buyer then holds a reserved part for an hour at most, where Peer's own
 * guardian can extend it to 5 days. The owner decides (Riddler item 720, question 2).
 */
export const NO_GUARDIAN = zeroAddress;

/** A buyer of a sale at the live rate pays exactly that. */
const SPREAD_BPS = 0;

/**
 * The rate is read from another seller's live deposit, which anyone can post, so it must lie
 * in Riddler's band around its reference for USD: what a USDC is worth on Chainlink's feed.
 */
const saneUsdRate = (rate: bigint, reference: bigint, limits: CashoutTerms) =>
  rate * 10_000n >= reference * BigInt(10_000 - limits.maxBelowReferenceBps) &&
  rate * 10_000n <= reference * BigInt(10_000 + limits.maxAboveReferenceBps);

type Price = Pick<
  PricedSale,
  "rate" | "currency" | "minConversionRate" | "market" | "intentMin" | "intentMax"
>;

export function createPrivatePeer(options: {
  publicClient: MakerPublicClient & { request: (...args: never[]) => unknown };
  environment?: typeof PEER_ENVIRONMENT;
  fetch?: typeof fetch;
}): PrivatePeer {
  const environment = options.environment ?? PEER_ENVIRONMENT;
  const config = peerConfiguration({ environment });
  const { chainId, escrow, gatingService, adapter, feeds } = cashoutMarket();
  // Peer's reads below are of its SDK's escrow: the pin must be the same one.
  if (chainId !== 8453 || !isAddressEqual(escrow, config.escrow as Address))
    throw new Error("capability_unavailable");
  const indexer = createMakerIndexer({
    environment,
    ...(options.fetch && { fetch: options.fetch }),
  });
  const reads = (
    wallet: string,
    registered: (app: string) => string | undefined = () => undefined,
  ) =>
    createDefaultMakerReads({
      publicClient: options.publicClient,
      indexer,
      wallet,
      environment,
      registered,
    });

  const fixedUsd = async (
    address: Address,
    app: string,
    amount: bigint,
    limits: CashoutTerms,
  ): Promise<Price> => {
    const [evidence, reference] = await Promise.all([
      reads(address).makerEvidence(
        buildRampIntent({
          direction: "offramp",
          amount: amount.toString(),
          currency: "USD",
          recipient: address,
          settlement: config.settlement,
        }),
        app,
      ),
      feedRate(options.publicClient, feeds.USD, limits.usdFeedMaxStaleness),
    ]);
    const minConversionRate = BigInt(evidence.rate.numerator);
    if (!saneUsdRate(minConversionRate, reference, limits))
      throw new Error("capability_unavailable");
    const live = { min: BigInt(evidence.bounds.minimum), max: BigInt(evidence.bounds.maximum) };
    return {
      rate: minConversionRate,
      currency: USD,
      minConversionRate,
      ...intentRange(amount, live, limits),
    };
  };

  const marketEur = async (app: string, amount: bigint, limits: CashoutTerms): Promise<Price> => {
    const { euro } = limits;
    if (!feeds.EUR || !euro?.apps.includes(app)) throw new Error("capability_unavailable");
    const rate = await feedRate(options.publicClient, feeds.EUR, euro.maxStaleness);
    return {
      rate,
      currency: resolveFiatCurrencyBytes32("EUR") as Hex,
      minConversionRate: (rate * BigInt(10_000 - euro.floorBelowBps)) / 10_000n,
      market: {
        ...feeds.EUR,
        adapter,
        spreadBps: SPREAD_BPS,
        maxStaleness: euro.maxStaleness,
      },
      ...intentRange(amount, { min: limits.minAmount, max: amount }, limits),
    };
  };

  const escrowRead = (functionName: string, args: readonly unknown[]) =>
    options.publicClient.readContract({
      address: escrow,
      abi: getContracts(8453, environment).abis.escrowV2!,
      functionName,
      args,
    });
  /** What each sale is sold in. Only its depositor could change that, and ours never does. */
  const soldIn = new Map<string, readonly [id: bigint, method: Hex, currency: Hex]>();
  /** The escrow's rate is 0 while the feed's answer is too old. Unread is not paused. */
  const ratePaused = async (depositId: string): Promise<boolean> => {
    try {
      let sold = soldIn.get(depositId);
      if (!sold) {
        const id = BigInt(depositId);
        const [method] = (await escrowRead("getDepositPaymentMethods", [id])) as Hex[];
        const [currency] = (await escrowRead("getDepositCurrencies", [id, method])) as Hex[];
        if (!method || !currency) return false;
        sold = [id, method, currency];
        soldIn.set(depositId, sold);
      }
      if (sold[2].toLowerCase() === USD.toLowerCase()) return false;
      return (await escrowRead("getEffectiveRate", sold)) === 0n;
    } catch {
      return false;
    }
  };

  return {
    escrow,
    async terms(address, app, name, amount, limits, currency = "USD") {
      const method = config.rails[app]?.paymentMethodHash;
      if (!Object.hasOwn(PRIVATE_SALE_APPS, app) || !method)
        throw new Error("capability_unavailable");
      const price = await (currency === "EUR"
        ? marketEur(app, amount, limits)
        : fixedUsd(address, app, amount, limits));
      if (amount < price.intentMin) throw new SaleTooSmall();
      const sdk = createLiveMakerSDK(address, options.publicClient, environment);
      const { hashedOnchainIds } = await sdk
        .registerPayeeDetails({
          processorNames: [app],
          payeeData: [{ offchainId: peerPayeeId(app, name) }],
        })
        .catch((error: unknown) => {
          throw passes(error) ? error : new PayoutNameRefused();
        });
      const [payeeDetails] = hashedOnchainIds;
      if (hashedOnchainIds.length !== 1 || !/^0x[0-9a-fA-F]{64}$/.test(payeeDetails ?? ""))
        throw new PayoutNameRefused();
      return {
        escrow,
        paymentMethod: method as Hex,
        payeeDetails: payeeDetails as Hex,
        gatingService,
        amount,
        ...price,
        intentGuardian: NO_GUARDIAN,
      };
    },
    opened: (address, txHash) => reads(address).createdDeposit(txHash),
    async facts({ address, depositId }) {
      const [facts, paused] = await Promise.all([
        reads(address).reads.deposit(depositId, address),
        ratePaused(depositId),
      ]);
      return paused ? { ...facts, ratePaused: true } : facts;
    },
    async openSales(addresses) {
      const own = new Set(addresses.map((address) => address.toLowerCase()));
      if (own.size === 0) return [];
      const found = new Map<string, OpenSale>();
      for (let page = 0; page < MAX_PAGES; page++) {
        const { Deposit } = openPage.parse(
          await indexer(openQuery(page * PAGE), { escrow: escrow.toLowerCase() }),
        );
        for (const { depositId, depositor } of Deposit) {
          const address = depositor.toLowerCase();
          if (own.has(address)) found.set(depositId, { address, depositId });
        }
        if (Deposit.length < PAGE) return [...found.values()];
      }
      throw new Error("peer_in_doubt");
    },
  };
}

/** Where a sale is, from its chain and index facts; the public cash-out's own rules. */
export function salePhase(facts: SaleFacts): MakerPhase | undefined {
  const filled = BigInt(facts.filled) > 0n;
  if (BigInt(facts.remaining) === 0n && facts.activeIntents === 0)
    return filled ? "delivered" : BigInt(facts.withdrawn) > 0n ? "returned" : undefined;
  if (filled) return "delivering";
  return facts.activeIntents > 0 ? "matched" : "awaiting_buyer";
}

/** What was put up for sale, with any last bit Peer's escrow kept on closing. */
export const saleSold = (facts: SaleFacts) =>
  BigInt(facts.remaining) +
  BigInt(facts.filled) +
  BigInt(facts.withdrawn) +
  BigInt(facts.swept ?? "0");
