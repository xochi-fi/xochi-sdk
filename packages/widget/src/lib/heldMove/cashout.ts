/**
 * A held address `P''` selling its USDC on Peer, and taking the unsold part back (item 719):
 * the same prepare, verify, sign and submit as a held move, with other calls.
 *
 * `P''` is the depositor, so an unsold sale returns only to it. Every call is rebuilt here
 * from the terms the screen shows and compared byte for byte: the approve to the pinned
 * paymaster for exactly `feeCap`, the approve to Peer's escrow for exactly the amount sold,
 * and `createDeposit` with one payout hash, app, currency and minimum rate, the pinned price
 * feed or none, no deposit delegate and no attribution suffix (a referral code would publicly mark the sale as ours).
 */

import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import type { Eip7702AuthorizationRequest, StealthKeys } from "@xochi/signer";
import { feedConfig, type RateFeed } from "../../ramp/peer/oracle.js";
import type { HeldPayment } from "../restealth.js";
import type { CashoutTerms, WithdrawTerms } from "./capabilities.js";
import type { HeldAnswer } from "./client.js";
import { submitSigned, type HeldDeps, type SendOutcome } from "./flow.js";
import { heldPrivateKey } from "./keys.js";
import { signChallenge } from "./proof.js";
import { verifyHeldOp, type HeldCall, type HeldMoveCheck } from "./verify.js";
import type { HeldCashoutRequest, HeldCode, HeldPrepared } from "./wire.js";

export const CASHOUT_CHAIN = 8453;

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

/** Peer sells Base USDC only. */
export const isBaseUsdc = ({ chainId, token }: Pick<HeldPayment, "chainId" | "token">) =>
  chainId === CASHOUT_CHAIN && token.toLowerCase() === USDC;

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

const shareOf = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;

/**
 * What a cash-out of a whole payment sells. The amount is named before the fee is known, so
 * the most opening may cost and the reserve stay behind; Send still moves what is left. The
 * reserve pays for a Withdraw when buyers hold the whole sale and it returns nothing.
 */
export const sellable = (
  balance: bigint,
  terms: Pick<CashoutTerms, "maxFeeBps" | "openMaxFee" | "reserve">,
): bigint =>
  max(balance - min(shareOf(balance, terms.maxFeeBps), terms.openMaxFee) - terms.reserve, 0n);

/** The most a Withdraw returning `returnable` may cost. */
export const withdrawFeeMax = (returnable: bigint, terms: WithdrawTerms): bigint =>
  min(max(shareOf(returnable, terms.maxFeeBps), max(terms.feeFloor, terms.reserve)), terms.maxFee);

/**
 * One buyer's smallest and largest part. Riddler takes no smaller part than `minAmount`, nor
 * one that lets more than `maxParts` buyers hold parts of the sale at once.
 */
export function intentRange(
  amount: bigint,
  live: { min: bigint; max: bigint },
  { minAmount, maxParts }: Pick<CashoutTerms, "minAmount" | "maxParts">,
) {
  const parts = BigInt(maxParts);
  const least = max(max(live.min, minAmount), (amount + parts - 1n) / parts);
  return { intentMin: least, intentMax: max(live.max, least) };
}

const ESCROW_ABI = parseAbi([
  "struct Range { uint256 min; uint256 max; }",
  "struct MethodData { address intentGatingService; bytes32 payeeDetails; bytes data; }",
  "struct Oracle { address adapter; bytes adapterConfig; int16 spreadBps; uint32 maxStaleness; }",
  "struct Currency { bytes32 code; uint256 minConversionRate; Oracle oracleRateConfig; }",
  "struct Deposit { address token; uint256 amount; Range intentAmountRange; bytes32[] paymentMethods; MethodData[] paymentMethodData; Currency[][] currencies; address delegate; address intentGuardian; bool retainOnEmpty; }",
  "function createDeposit(Deposit params)",
  "function withdrawDeposit(uint256 depositId)",
]);

/** A sale at the live rate: the escrow asks the feed when each buyer comes. */
export interface MarketRate extends RateFeed {
  adapter: Address;
  spreadBps: number;
  /** No new buyer can come while the feed's answer is older, in seconds. */
  maxStaleness: number;
}

/** A sale as shown and signed. Escrow, gating service, guardian, adapter and feed are pins. */
export interface SaleTerms {
  escrow: Address;
  paymentMethod: Hex;
  payeeDetails: Hex;
  gatingService: Address;
  currency: Hex;
  amount: bigint;
  /** Fiat per USDC, 18 decimals: the escrow lets no buyer pay less. */
  minConversionRate: bigint;
  intentMin: bigint;
  intentMax: bigint;
  intentGuardian: Address;
  /** Absent for a fixed rate, `minConversionRate`; else that is the least a buyer pays. */
  market?: MarketRate;
}

export type CashoutAction =
  /**
   * `reserve`: what must stay beside the fee. `block`: Base's height before the prepare; the
   * sale can only open after it.
   */
  | { kind: "open"; terms: SaleTerms; reserve: bigint; balance: bigint; block: bigint }
  /** `feeMax`: `withdrawFeeMax` of what the chain says no buyer holds. */
  | { kind: "withdraw"; escrow: Address; depositId: bigint; feeMax: bigint };

export interface CashoutQuote {
  row: HeldPayment;
  action: CashoutAction;
  prepared: HeldPrepared;
}

export type CashoutQuoteResult =
  | { ok: true; quote: CashoutQuote }
  | { ok: false; refusal: HeldCode | null; offline: boolean };

type CashoutDeps = Pick<
  HeldDeps,
  "client" | "balance" | "blockNumber" | "trustedDelegates" | "paymasters" | "now" | "sleep"
>;

const call = (target: string, data: Hex): HeldCall => ({ target, value: 0n, data });

const approve = (token: string, spender: string, amount: bigint) =>
  call(
    token,
    encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [spender.toLowerCase() as Address, amount],
    }),
  );

/** `createDeposit` selling `terms.amount` of `token`. */
export const createDepositData = (token: string, terms: SaleTerms): Hex =>
  encodeFunctionData({
    abi: ESCROW_ABI,
    functionName: "createDeposit",
    args: [
      {
        token: token.toLowerCase() as Address,
        amount: terms.amount,
        intentAmountRange: {
          min: terms.intentMin,
          max: min(terms.intentMax, terms.amount),
        },
        paymentMethods: [terms.paymentMethod],
        paymentMethodData: [
          {
            intentGatingService: terms.gatingService,
            payeeDetails: terms.payeeDetails,
            data: "0x",
          },
        ],
        currencies: [
          [
            {
              code: terms.currency,
              minConversionRate: terms.minConversionRate,
              oracleRateConfig: terms.market
                ? {
                    adapter: terms.market.adapter,
                    adapterConfig: feedConfig(terms.market),
                    spreadBps: terms.market.spreadBps,
                    maxStaleness: terms.market.maxStaleness,
                  }
                : { adapter: zeroAddress, adapterConfig: "0x", spreadBps: 0, maxStaleness: 0 },
            },
          ],
        ],
        delegate: zeroAddress,
        intentGuardian: terms.intentGuardian,
        retainOnEmpty: false,
      },
    ],
  });

export function cashoutCalls(
  token: string,
  action: CashoutAction,
  prepared: Pick<HeldPrepared, "feeCap">,
  paymaster: string,
): HeldCall[] {
  const fee = approve(token, paymaster, prepared.feeCap);
  if (action.kind === "withdraw")
    return [
      fee,
      call(
        action.escrow,
        encodeFunctionData({
          abi: ESCROW_ABI,
          functionName: "withdrawDeposit",
          args: [action.depositId],
        }),
      ),
    ];
  return [
    fee,
    approve(token, action.terms.escrow, action.terms.amount),
    call(action.terms.escrow, createDepositData(token, action.terms)),
  ];
}

function amountsHold(
  action: CashoutAction,
  { mode, amountOut, feeCap, validUntil }: HeldPrepared,
): boolean {
  if (mode !== "self_pay" || feeCap <= 0n) return false;
  // `withdrawDeposit` names no amount, and a buyer can take a part while it is quoted: only
  // its fee is held to what was read here.
  if (action.kind === "withdraw") return feeCap <= action.feeMax;
  const { amount, intentMin } = action.terms;
  return (
    // Without an end, nothing could ever prove that an unanswered open will not land.
    typeof validUntil === "number" &&
    amountOut === amount &&
    amount >= intentMin &&
    amount + feeCap + action.reserve <= action.balance
  );
}

type Pins = Pick<HeldDeps, "trustedDelegates" | "paymasters">;

export function verifyCashout({ row, action, prepared }: CashoutQuote, pins: Pins): HeldMoveCheck {
  if (!amountsHold(action, prepared)) return { ok: false, reason: "amounts do not add up" };
  return verifyHeldOp(
    prepared,
    {
      chainId: CASHOUT_CHAIN,
      heldAddress: row.address,
      trustedDelegates: pins.trustedDelegates(CASHOUT_CHAIN),
      paymasters: pins.paymasters(CASHOUT_CHAIN),
    },
    (paymaster) => cashoutCalls(row.token, action, prepared, paymaster),
  );
}

const MARKET_MODE = 1;

/** What the ownership proof binds of the action: the deposit, or a hash of every sale term. */
function details(action: CashoutAction): string {
  if (action.kind === "withdraw") return `${action.escrow.toLowerCase()}:${action.depositId}`;
  const { terms } = action;
  const { market } = terms;
  const sale = encodeAbiParameters(
    [
      { type: "address" },
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "address" },
      { type: "bytes32" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "address" },
    ],
    [
      terms.escrow,
      terms.paymentMethod,
      terms.payeeDetails,
      terms.gatingService,
      terms.currency,
      terms.amount,
      terms.minConversionRate,
      terms.intentMin,
      terms.intentMax,
      terms.intentGuardian,
    ],
  );
  if (!market) return keccak256(sale);
  // Every value is static, so the two encodings joined are the encoding of all sixteen.
  const live = encodeAbiParameters(
    [
      { type: "uint8" },
      { type: "int16" },
      { type: "uint32" },
      { type: "address" },
      { type: "address" },
      { type: "bool" },
    ],
    [
      MARKET_MODE,
      market.spreadBps,
      market.maxStaleness,
      market.adapter,
      market.feed,
      market.invert,
    ],
  );
  return keccak256(concat([sale, live]));
}

export const cashoutChallenge = (row: HeldPayment, action: CashoutAction, issuedAt: number) =>
  [
    action.kind === "open" && action.terms.market
      ? "xochi-held-cashout-v2"
      : "xochi-held-cashout-v1",
    String(CASHOUT_CHAIN),
    row.address.toLowerCase(),
    row.token.toLowerCase(),
    action.kind,
    details(action),
    String(issuedAt),
  ].join(":");

function requestBody(action: CashoutAction) {
  if (action.kind === "withdraw")
    return {
      action: "withdraw" as const,
      escrow: action.escrow.toLowerCase(),
      depositId: action.depositId.toString(),
    };
  const { terms } = action;
  const { market } = terms;
  return {
    action: "open" as const,
    sale: {
      escrow: terms.escrow.toLowerCase(),
      paymentMethod: terms.paymentMethod.toLowerCase(),
      payeeDetails: terms.payeeDetails.toLowerCase(),
      gatingService: terms.gatingService.toLowerCase(),
      currency: terms.currency.toLowerCase(),
      amount: terms.amount.toString(),
      minConversionRate: terms.minConversionRate.toString(),
      intentMin: terms.intentMin.toString(),
      intentMax: terms.intentMax.toString(),
      intentGuardian: terms.intentGuardian.toLowerCase(),
      ...(market && {
        rateMode: "market" as const,
        spreadBps: market.spreadBps,
        maxStaleness: market.maxStaleness,
        oracleAdapter: market.adapter.toLowerCase(),
        oracleFeed: market.feed.toLowerCase(),
        oracleInvert: market.invert,
      }),
    },
  };
}

/**
 * For a Withdraw soon after its open, Riddler waits about 6 s for a block that has the sale.
 * `deposit_not_found` is then final. A 503 `temporarily_unavailable` gives the proof back and
 * takes it again; each try spends one of the caller's few requests, so there are not many.
 */
const WITHDRAW_TRIES = 3;
const LONGEST_WAIT = 10;

const failed = (offline = false): CashoutQuoteResult => ({ ok: false, refusal: null, offline });

/**
 * `feeMaxNow` reads a Withdraw's `feeMax` again: Riddler's limits follow its price of USDC,
 * so a fee a hair over the last one read may be within them now.
 */
export async function quoteCashout(
  row: HeldPayment,
  wanted:
    | { kind: "open"; terms: SaleTerms; reserve: bigint }
    | Extract<CashoutAction, { kind: "withdraw" }>,
  keys: StealthKeys,
  deps: CashoutDeps,
  feeMaxNow?: () => Promise<bigint>,
): Promise<CashoutQuoteResult> {
  if (!isBaseUsdc(row)) return failed();
  let answer: HeldAnswer<HeldPrepared>;
  let action: CashoutAction;
  try {
    const key = heldPrivateKey(keys, row);
    if (wanted.kind === "open") {
      const [balance, block] = await Promise.all([
        deps.balance(row),
        deps.blockNumber(CASHOUT_CHAIN),
      ]);
      action = { ...wanted, balance, block };
    } else action = wanted;
    const proofIssuedAt = Math.floor(deps.now() / 1000);
    const request: HeldCashoutRequest = {
      chainId: CASHOUT_CHAIN,
      heldAddress: row.address.toLowerCase(),
      token: row.token.toLowerCase(),
      ...requestBody(action),
      ownershipProof: await signChallenge(key, cashoutChallenge(row, action, proofIssuedAt)),
      proofIssuedAt,
    };
    answer = await deps.client.prepareCashout(request);
    for (let tries = 1; wanted.kind === "withdraw" && tries < WITHDRAW_TRIES; tries++) {
      if (answer.ok || answer.refusal !== "temporarily_unavailable") break;
      const wait = answer.retryAfter;
      if (wait === undefined || wait > LONGEST_WAIT) break;
      await deps.sleep(wait * 1000);
      answer = await deps.client.prepareCashout(request);
    }
  } catch {
    return failed();
  }
  if (!answer.ok) {
    if (answer.refusal === null) return failed(answer.offline);
    // The amount left room for the reserve and the served fee limit: it is the fee that grew.
    // A Withdraw over its ceiling is a `move_too_costly`: gas may fall, so it can be tried later.
    const fee =
      (answer.refusal === "sale_invalid" && answer.field === "amount") ||
      (wanted.kind === "withdraw" && answer.refusal === "move_too_costly");
    return { ok: false, refusal: fee ? "fee_too_high" : answer.refusal, offline: false };
  }
  const { feeCap } = answer.data;
  if (action.kind === "withdraw" && feeCap > action.feeMax && feeMaxNow)
    action = { ...action, feeMax: await feeMaxNow().catch(() => 0n) };
  const room =
    action.kind === "withdraw"
      ? action.feeMax
      : action.balance - action.terms.amount - action.reserve;
  if (feeCap > room) return { ok: false, refusal: "fee_too_high", offline: false };
  const quote = { row, action, prepared: answer.data };
  return verifyCashout(quote, deps).ok ? { ok: true, quote } : failed();
}

/**
 * Checks the whole op again, then signs exactly it with the held key and sends it.
 *
 * A 410 says nothing about whether the op was sent, unless it says `sent: false`: an open has
 * then failed, and a fresh one is safe. Otherwise a second open could be a second sale, so an
 * open stays pending until the chain settles it (`saleSettled`). A second Withdraw is
 * harmless, and a buyer coming or leaving is enough for its 410: it is `expired`, for the
 * caller to prepare and sign again.
 */
export async function sendCashout(
  quote: CashoutQuote,
  keys: StealthKeys,
  deps: CashoutDeps,
): Promise<SendOutcome> {
  const check = verifyCashout(quote, deps);
  if (!check.ok) return { status: "failed" };
  let key: Hex;
  try {
    key = heldPrivateKey(keys, quote.row);
  } catch {
    return { status: "failed" };
  }
  const authorization: Eip7702AuthorizationRequest | null = check.authorization;
  const { action } = quote;
  return submitSigned(quote.prepared, authorization, key, deps, undefined, {
    onExpired: (unsent) => ({
      status: action.kind === "withdraw" ? "expired" : unsent ? "failed" : "pending",
    }),
    ...(action.kind === "open" &&
      action.terms.market && { onUnavailable: { status: "rate_paused" } }),
  });
}
