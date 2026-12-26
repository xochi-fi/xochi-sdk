/**
 * Peer as a held Stealth address `P''` sees it (item 719): the address is the maker, and
 * nothing here takes, knows or sends the connected wallet.
 *
 * - `terms` registers the typed payout name (only on Continue) and returns the sale's terms:
 *   the pinned escrow, gating service and guardian from Peer's SDK, the payout hash Peer
 *   answered, and the live rate as the floor. Peer publishes no formula for the hash of
 *   every app, so a hash is trusted as Peer's answer for that name.
 * - `openSales` downloads every open sale and matches our addresses here: asking Peer for
 *   them by address would tell it they belong together.
 * - No referral code: Peer's index publishes it on the sale (`attributionCodes`).
 *
 * Apps: Venmo, Cash App, PayPal and X Money need Peer's Seller Autopilot and Wise an identity
 * attestation; neither is proven for a private address, so they are left out.
 */

import { zeroAddress, type AbiEvent, type Address, type Hex, type PublicClient } from "viem";
import { APIError, getContracts, getGatingServiceAddress, NetworkError } from "@zkp2p/sdk";
import { z } from "zod";
import { PEER_ENVIRONMENT } from "../../config.js";
import { intentRange, type SaleTerms } from "../../lib/heldMove/cashout.js";
import { peerConfiguration } from "../peer/discovery.js";
import {
  createDefaultMakerReads,
  createMakerIndexer,
  type MakerPublicClient,
} from "../peer/liveReads.js";
import { peerPayeeId, type MakerDepositFacts, type MakerPhase } from "../peer/offramp.js";
import { buildRampIntent } from "../availability/model.js";
import { createLiveMakerSDK } from "./port.js";

/** The apps a private address can sell to, in tile order, each with its field's hint. */
export const PRIVATE_SALE_APPS: Readonly<Record<string, string>> = {
  revolut: "Revolut tag",
  zelle: "Zelle email",
  chime: "Chime sign",
};

export type SaleFacts = MakerDepositFacts;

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
  terms(address: Address, app: string, name: string, amount: bigint): Promise<SaleTerms>;
  /** The deposit a landed op opened for `address`. */
  opened(address: Address, txHash: Hex): Promise<string>;
  /**
   * The deposits `address` opened around a cash-out signed at `sale` that could land until
   * `until` (unix seconds), from the escrow's events. Rejects when they can't be read.
   */
  openedBetween(address: Address, op: { sale?: number; until?: number }): Promise<string[]>;
  facts(sale: OpenSale): Promise<SaleFacts>;
  /** Which of `addresses` have an open sale. Rejects when Peer's list could not be read whole. */
  openSales(addresses: readonly string[]): Promise<OpenSale[]>;
}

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

/** Base makes a block every 2 seconds. */
const BLOCK_SECONDS = 2;
/** Device clocks are off by less, and an op is signed within minutes of its prepare. */
const CLOCK_SLACK = 1_800;
/** Under the range every public Base RPC takes for one `eth_getLogs`. */
const LOG_BLOCKS = 2_000n;
/** About 11 hours: an op with no end that landed later is in Peer's index by now. */
const LOG_PAGES = 10;

/**
 * No guardian: a buyer then holds a reserved part for an hour at most, where Peer's own
 * guardian can extend it to 5 days. The owner decides (Riddler item 720, question 2).
 */
const NO_GUARDIAN = zeroAddress;

const ONE = 10n ** 18n;
/**
 * The rate is read from another seller's live deposit, which anyone can post: 2% under the
 * dollar to 20% over, Riddler's own band.
 */
const saneUsdRate = (rate: bigint) => rate * 100n >= ONE * 98n && rate * 100n <= ONE * 120n;

export function createPrivatePeer(options: {
  publicClient: MakerPublicClient &
    Pick<PublicClient, "getBlock" | "getLogs"> & { request: (...args: never[]) => unknown };
  environment?: typeof PEER_ENVIRONMENT;
  fetch?: typeof fetch;
}): PrivatePeer {
  const environment = options.environment ?? PEER_ENVIRONMENT;
  const config = peerConfiguration({ environment });
  const escrow = config.escrow as Address;
  const gatingService = getGatingServiceAddress(8453, environment);
  const indexer = createMakerIndexer({
    environment,
    ...(options.fetch && { fetch: options.fetch }),
  });
  const received = getContracts(8453, environment).abis.escrowV2?.find(
    (entry) => entry.type === "event" && entry.name === "DepositReceived",
  ) as AbiEvent | undefined;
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

  return {
    escrow,
    async terms(address, app, name, amount) {
      const method = config.rails[app]?.paymentMethodHash;
      if (!Object.hasOwn(PRIVATE_SALE_APPS, app) || !method)
        throw new Error("capability_unavailable");
      const evidence = await reads(address).makerEvidence(
        buildRampIntent({
          direction: "offramp",
          amount: amount.toString(),
          currency: "USD",
          recipient: address,
          settlement: config.settlement,
        }),
        app,
      );
      const minConversionRate = BigInt(evidence.rate.numerator);
      if (!saneUsdRate(minConversionRate)) throw new Error("capability_unavailable");
      const range = intentRange(amount, {
        min: BigInt(evidence.bounds.minimum),
        max: BigInt(evidence.bounds.maximum),
      });
      if (amount < range.intentMin) throw new SaleTooSmall();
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
        currency: config.currencyHash as Hex,
        amount,
        minConversionRate,
        ...range,
        intentGuardian: NO_GUARDIAN,
      };
    },
    opened: (address, txHash) => reads(address).createdDeposit(txHash),
    async openedBetween(address, { sale, until }) {
      if (!received || sale === undefined) throw new Error("peer_in_doubt");
      const { number, timestamp } = await options.publicClient.getBlock();
      const blockAt = (time: number) => {
        const block = number - BigInt(Math.ceil((Number(timestamp) - time) / BLOCK_SECONDS));
        return block > number ? number : block > 0n ? block : 0n;
      };
      const start = blockAt(Math.min(sale, until ?? sale) - CLOCK_SLACK);
      const end = until === undefined ? number : blockAt(until + CLOCK_SLACK);
      const ids = new Set<string>();
      for (let page = 0n; page < LOG_PAGES; page++) {
        const fromBlock = start + page * LOG_BLOCKS;
        if (fromBlock > end) break;
        const last = fromBlock + LOG_BLOCKS - 1n;
        const logs = await options.publicClient.getLogs({
          address: escrow,
          event: received,
          args: { depositor: address },
          fromBlock,
          toBlock: last < end ? last : end,
          strict: true,
        });
        for (const { args } of logs as unknown as { args: { depositId: bigint } }[])
          ids.add(args.depositId.toString());
      }
      return [...ids];
    },
    facts: ({ address, depositId }) => reads(address).reads.deposit(depositId, address),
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

export const saleSold = (facts: SaleFacts) =>
  BigInt(facts.remaining) + BigInt(facts.filled) + BigInt(facts.withdrawn);
