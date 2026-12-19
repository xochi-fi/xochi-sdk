/**
 * Firm long-tail (`liquidate_then_pay`) quote checks, SPEC 0.19 §2.3 "No pull without a fill".
 *
 * {@link assertLongTailFirmQuote} is the one entry point a client calls before either
 * signature of a firm long-tail quote. It runs, in order:
 *
 * 1. the 0.18 quote terms ({@link assertLongTailQuoteTerms}): `execution_order_unknown`,
 *    `payment_method_mismatch`, `min_proceeds_invalid`, `pull_amount_mismatch`,
 *    `pull_deadline_before_expiry`, `pull_deadline_too_far`, `pull_nonce_reused`;
 * 2. the pinned seller and the amount-bound Permit2 pull (`assertLongTailPermit2Seller`:
 *    `seller_unpinned_chain`, `seller_unlisted`, `seller_window`);
 * 3. the proceeds token against the caller's per-chain allowlist (`proceeds_token_unlisted`;
 *    its served decimals must be the listed token's, `min_proceeds_invalid`), under either
 *    execution order, since `min_sale_proceeds` is also the refund floor;
 * 4. on `atomic_sale`, the Permit2 witness `orderId` ({@link assertAtomicSaleOrderId}):
 *    `atomic_sale_terms_invalid`, `order_id_mismatch`;
 * 5. the proceeds floor against the payout ({@link assertProceedsCoverPayout}), under either
 *    execution order: `tokenOut`'s registry symbol on the origin chain is the signed
 *    `toToken`'s on the destination (`proceeds_symbol_mismatch`), and `minOut` in destination
 *    decimals, rounded down, is at least the signed `toAmount` G (`proceeds_below_payout`).
 *
 * The `atomic_sale` orderId is Riddler's `AtomicSeller.orderIdOf`:
 *
 * ```
 * keccak256(abi.encode(keccak256("riddler.atomic-seller.order.v1"), chainId, seller,
 *   keccak256(utf8(intentId)), tokenOut, minOut, recipient, payout))
 * ```
 *
 * Every word is derived here from signed or pinned values, never from a served preimage:
 * `chainId` is the signed `fromChainId`, `seller` the caller's pin, `intentId` the signed
 * `intentId`, `tokenOut`/`minOut` the quote's `min_sale_proceeds` (checked against the
 * allowlist and the signed intent), and the payout leg follows from the signed intent: a
 * same-chain `public` order pays the signed `recipient` the signed `toAmount` (G) inside the
 * sale, every other order has none (`address(0)`, `0`). Error messages lead with the
 * refusal code. Vectors: `@xochi/spec` `conformance/atomic-sale-order-id.json`, anchored on
 * Riddler's Solidity-authored `order-id-vectors.json` (`test/vectors/riddler-atomic-seller`).
 */

import { ethers } from "ethers";

import type { Hex } from "./types";
import { EVM_ADDRESS } from "./primitives";
import { sameAddressish } from "./compare";
import { uintSpelling, UINT256_MAX, type UintLike } from "./uint";
import {
  assertLongTailPermit2Seller,
  XochiIntentMismatchError,
  type LongTailSellerPins,
} from "./intent-verify";

/** The two execution orders SPEC §2.3 admits. Anything else is `execution_order_unknown`. */
export const EXECUTION_ORDERS = ["atomic_sale", "solver_fronted"] as const;
export type ExecutionOrder = (typeof EXECUTION_ORDERS)[number];

/** `keccak256("riddler.atomic-seller.order.v1")`, the AtomicSeller's `ORDER_TAG`. */
export const ATOMIC_SALE_ORDER_TAG: Hex = ethers.keccak256(
  ethers.toUtf8Bytes("riddler.atomic-seller.order.v1"),
) as Hex;

/** SPEC §2.3: the pull-deadline buffer cap when the venue's configuration names none. */
export const DEFAULT_PULL_DEADLINE_BUFFER_CAP_SECONDS = 600;

/** One accepted proceeds token: its address and its decimals, from the caller's own registry. */
export interface ProceedsToken {
  address: string;
  decimals: number;
}

/**
 * Proceeds tokens the caller accepts, per origin chain: the `min_sale_proceeds.asset_id` a
 * firm long-tail quote may name, with the decimals its amount is in. The caller's own list
 * (a build constant or reviewed config), never read from capabilities or a quote. A chain
 * with no entry refuses.
 */
export type ProceedsTokenPins = Readonly<Partial<Record<number, readonly ProceedsToken[]>>>;

/**
 * The quote's committed minimum proceeds (SPEC §3.6), after {@link assertMinSaleProceeds}.
 * `decimals` is the served value until {@link assertProceedsTokenListed} holds it to the
 * allowlist; the `minSaleProceeds` that {@link assertLongTailFirmQuote} returns has passed it.
 */
export interface MinSaleProceeds {
  chain_id: number;
  asset_id: string;
  decimals: number;
  amount: string;
}

/** The orderId preimage, word by word (the tag is constant). */
export interface AtomicSaleOrder {
  chainId: UintLike;
  seller: string;
  /** The intent id string; hashed as UTF-8 into the `intentId` word. */
  intentId: string;
  tokenOut: string;
  minOut: UintLike;
  /** `address(0)` when the order has no payout leg. */
  recipient: string;
  /** `0` when the order has no payout leg. */
  payout: UintLike;
}

/** What {@link assertAtomicSaleOrderId} verified, for display and dispute evidence. */
export interface VerifiedAtomicSale {
  orderId: Hex;
  seller: string;
  tokenOut: string;
  minOut: string;
  recipient: string;
  payout: string;
}

/** What {@link assertProceedsCoverPayout} verified. */
export interface VerifiedProceedsFloor {
  /** The proceeds token's registry symbol, which is the signed `toToken`'s. */
  symbol: string;
  /** The signed `toAmount` (G), in destination units. */
  payout: string;
  /** The signed `toToken`'s registry decimals. */
  payoutDecimals: number;
  /** `min_sale_proceeds.amount` in destination decimals, rounded down; at least `payout`. */
  minOutInPayoutUnits: string;
}

/** What {@link assertLongTailFirmQuote} verified. */
export interface VerifiedLongTailQuote {
  seller: string;
  executionOrder: ExecutionOrder;
  /** Token and decimals held to the caller's allowlist. */
  minSaleProceeds: MinSaleProceeds;
  /** The proceeds token's registry symbol and the floor against the payout. */
  proceedsFloor: VerifiedProceedsFloor;
  /** The pull to record once it is signed ({@link signedPullRecord}). */
  pull: SignedPullRecord;
  /** Present on `atomic_sale` only. */
  atomicSale?: VerifiedAtomicSale;
}

/**
 * Pulls this client has signed: {@link pullNonceKey} -> that pull's Permit2 deadline (Unix
 * seconds). A `Map<string, number>` fits. A recorded nonce refuses only while its earlier
 * signature can still be spent (`now <= deadline`); after that the venue may reissue it.
 */
export interface SignedPullNonces {
  get(key: string): number | undefined;
}

/** What to remember for a signed pull: its nonce key and its Permit2 deadline. */
export interface SignedPullRecord {
  key: string;
  deadline: number;
}

/** A token's entry in the caller's own registry. */
export interface RegistryToken {
  symbol: string;
  decimals: number;
}

/**
 * The caller's token registry: the entry for `address` on `chainId`, or undefined when the
 * registry does not list it. A build constant or reviewed config, never a quote or
 * capabilities. Addresses arrive as served (an EVM address in either case, or a non-EVM id
 * verbatim).
 */
export type TokenRegistry = (chainId: number, address: string) => RegistryToken | undefined;

export interface LongTailQuoteOptions {
  /** REQUIRED: the caller's seller windows per origin chain. */
  sellerPins: LongTailSellerPins | undefined;
  /** REQUIRED: the caller's proceeds-token allowlist per origin chain. */
  proceedsTokens: ProceedsTokenPins | undefined;
  /**
   * REQUIRED: the caller's token registry, for the proceeds token's symbol on the origin
   * chain and the signed `toToken`'s symbol and decimals on the destination. Undefined
   * refuses (`proceeds_symbol_mismatch`).
   */
  tokenRegistry: TokenRegistry | undefined;
  /**
   * The most `deadline - expires_at` the caller accepts, from the venue's authenticated
   * per-venue configuration beside its seller pins; default
   * {@link DEFAULT_PULL_DEADLINE_BUFFER_CAP_SECONDS}. Never from the quote or capabilities.
   */
  pullDeadlineBufferCapSeconds?: number;
  /** Pulls this client has already signed, keyed by {@link pullNonceKey}. */
  signedPullNonces?: SignedPullNonces;
  /** Unix seconds for the seller window and nonce lapse; defaults to the clock. */
  now?: number;
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const POSITIVE = /^[1-9][0-9]*$/;

function refuse(code: string, detail: string): never {
  throw new XochiIntentMismatchError(`${code}: ${detail}. Refusing to sign.`);
}

function record(v: unknown): Record<string, any> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, any>)
    : undefined;
}

/**
 * The key a signed Permit2 nonce is remembered under: Permit2 nonces are per owner and
 * per chain, so a nonce alone would conflate two wallets.
 */
export function pullNonceKey(chainId: UintLike, owner: string, nonce: UintLike): string {
  return `${String(chainId)}:${owner.toLowerCase()}:${String(nonce)}`;
}

/**
 * The record of a firm long-tail quote's Permit2 pull, keyed as {@link assertLongTailQuoteTerms}
 * looks it up (signed `fromChainId`, signed `wallet`, canonical nonce), or undefined when the
 * quote names no well-formed pull. Record it once the pull is signed.
 */
export function signedPullRecord(quote: Record<string, any>): SignedPullRecord | undefined {
  const m = record(record(quote.eip712)?.message);
  const message = record(record(quote.pull_authorization)?.message);
  const chainId = uintSpelling(m?.fromChainId);
  const nonce = uintSpelling(message?.nonce);
  const deadline = uintSpelling(message?.deadline);
  if (
    chainId === undefined ||
    nonce === undefined ||
    deadline === undefined ||
    deadline > BigInt(Number.MAX_SAFE_INTEGER) ||
    typeof m?.wallet !== "string"
  )
    return undefined;
  return { key: pullNonceKey(chainId, m.wallet, nonce), deadline: Number(deadline) };
}

/** `keccak256(utf8(intentId))`, the orderId's `intentId` word. */
export function atomicSaleIntentWord(intentId: string): Hex {
  return ethers.keccak256(ethers.toUtf8Bytes(intentId)) as Hex;
}

function uint256(value: UintLike, field: string): bigint {
  const v = uintSpelling(value);
  if (v === undefined || v < 0n || v > UINT256_MAX) {
    throw new XochiIntentMismatchError(
      `atomic sale ${field} ${JSON.stringify(String(value))} is not a uint256`,
    );
  }
  return v;
}

function address(value: string, field: string): string {
  if (typeof value !== "string" || !EVM_ADDRESS.test(value)) {
    throw new XochiIntentMismatchError(
      `atomic sale ${field} ${JSON.stringify(value)} is not an EVM address`,
    );
  }
  return value;
}

/** Riddler's `AtomicSeller.orderIdOf`: eight ABI-encoded words, hashed. */
export function computeAtomicSaleOrderId(order: AtomicSaleOrder): Hex {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["bytes32", "uint256", "address", "bytes32", "address", "uint256", "address", "uint256"],
      [
        ATOMIC_SALE_ORDER_TAG,
        uint256(order.chainId, "chainId"),
        address(order.seller, "seller"),
        atomicSaleIntentWord(order.intentId),
        address(order.tokenOut, "tokenOut"),
        uint256(order.minOut, "minOut"),
        address(order.recipient, "recipient"),
        uint256(order.payout, "payout"),
      ],
    ),
  ) as Hex;
}

function signedIntent(quote: Record<string, any>): Record<string, any> {
  const m = record(record(quote.eip712)?.message);
  if (!m) refuse("guaranteed_not_signed", "the quote carries no signed XochiIntent");
  return m;
}

function originChainId(m: Record<string, any>): number {
  const id = uintSpelling(m.fromChainId);
  if (id === undefined || id <= 0n || id > BigInt(Number.MAX_SAFE_INTEGER)) {
    refuse(
      "route_mismatch",
      `signed fromChainId ${JSON.stringify(m.fromChainId)} is not a chain id`,
    );
  }
  return Number(id);
}

/**
 * `min_sale_proceeds` well formed on the origin chain: an object with `chain_id` equal to
 * the signed `fromChainId`, an EVM `asset_id`, integer `decimals` in [0, 255] and a positive
 * canonical decimal-string `amount`. Else `min_proceeds_invalid`.
 */
export function assertMinSaleProceeds(quote: Record<string, any>): MinSaleProceeds {
  const chainId = originChainId(signedIntent(quote));
  const p = record(quote.min_sale_proceeds);
  if (
    !p ||
    p.chain_id !== chainId ||
    typeof p.asset_id !== "string" ||
    !EVM_ADDRESS.test(p.asset_id) ||
    /^0x0{40}$/i.test(p.asset_id) ||
    !Number.isInteger(p.decimals) ||
    p.decimals < 0 ||
    p.decimals > 255 ||
    typeof p.amount !== "string" ||
    !POSITIVE.test(p.amount) ||
    BigInt(p.amount) > UINT256_MAX
  ) {
    refuse(
      "min_proceeds_invalid",
      `min_sale_proceeds ${JSON.stringify(quote.min_sale_proceeds)} is not a positive amount of an ` +
        `EVM token on origin chain ${chainId}`,
    );
  }
  return { chain_id: chainId, asset_id: p.asset_id, decimals: p.decimals, amount: p.amount };
}

/**
 * The SPEC 0.18 client checks of a firm long-tail quote, beside the seller binding: the
 * execution order, the declared Permit2 method, the committed minimum proceeds, the
 * all-or-nothing pull, the pull deadline (not before the quote expiry, the signed
 * `deadline`, and within the caller's cap of it) and a pull nonce never signed before.
 */
export function assertLongTailQuoteTerms(
  quote: Record<string, any>,
  opts: Pick<
    LongTailQuoteOptions,
    "pullDeadlineBufferCapSeconds" | "signedPullNonces" | "now"
  > = {},
): { executionOrder: ExecutionOrder; minSaleProceeds: MinSaleProceeds; pull: SignedPullRecord } {
  const m = signedIntent(quote);
  const executionOrder = quote.execution_order;
  if (!(EXECUTION_ORDERS as readonly unknown[]).includes(executionOrder)) {
    refuse(
      "execution_order_unknown",
      `execution_order ${JSON.stringify(executionOrder)} is neither atomic_sale nor solver_fronted`,
    );
  }
  const pull = record(quote.pull_authorization);
  if (quote.payment_method !== "permit2" || pull?.primaryType !== "PermitWitnessTransferFrom") {
    refuse(
      "payment_method_mismatch",
      `a long-tail quote must declare payment_method "permit2" beside a Permit2 pull, not ` +
        `${JSON.stringify(quote.payment_method)} / ${JSON.stringify(pull?.primaryType)}`,
    );
  }
  const minSaleProceeds = assertMinSaleProceeds(quote);
  const message = record(pull!.message) ?? {};
  const permitted = uintSpelling(record(message.permitted)?.amount);
  const fromAmount = uintSpelling(m.fromAmount);
  if (permitted === undefined || fromAmount === undefined || permitted !== fromAmount) {
    refuse("pull_amount_mismatch", "the Permit2 amount is not the whole signed fromAmount");
  }
  const deadline = uintSpelling(message.deadline);
  const expiresAt = uintSpelling(m.deadline);
  if (expiresAt === undefined) refuse("expiry_mismatch", "the signed intent names no deadline");
  if (quote.expires_at !== undefined && uintSpelling(quote.expires_at) !== expiresAt) {
    refuse("expiry_mismatch", "expires_at is not the signed deadline");
  }
  if (deadline === undefined || deadline < expiresAt!) {
    refuse("pull_deadline_before_expiry", "the Permit2 deadline is before the quote expiry");
  }
  const cap = opts.pullDeadlineBufferCapSeconds ?? DEFAULT_PULL_DEADLINE_BUFFER_CAP_SECONDS;
  if (!Number.isSafeInteger(cap) || cap < 0) {
    throw new XochiIntentMismatchError(`pull deadline cap ${cap} is not a whole number of seconds`);
  }
  if (deadline! - expiresAt! > BigInt(cap)) {
    refuse(
      "pull_deadline_too_far",
      `the Permit2 deadline is ${deadline! - expiresAt!} s past the quote expiry, over the ${cap} s cap`,
    );
  }
  const pullRecord = signedPullRecord(quote);
  if (pullRecord === undefined) {
    refuse("pull_nonce_reused", "the Permit2 nonce, deadline or signed wallet is malformed");
  }
  // Live until its Permit2 deadline (Permit2 accepts at the deadline itself); a lapsed one
  // can never be spent, and the venue reissues its nonce.
  const earlier = opts.signedPullNonces?.get(pullRecord.key);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (earlier !== undefined && now <= earlier) {
    refuse(
      "pull_nonce_reused",
      `Permit2 nonce ${message.nonce} was already signed by this wallet and stays spendable ` +
        `until ${earlier}`,
    );
  }
  return {
    executionOrder: executionOrder as ExecutionOrder,
    minSaleProceeds,
    pull: pullRecord,
  };
}

/**
 * `proceeds_token_unlisted` unless `min_sale_proceeds.asset_id` is on the caller's list for
 * its chain; `min_proceeds_invalid` unless its served `decimals` are the listed token's, so a
 * display of the floor cannot be scaled by a served value.
 */
export function assertProceedsTokenListed(
  proceeds: MinSaleProceeds,
  proceedsTokens: ProceedsTokenPins | undefined,
): void {
  const listed = proceedsTokens?.[proceeds.chain_id];
  const token = Array.isArray(listed)
    ? listed.find(
        (t) =>
          typeof t?.address === "string" &&
          EVM_ADDRESS.test(t.address) &&
          sameAddressish(t.address, proceeds.asset_id),
      )
    : undefined;
  if (token === undefined) {
    refuse(
      "proceeds_token_unlisted",
      `proceeds token ${proceeds.asset_id} is not on the accepted list for origin chain ` +
        `${proceeds.chain_id}`,
    );
  }
  if (token.decimals !== proceeds.decimals) {
    refuse(
      "min_proceeds_invalid",
      `min_sale_proceeds.decimals ${proceeds.decimals} is not ${token.decimals}, the decimals ` +
        `of ${proceeds.asset_id}`,
    );
  }
}

/**
 * Recomputes the `atomic_sale` orderId from signed and pinned values and holds the Permit2
 * witness to it. `seller` MUST be the caller's pin (the return of
 * `assertLongTailPermit2Seller`), never a served value. Refusals: `min_proceeds_invalid`,
 * `atomic_sale_terms_invalid` (terms the contract would refuse, or that disagree with the
 * signed intent), `order_id_mismatch` (terms are sane but are not what the taker would sign).
 */
export function assertAtomicSaleOrderId(
  quote: Record<string, any>,
  seller: string,
): VerifiedAtomicSale {
  return atomicSaleOrderId(quote, seller, assertMinSaleProceeds(quote));
}

function atomicSaleOrderId(
  quote: Record<string, any>,
  seller: string,
  proceeds: MinSaleProceeds,
): VerifiedAtomicSale {
  const m = signedIntent(quote);
  const chainId = proceeds.chain_id;
  const pull = record(quote.pull_authorization);
  const message = record(pull?.message) ?? {};
  if (!EVM_ADDRESS.test(seller) || /^0x0{40}$/i.test(seller)) {
    refuse("atomic_sale_terms_invalid", `seller ${JSON.stringify(seller)} is not a pinned address`);
  }
  const domainChain = record(pull?.domain)?.chainId;
  if (domainChain !== undefined && uintSpelling(domainChain) !== BigInt(chainId)) {
    refuse("atomic_sale_terms_invalid", "the Permit2 domain chain is not the signed origin chain");
  }
  const tokenIn = record(message.permitted)?.token;
  if (typeof tokenIn === "string" && sameAddressish(tokenIn, proceeds.asset_id)) {
    refuse("atomic_sale_terms_invalid", "the proceeds token is the token sold");
  }
  const intentId = m.intentId;
  if (typeof intentId !== "string" || intentId === "") {
    refuse("atomic_sale_terms_invalid", "the signed intent names no intentId");
  }
  if (quote.intent_id !== undefined && quote.intent_id !== intentId) {
    refuse("atomic_sale_terms_invalid", "the quote's intent_id is not the signed intentId");
  }

  let recipient = ZERO_ADDRESS;
  let payout = 0n;
  const sameChain = uintSpelling(m.toChainId) === BigInt(chainId);
  if (sameChain && m.settlementPreference === "public") {
    const signedRecipient =
      typeof m.recipient === "string" && m.recipient !== "" ? m.recipient : m.wallet;
    if (typeof signedRecipient !== "string" || !EVM_ADDRESS.test(signedRecipient)) {
      refuse("atomic_sale_terms_invalid", "the signed recipient is not an EVM address");
    }
    if (/^0x0{40}$/i.test(signedRecipient)) {
      refuse("atomic_sale_terms_invalid", "the signed recipient is the zero address");
    }
    // The in-sale payout is paid in tokenOut: it must be the destination token itself, or
    // G (destination units) would be paid in another token.
    if (typeof m.toToken !== "string" || !sameAddressish(m.toToken, proceeds.asset_id)) {
      refuse(
        "atomic_sale_terms_invalid",
        `a same-chain sale's proceeds token ${proceeds.asset_id} is not the signed toToken`,
      );
    }
    const g = uintSpelling(m.toAmount);
    if (g === undefined || g === 0n) {
      refuse("atomic_sale_terms_invalid", "the signed toAmount is not a positive payout");
    }
    if (g! > BigInt(proceeds.amount)) {
      refuse(
        "atomic_sale_terms_invalid",
        `the payout ${g} exceeds the sale's minimum proceeds ${proceeds.amount}`,
      );
    }
    recipient = signedRecipient;
    payout = g!;
  }

  const served = record(message.witness)?.orderId;
  if (typeof served !== "string" || !BYTES32.test(served)) {
    refuse(
      "order_id_mismatch",
      `the Permit2 witness orderId ${JSON.stringify(served)} is not bytes32`,
    );
  }
  const orderId = computeAtomicSaleOrderId({
    chainId,
    seller,
    intentId,
    tokenOut: proceeds.asset_id,
    minOut: proceeds.amount,
    recipient,
    payout,
  });
  if (served.toLowerCase() !== orderId.toLowerCase()) {
    refuse(
      "order_id_mismatch",
      `the Permit2 witness orderId ${served} is not the sale of your whole amount for at least ` +
        `${proceeds.amount} of ${proceeds.asset_id}, paying ${payout} to ${recipient} ` +
        `(recomputed ${orderId})`,
    );
  }
  return {
    orderId,
    seller,
    tokenOut: proceeds.asset_id,
    minOut: proceeds.amount,
    recipient,
    payout: payout.toString(),
  };
}

function rescaleDown(units: bigint, from: number, to: number): bigint {
  return to >= from ? units * 10n ** BigInt(to - from) : units / 10n ** BigInt(from - to);
}

function registryEntry(
  registry: TokenRegistry,
  chainId: number,
  address: unknown,
): RegistryToken | undefined {
  if (typeof address !== "string" || address === "") return undefined;
  const entry = registry(chainId, address);
  return entry !== undefined &&
    typeof entry.symbol === "string" &&
    entry.symbol !== "" &&
    Number.isInteger(entry.decimals) &&
    entry.decimals >= 0 &&
    entry.decimals <= 255
    ? entry
    : undefined;
}

/**
 * The venue sells for the destination's own symbol and sizes the payout from the sale's
 * guaranteed output less fees, rounding down (SPEC §2.3), so an honest quote's floor always
 * covers its payout. Refuses `proceeds_symbol_mismatch` unless the proceeds token's registry
 * symbol on the origin chain is the signed `toToken`'s on the signed `toChainId` (either one
 * unregistered, or no registry, refuses), and `proceeds_below_payout` unless
 * `min_sale_proceeds.amount`, rescaled from `proceeds.decimals` to the destination's registry
 * decimals and rounded down, is at least the signed `toAmount`. `proceeds` must have passed
 * {@link assertProceedsTokenListed}.
 */
export function assertProceedsCoverPayout(
  quote: Record<string, any>,
  proceeds: MinSaleProceeds,
  tokenRegistry: TokenRegistry | undefined,
): VerifiedProceedsFloor {
  const m = signedIntent(quote);
  if (typeof tokenRegistry !== "function") {
    refuse("proceeds_symbol_mismatch", "no token registry to name the proceeds token by");
  }
  const toChain = uintSpelling(m.toChainId);
  if (toChain === undefined || toChain <= 0n || toChain > BigInt(Number.MAX_SAFE_INTEGER)) {
    refuse("route_mismatch", `signed toChainId ${JSON.stringify(m.toChainId)} is not a chain id`);
  }
  const out = registryEntry(tokenRegistry, proceeds.chain_id, proceeds.asset_id);
  const dest = registryEntry(tokenRegistry, Number(toChain), m.toToken);
  if (out === undefined || dest === undefined || out.symbol !== dest.symbol) {
    refuse(
      "proceeds_symbol_mismatch",
      `proceeds token ${proceeds.asset_id} (${out?.symbol ?? "unregistered"}) on chain ` +
        `${proceeds.chain_id} is not the signed toToken ${JSON.stringify(m.toToken)} ` +
        `(${dest?.symbol ?? "unregistered"}) on chain ${toChain}`,
    );
  }
  const g = uintSpelling(m.toAmount);
  if (g === undefined || g <= 0n) {
    refuse("proceeds_below_payout", "the signed toAmount is not a positive payout");
  }
  const floor = rescaleDown(BigInt(proceeds.amount), proceeds.decimals, dest.decimals);
  if (floor < g) {
    refuse(
      "proceeds_below_payout",
      `the sale's minimum proceeds ${proceeds.amount} ${out.symbol} (${floor} in destination ` +
        `units) is below the signed payout ${g}`,
    );
  }
  return {
    symbol: out.symbol,
    payout: g.toString(),
    payoutDecimals: dest.decimals,
    minOutInPayoutUnits: floor.toString(),
  };
}

/**
 * Every client check of a firm long-tail quote (module header). Call it before the intent
 * signature and again before the pull prompt; a throw is a refusal.
 */
export function assertLongTailFirmQuote(
  quote: Record<string, any>,
  opts: LongTailQuoteOptions,
): VerifiedLongTailQuote {
  // Terms first, so a malformed pull refuses with its own code before the seller binding.
  const { executionOrder, minSaleProceeds, pull } = assertLongTailQuoteTerms(quote, opts);
  const seller = assertLongTailPermit2Seller(quote, opts.sellerPins, opts.now);
  assertProceedsTokenListed(minSaleProceeds, opts.proceedsTokens);
  const atomicSale =
    executionOrder === "atomic_sale"
      ? atomicSaleOrderId(quote, seller, minSaleProceeds)
      : undefined;
  const proceedsFloor = assertProceedsCoverPayout(quote, minSaleProceeds, opts.tokenRegistry);
  const verified = { seller, executionOrder, minSaleProceeds, proceedsFloor, pull };
  return atomicSale === undefined ? verified : { ...verified, atomicSale };
}
