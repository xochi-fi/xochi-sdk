/**
 * SettlementRegistryClient -- XIP-1 typed viem wrapper for the SettlementRegistry contract.
 *
 * Follows the same pattern as ERC8262Oracle: constructor takes address + clients,
 * methods map to contract functions with typed inputs/outputs.
 */

import {
  BaseError,
  isAddressEqual,
  parseEventLogs,
  zeroAddress,
  zeroHash,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { writeContract } from "viem/actions";
import type { ConfiguredWalletClient, ERC8262Oracle } from "./oracle.js";
import { withDecodedErrors } from "./errors.js";
import { MAX_SUB_TRADES, type SubTrade } from "./split.js";

export interface Settlement {
  tradeId: Hex;
  subject: Address;
  jurisdictionId: number;
  subTradeCount: number;
  settledCount: number;
  createdAt: bigint;
  /**
   * Records and `finalizeTrade` revert once `block.timestamp > expiresAt`.
   * `createdAt + 7 days` at registration; on an ERC-8262 main registry
   * `markBlocked` can move it later, up to `createdAt + 90 days`
   * (`MAX_TRADE_LIFETIME_SECONDS`), so read it rather than assume a maximum.
   */
  expiresAt: bigint;
  /** True only after `finalizeTrade` succeeds. */
  finalized: boolean;
  /**
   * True after `expireTrade`; an expired trade is never `finalized`. On an
   * ERC-8262 main registry it can still be abandoned (`abandoned` may then
   * also be true).
   */
  expired: boolean;
  /**
   * ERC-8262 main registry only (`SETTLEMENT_REGISTRY_TARGET_ABI`); `undefined`
   * on a registry without it, such as the published testnet deployments.
   * Block time of the latest `recordSubSettlement` (0 before any).
   */
  lastSettledAt?: bigint;
  /** ERC-8262 main only: the jurisdiction's reporting threshold, copied at `registerTrade`. */
  reportingThreshold?: bigint;
  /** ERC-8262 main only: true after `abandonTrade`; such a trade is never `finalized`. */
  abandoned?: boolean;
}

export interface SubSettlement {
  index: number;
  proofHash: Hex;
  settledAt: bigint;
}

/** `SettlementRegistryClient.legStatus`: a split trade's recorded legs at one block. */
export interface LegStatus {
  settlement: Settlement;
  /** Block time the status was read at. */
  readAt: bigint;
  /** Recorded legs, in index order. */
  recorded: SubSettlement[];
  /** Recorded legs whose attestation was revoked (`isAttestationRevoked`). */
  revoked: SubSettlement[];
  /** Every leg is recorded. */
  complete: boolean;
  /** Past `expiresAt` at the block read, or `expireTrade` was called. */
  expired: boolean;
  /** Closed by `abandonTrade` (ERC-8262 main registry; always false on one without it). */
  abandoned: boolean;
  /**
   * Complete, none revoked, not expired, neither finalized nor abandoned, and
   * (ERC-8262 main registry) no XIP-1 L7 cause holds.
   */
  readyToFinalize: boolean;
  /**
   * ERC-8262 main registry only (`undefined` on one without it): the live
   * XIP-1 L7 cause (`UNPROVABLE_CAUSE`), 0 if none. While it is non-zero,
   * `recordSubSettlement` reverts `TradeUnprovable` and the trade cannot
   * finalize: submit no further leg's value, and call `markBlocked`
   * (`markBlockedDue`). It does not by itself mean the abandon is open.
   */
  unprovableCause?: number;
  /**
   * The registry's `canAbandon`: `abandonTrade(tradeId)` closes the trade now,
   * without a proof and unflagged (XIP-1 L7). False on a registry without it,
   * where the trade can only lapse (`expireTrade` after `expiresAt`).
   */
  canAbandonWithoutProof: boolean;
  /** The cause `abandonTrade` would report (`canAbandon`), 0 when it is closed. */
  abandonCause: number;
  /**
   * The keeper duty is due now: call `markBlocked(tradeId)`. Before
   * `expiresAt`, whenever an L7 cause holds (each mark also restarts the
   * observation after any Oracle or router resume, and extends `expiresAt`);
   * after it, to seal an open cause 2 or 3 abandon at the first block past
   * `expiresAt`, before any resume closes it for good. Always false on a
   * registry without `markBlocked`.
   */
  markBlockedDue: boolean;
}

const SETTLEMENT_COMPONENTS = [
  { name: "tradeId", type: "bytes32" },
  { name: "subject", type: "address" },
  { name: "jurisdictionId", type: "uint8" },
  { name: "subTradeCount", type: "uint8" },
  { name: "settledCount", type: "uint8" },
  { name: "createdAt", type: "uint256" },
  { name: "expiresAt", type: "uint256" },
  { name: "finalized", type: "bool" },
  { name: "expired", type: "bool" },
] as const;

const SUB_SETTLEMENT_COMPONENTS = [
  { name: "index", type: "uint8" },
  { name: "proofHash", type: "bytes32" },
  { name: "settledAt", type: "uint256" },
] as const;

export const SETTLEMENT_REGISTRY_ABI = [
  {
    type: "function",
    name: "registerTrade",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "jurisdictionId", type: "uint8" },
      { name: "subTradeCount", type: "uint8" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "recordSubSettlement",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "index", type: "uint8" },
      { name: "proofHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "finalizeTrade",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "patternProofHash", type: "bytes32" },
      { name: "patternPublicInputs", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "expireTrade",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "getSettlement",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [
      {
        name: "settlement",
        type: "tuple",
        components: SETTLEMENT_COMPONENTS,
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getSubSettlements",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [
      {
        name: "subSettlements",
        type: "tuple[]",
        components: SUB_SETTLEMENT_COMPONENTS,
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "oracle",
    inputs: [],
    outputs: [{ name: "oracle", type: "address" }],
    stateMutability: "view",
  },
  // H-1: opaque declarative binding between PATTERN proofs and a trade's sub-settlements.
  {
    type: "function",
    name: "computeSettlementRoot",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [{ name: "root", type: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isPatternProofUsed",
    inputs: [{ name: "patternProofHash", type: "bytes32" }],
    outputs: [{ name: "used", type: "bool" }],
    stateMutability: "view",
  },
  // Events
  {
    type: "event",
    name: "TradeRegistered",
    inputs: [
      { name: "tradeId", type: "bytes32", indexed: true },
      { name: "subject", type: "address", indexed: true },
      { name: "jurisdictionId", type: "uint8", indexed: true },
      { name: "subTradeCount", type: "uint8", indexed: false },
    ],
  },
  {
    type: "event",
    name: "SubSettlementRecorded",
    inputs: [
      { name: "tradeId", type: "bytes32", indexed: true },
      { name: "index", type: "uint8", indexed: true },
      { name: "proofHash", type: "bytes32", indexed: true },
    ],
  },
  {
    type: "event",
    name: "TradeFinalized",
    inputs: [
      { name: "tradeId", type: "bytes32", indexed: true },
      { name: "timestamp", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "TradeExpired",
    inputs: [
      { name: "tradeId", type: "bytes32", indexed: true },
      { name: "timestamp", type: "uint256", indexed: false },
    ],
  },
  // Errors
  { type: "error", name: "TradeAlreadyExists", inputs: [{ name: "tradeId", type: "bytes32" }] },
  { type: "error", name: "TradeNotFound", inputs: [{ name: "tradeId", type: "bytes32" }] },
  {
    type: "error",
    name: "SubTradeIndexOutOfBounds",
    inputs: [
      { name: "index", type: "uint8" },
      { name: "subTradeCount", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "SubTradeAlreadySettled",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "index", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "NotTradeSubject",
    inputs: [
      { name: "caller", type: "address" },
      { name: "subject", type: "address" },
    ],
  },
  { type: "error", name: "TradeAlreadyFinalized", inputs: [{ name: "tradeId", type: "bytes32" }] },
  {
    type: "error",
    name: "TradeNotComplete",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "settledCount", type: "uint8" },
      { name: "subTradeCount", type: "uint8" },
    ],
  },
  { type: "error", name: "AttestationNotFound", inputs: [{ name: "proofHash", type: "bytes32" }] },
  {
    type: "error",
    name: "AttestationExpired",
    inputs: [
      { name: "proofHash", type: "bytes32" },
      { name: "expiresAt", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "AttestationPredatesTrade",
    inputs: [
      { name: "proofHash", type: "bytes32" },
      { name: "attestedAt", type: "uint256" },
      { name: "tradeCreatedAt", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "PatternProofPredatesTrade",
    inputs: [
      { name: "proofHash", type: "bytes32" },
      { name: "proofTimestamp", type: "uint256" },
      { name: "tradeCreatedAt", type: "uint256" },
    ],
  },
  { type: "error", name: "AttestationRevoked", inputs: [{ name: "proofHash", type: "bytes32" }] },
  {
    type: "error",
    name: "DuplicateSubSettlementProof",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "proofHash", type: "bytes32" },
    ],
  },
  {
    type: "error",
    name: "SubjectMismatch",
    inputs: [
      { name: "expected", type: "address" },
      { name: "actual", type: "address" },
    ],
  },
  {
    type: "error",
    name: "JurisdictionMismatch",
    inputs: [
      { name: "expected", type: "uint8" },
      { name: "actual", type: "uint8" },
    ],
  },
  { type: "error", name: "TradeExpiredError", inputs: [{ name: "tradeId", type: "bytes32" }] },
  { type: "error", name: "TradeNotExpired", inputs: [{ name: "tradeId", type: "bytes32" }] },
  { type: "error", name: "PatternProofRequired", inputs: [{ name: "tradeId", type: "bytes32" }] },
  { type: "error", name: "InvalidSubTradeCount", inputs: [{ name: "count", type: "uint8" }] },
  // H-2: caller-supplied public inputs must hash to attestation.publicInputsHash
  {
    type: "error",
    name: "PatternPublicInputsMismatch",
    inputs: [
      { name: "expected", type: "bytes32" },
      { name: "actual", type: "bytes32" },
    ],
  },
  // H-2: pattern analysis_type must equal STRUCTURING (1) for trade finalization
  {
    type: "error",
    name: "PatternAnalysisTypeMismatch",
    inputs: [
      { name: "expected", type: "uint256" },
      { name: "actual", type: "uint256" },
    ],
  },
  // H-1: pattern.settlement_root must equal computeSettlementRoot(tradeId)
  {
    type: "error",
    name: "SettlementRootMismatch",
    inputs: [
      { name: "expected", type: "bytes32" },
      { name: "actual", type: "bytes32" },
    ],
  },
  // recordSubSettlement: the referenced attestation must be a compliance-type
  // proof (0x01, 0x07, 0x09).
  {
    type: "error",
    name: "NonComplianceProofType",
    inputs: [
      { name: "proofHash", type: "bytes32" },
      { name: "proofType", type: "uint8" },
    ],
  },
  // finalizeTrade: a PATTERN proof finalizes at most one trade.
  {
    type: "error",
    name: "PatternProofAlreadyUsed",
    inputs: [{ name: "patternProofHash", type: "bytes32" }],
  },
  { type: "error", name: "ZeroAddress", inputs: [] },
] as const;

/**
 * ERC-8262 main at `78eab2c` (#73 `b988755`, the XIP-1 target registry, plus
 * #76): the entries the pinned registry lacks or changed, kept apart from
 * `SETTLEMENT_REGISTRY_ABI`, which matches the deployed registry entry for
 * entry (`test/abi-drift.test.ts`). `test/abi-target-drift.test.ts` holds this
 * list to main's forge artifact: every entry here exists there unchanged, and
 * every entry there is here or unchanged in `SETTLEMENT_REGISTRY_ABI`.
 *
 * - `registerTrade` returning the derived trade id (same selector; the client
 *   reads the id from `TradeRegistered`, which both registries emit).
 * - `getSettlement` with the three fields #73 appends to `Settlement`
 *   (`lastSettledAt`, `reportingThreshold`, `abandoned`); the tuple keeps its
 *   prefix, so `SETTLEMENT_REGISTRY_ABI`'s nine-field read still decodes it.
 * - XIP-1 L7: `abandonTrade` (close a trade governance blocks from closing,
 *   without a proof), `markBlocked` (record or seal a block; keeper duty),
 *   `canAbandon`, `unprovableCause`, `legProofTrade`, `computeTradeId`, and the
 *   `TradeAbandonedUnprovable` and `TradeMarkedBlocked` events.
 * - The errors the target adds, so `withDecodedErrors` names them.
 *   `PatternProofPredatesTrade` is gone there (`PatternProofPredatesLastLeg`
 *   replaces it); the pinned registry still has it.
 */
export const SETTLEMENT_REGISTRY_TARGET_ABI = [
  {
    type: "function",
    name: "registerTrade",
    inputs: [
      { name: "tradeRef", type: "bytes32" },
      { name: "jurisdictionId", type: "uint8" },
      { name: "subTradeCount", type: "uint8" },
    ],
    outputs: [{ name: "tradeId", type: "bytes32" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "getSettlement",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [
      {
        name: "settlement",
        type: "tuple",
        components: [
          ...SETTLEMENT_COMPONENTS,
          { name: "lastSettledAt", type: "uint64" },
          { name: "reportingThreshold", type: "uint64" },
          { name: "abandoned", type: "bool" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "abandonTrade",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "patternProofHash", type: "bytes32" },
      { name: "patternPublicInputs", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "markBlocked",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "canAbandon",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [
      { name: "open", type: "bool" },
      { name: "cause", type: "uint8" },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "unprovableCause",
    inputs: [{ name: "tradeId", type: "bytes32" }],
    outputs: [{ name: "cause", type: "uint8" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "legProofTrade",
    inputs: [{ name: "proofHash", type: "bytes32" }],
    outputs: [{ name: "tradeId", type: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "computeTradeId",
    inputs: [
      { name: "subject", type: "address" },
      { name: "tradeRef", type: "bytes32" },
    ],
    outputs: [{ name: "tradeId", type: "bytes32" }],
    stateMutability: "pure",
  },
  {
    type: "event",
    name: "TradeAbandonedUnprovable",
    inputs: [
      { name: "tradeId", type: "bytes32", indexed: true },
      { name: "settledCount", type: "uint8", indexed: false },
      { name: "cause", type: "uint8", indexed: false },
    ],
  },
  {
    type: "event",
    name: "TradeMarkedBlocked",
    inputs: [
      { name: "tradeId", type: "bytes32", indexed: true },
      { name: "cause", type: "uint8", indexed: false },
      { name: "blockedSince", type: "uint256", indexed: false },
      { name: "expiresAt", type: "uint256", indexed: false },
    ],
  },
  { type: "error", name: "TradeAlreadyAbandoned", inputs: [{ name: "tradeId", type: "bytes32" }] },
  { type: "error", name: "ClosingNotBlocked", inputs: [{ name: "tradeId", type: "bytes32" }] },
  {
    type: "error",
    name: "ClosingBlockedTransiently",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "cause", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "TradeUnprovable",
    inputs: [
      { name: "tradeId", type: "bytes32" },
      { name: "cause", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "UnsupportedJurisdiction",
    inputs: [{ name: "jurisdictionId", type: "uint8" }],
  },
  {
    type: "error",
    name: "PatternProofPredatesLastLeg",
    inputs: [
      { name: "proofHash", type: "bytes32" },
      { name: "proofTimestamp", type: "uint256" },
      { name: "lastSettledAt", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "PatternWindowTooShort",
    inputs: [
      { name: "proofHash", type: "bytes32" },
      { name: "timeWindow", type: "uint256" },
      { name: "requiredWindow", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "ReportingThresholdMismatch",
    inputs: [
      { name: "expected", type: "uint256" },
      { name: "actual", type: "uint256" },
    ],
  },
] as const;

/**
 * XIP-1 L7 causes, as `unprovableCause`, `canAbandon`, `TradeUnprovable`,
 * `ClosingBlockedTransiently`, `TradeMarkedBlocked` and
 * `TradeAbandonedUnprovable` report them (0: none). The registry reports the
 * lowest that holds.
 *
 * - `REVOKED_LEG`: a recorded leg's attestation is revoked. Permanent: the
 *   subject may `abandonTrade` at once, before or after `expiresAt`.
 * - `THRESHOLD_REVOKED`: the reporting threshold the trade copied is no longer
 *   registered. Permanent once the jurisdiction moved to another registered
 *   value (a completed rotation); otherwise transient, like 3.
 * - `PATTERN_REFUSED`: the Oracle refuses PATTERN proofs (Oracle or PATTERN
 *   paused, or the router cannot resolve a PATTERN verifier). Transient: it
 *   opens the abandon only once the trade is past `expiresAt` and the block
 *   `markBlocked` recorded, first seen at least a day before `expiresAt`, has
 *   held without any Oracle or router resume since (or a seal kept it open).
 */
export const UNPROVABLE_CAUSE = {
  NONE: 0,
  REVOKED_LEG: 1,
  THRESHOLD_REVOKED: 2,
  PATTERN_REFUSED: 3,
} as const;

/** `SettlementRegistry.sol` `TRADE_TTL`: a trade's initial `expiresAt - createdAt`, in seconds. */
export const TRADE_TTL_SECONDS = 604_800;

/**
 * ERC-8262 main `SettlementRegistry.MAX_TRADE_LIFETIME` (90 days, the Oracle's
 * `MAX_TIME_WINDOW`): the ceiling of `expiresAt - createdAt` once `markBlocked`
 * extends a trade. The extension passes `createdAt + 2 * TRADE_TTL` (14 days)
 * whenever a block is first seen in the last day before it, so never assume a
 * 14-day maximum: read `expiresAt` (`getSettlement`) at the block you act on.
 */
export const MAX_TRADE_LIFETIME_SECONDS = 7_776_000;

/** Every registry error either registry can revert with, for `withDecodedErrors`. */
const DECODE_ABI = [
  ...SETTLEMENT_REGISTRY_ABI,
  ...SETTLEMENT_REGISTRY_TARGET_ABI.filter((item) => item.type === "error"),
];

/** A nine-field (pinned registry) `getSettlement` result read with the target twelve-field ABI. */
function isShortSettlement(error: unknown): boolean {
  return (
    error instanceof BaseError &&
    error.walk(
      (e) =>
        (e as { name?: string }).name === "PositionOutOfBoundsError" ||
        (e as { name?: string }).name === "AbiDecodingDataSizeTooSmallError",
    ) !== null
  );
}

/**
 * Client for an ERC-8262 SettlementRegistry. The registry is opt-in per chain
 * (ERC-8262 #62): a deployment without one records `address(0)` as
 * `contracts.SettlementRegistry`, which this constructor refuses.
 */
export class SettlementRegistryClient {
  constructor(
    private address: Address,
    private publicClient: PublicClient,
    private walletClient?: ConfiguredWalletClient,
    private chain?: Chain,
  ) {
    if (address.toLowerCase() === zeroAddress) {
      const chainId = chain?.id ?? publicClient.chain?.id;
      throw new Error(
        `SettlementRegistry not deployed on chain ${chainId === undefined ? "(unknown)" : String(chainId)}`,
      );
    }
  }

  private requireWallet(): ConfiguredWalletClient {
    if (!this.walletClient) {
      throw new Error("WalletClient required for write operations");
    }
    return this.walletClient;
  }

  /**
   * Register the trade of an `ExecutionPlan` and wait for it to land, under
   * the plan's own jurisdiction (a leg proved in another one reverts
   * `JurisdictionMismatch` at `recordSubSettlement`, after its value moved).
   * A one-leg plan is not a split (the registry reverts
   * `InvalidSubTradeCount(1)`): nothing is sent and the result is `undefined`;
   * prove and submit that leg directly, without `recordSubSettlement` or a
   * pattern proof. Such a plan needs no registry, so on a chain without one
   * skip this client entirely (`plan.subTrades.length === 1`). A plan of more
   * than `MAX_SUB_TRADES` (16) legs is refused before sending: the registry
   * reverts `InvalidSubTradeCount`, as one pattern proof analyses 16 legs.
   *
   * Use the returned `tradeId`, read from the registry's `TradeRegistered`
   * event, for every later registry call, not `plan.tradeId`: under ERC-8262
   * #38 the registry derives the id from the subject and the caller's reference.
   * T0 of the plan's schedule is `getSettlement(tradeId).createdAt`.
   *
   * @returns the transaction hash and registered trade id, or `undefined` for one leg
   * @throws when the plan was made for another registry (`config.settlementRegistry`),
   *   or has more than `MAX_SUB_TRADES` legs
   */
  async registerPlan(plan: {
    tradeId: Hex;
    jurisdictionId: number;
    subTrades: readonly SubTrade[];
    config: { settlementRegistry: Address };
  }): Promise<{ hash: Hex; tradeId: Hex } | undefined> {
    if (plan.subTrades.length === 1) {
      return undefined;
    }
    if (plan.subTrades.length > MAX_SUB_TRADES) {
      throw new Error(
        `A plan of ${String(plan.subTrades.length)} legs cannot be registered: the registry takes at most ${String(MAX_SUB_TRADES)} (MAX_SUB_TRADES)`,
      );
    }
    if (!isAddressEqual(plan.config.settlementRegistry, this.address)) {
      throw new Error(
        `The plan was made for SettlementRegistry ${plan.config.settlementRegistry}, this client is ${this.address}`,
      );
    }
    const hash = await this.registerTrade(plan.tradeId, plan.jurisdictionId, plan.subTrades.length);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`registerTrade transaction ${hash} reverted`);
    }
    const registered = parseEventLogs({
      abi: SETTLEMENT_REGISTRY_ABI,
      eventName: "TradeRegistered",
      logs: receipt.logs,
    }).filter((log) => isAddressEqual(log.address, this.address));
    if (registered.length !== 1) {
      throw new Error(
        `registerTrade transaction ${hash} emitted ${String(registered.length)} TradeRegistered events from ${this.address}, expected 1`,
      );
    }
    return { hash, tradeId: registered[0].args.tradeId };
  }

  async registerTrade(tradeId: Hex, jurisdictionId: number, subTradeCount: number): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(DECODE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: SETTLEMENT_REGISTRY_ABI,
        chain: this.chain,
        functionName: "registerTrade",
        args: [tradeId, jurisdictionId, subTradeCount],
      }),
    );
  }

  async recordSubSettlement(tradeId: Hex, index: number, proofHash: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(DECODE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: SETTLEMENT_REGISTRY_ABI,
        chain: this.chain,
        functionName: "recordSubSettlement",
        args: [tradeId, index, proofHash],
      }),
    );
  }

  /**
   * Finalize a trade after all sub-settlements are recorded.
   *
   * The registry does not accept an arbitrary PATTERN proof (audit H-2): the
   * caller must supply the same `publicInputs` bytes that were used at
   * `submitCompliance` time, and the registry verifies (a) hash equality with the
   * stored `publicInputsHash` and (b) `analysis_type == 1` (anti-structuring).
   * VELOCITY (2) and ROUND_AMOUNT (3) PATTERN proofs are rejected. The proof's own
   * `timestamp` (public input 7) must be at or after the trade's `createdAt`,
   * else `PatternProofPredatesTradeError`: prove it after `registerTrade` lands
   * with `notBefore: (await this.getSettlement(tradeId)).createdAt`, which
   * raises a default stamp to `createdAt` (a local clock or chain stamp can
   * trail it) and refuses an earlier explicit `timestamp` before proving.
   *
   * @param tradeId trade identifier
   * @param patternProofHash proofHash of the PATTERN attestation (anti-structuring)
   * @param patternPublicInputs original public inputs bytes from when the PATTERN proof was submitted
   */
  async finalizeTrade(tradeId: Hex, patternProofHash: Hex, patternPublicInputs: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(DECODE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: SETTLEMENT_REGISTRY_ABI,
        chain: this.chain,
        functionName: "finalizeTrade",
        args: [tradeId, patternProofHash, patternPublicInputs],
      }),
    );
  }

  /**
   * Mark a trade past `expiresAt` lapsed (permissionless). Reverts
   * `TradeNotExpired` up to `expiresAt` (which `markBlocked` can move later),
   * and on an ERC-8262 main registry also `TradeAlreadyAbandoned`. It does not
   * bar `abandonTrade` there.
   */
  async expireTrade(tradeId: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(DECODE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: SETTLEMENT_REGISTRY_ABI,
        chain: this.chain,
        functionName: "expireTrade",
        args: [tradeId],
      }),
    );
  }

  /**
   * Close a trade governance blocks from closing, without a proof (XIP-1 L7;
   * ERC-8262 main's `abandonTrade`). The registry sets `abandoned`, never
   * `finalized`, does not flag the trade, and emits
   * `TradeAbandonedUnprovable(tradeId, settledCount, cause)`. It is the
   * subject's call; `expireTrade` does not bar it.
   *
   * Check `canAbandon(tradeId)` (or `legStatus(...).canAbandonWithoutProof`)
   * first. Per cause (`UNPROVABLE_CAUSE`):
   * 1. a revoked recorded leg: open at once, before or after `expiresAt`;
   * 2. a revoked copied threshold: open at once after a completed rotation,
   *    else as 3;
   * 3. PATTERN refused: open only past `expiresAt`, while the block a
   *    `markBlocked` recorded at least a day before `expiresAt` has held
   *    unbroken, or after a seal.
   *
   * Otherwise the registry reverts `ClosingNotBlocked` (no cause) or
   * `ClosingBlockedTransiently(tradeId, cause)`. A registry without it (the
   * published testnet deployments) has no `abandonTrade` at all. Abandoning
   * with a closing STRUCTURING proof (XIP-1 L2) is ERC-8262 #39 and not
   * offered here.
   */
  async abandonTrade(tradeId: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(DECODE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        chain: this.chain,
        functionName: "abandonTrade",
        args: [tradeId, zeroHash, "0x"],
      }),
    );
  }

  /**
   * Record that an XIP-1 L7 cause blocks the trade (ERC-8262 main's
   * permissionless `markBlocked`); anyone may send it. The keeper duty
   * (`legStatus(...).markBlockedDue`, `markIfBlocked`):
   *
   * - Before `expiresAt`, call it whenever a cause holds, and again after any
   *   unpause or other Oracle or router resume: a resume breaks the recorded
   *   block, and only a mark after it starts a new one. Each mark keeps the
   *   trade one `TRADE_TTL` after the block it saw (up to `createdAt + 14
   *   days`, or a day after the block's start, never past `createdAt + 90
   *   days`), so the trade can still record and finalize once the cause lifts.
   * - Past `expiresAt`, call it at the first block where `canAbandon` is open
   *   (the seal): it extends nothing and keeps the abandon open whatever
   *   resumes later. A resume before anyone seals or abandons closes a cause 2
   *   or 3 abandon for good.
   *
   * Reverts `ClosingNotBlocked` when no cause holds before `expiresAt`, and
   * `TradeExpiredError` past `expiresAt` unless `canAbandon` is open.
   */
  async markBlocked(tradeId: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(DECODE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        chain: this.chain,
        functionName: "markBlocked",
        args: [tradeId],
      }),
    );
  }

  /**
   * Send `markBlocked` if the keeper duty is due now (`legStatus`'s
   * `markBlockedDue`), else nothing. Meant for a keeper loop that polls each
   * open split trade; poll at least once per block-time window you can afford
   * to miss after `expiresAt` (the seal must land before any resume).
   *
   * @returns the transaction hash and the duty's kind, or `undefined` when none was due
   */
  async markIfBlocked(
    tradeId: Hex,
    oracle: Pick<ERC8262Oracle, "isAttestationRevoked">,
  ): Promise<{ hash: Hex; seal: boolean; cause: number } | undefined> {
    const status = await this.legStatus(tradeId, oracle);
    if (!status.markBlockedDue) {
      return undefined;
    }
    const hash = await this.markBlocked(tradeId);
    return {
      hash,
      seal: status.readAt > status.settlement.expiresAt,
      cause: status.unprovableCause ?? 0,
    };
  }

  /**
   * ERC-8262 main's `canAbandon`: whether `abandonTrade(tradeId)` succeeds now,
   * and the cause it would report (the live cause, else the sealed one). It
   * shares the registry's rule with `abandonTrade`; `(false, 0)` once the trade
   * is finalized or abandoned.
   */
  async canAbandon(tradeId: Hex, blockNumber?: bigint): Promise<{ open: boolean; cause: number }> {
    const [open, cause] = (await this.publicClient.readContract({
      address: this.address,
      abi: SETTLEMENT_REGISTRY_TARGET_ABI,
      functionName: "canAbandon",
      args: [tradeId],
      blockNumber,
    })) as readonly [boolean, number];
    return { open, cause };
  }

  /**
   * ERC-8262 main's `unprovableCause`: the live XIP-1 L7 cause
   * (`UNPROVABLE_CAUSE`), 0 if none. Raw: a non-zero cause does not mean the
   * abandon is open (`canAbandon`), and a sealed trade can read 0 here while
   * `canAbandon` is open.
   */
  async unprovableCause(tradeId: Hex, blockNumber?: bigint): Promise<number> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: SETTLEMENT_REGISTRY_TARGET_ABI,
      functionName: "unprovableCause",
      args: [tradeId],
      blockNumber,
    })) as number;
  }

  /**
   * ERC-8262 main's `legProofTrade`: the trade a compliance proof hash backs a
   * leg of, zero if none. One attestation backs at most one leg of one trade
   * (`DuplicateSubSettlementProof` otherwise), so check it before reusing one.
   */
  async legProofTrade(proofHash: Hex): Promise<Hex> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: SETTLEMENT_REGISTRY_TARGET_ABI,
      functionName: "legProofTrade",
      args: [proofHash],
    })) as Hex;
  }

  /**
   * The trade's record. Against an ERC-8262 main registry it carries
   * `lastSettledAt`, `reportingThreshold` and `abandoned`; against one without
   * them (nine-field `Settlement`) those are `undefined`.
   */
  async getSettlement(tradeId: Hex, blockNumber?: bigint): Promise<Settlement> {
    try {
      return (await this.publicClient.readContract({
        address: this.address,
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        functionName: "getSettlement",
        args: [tradeId],
        blockNumber,
      })) as Settlement;
    } catch (error) {
      if (!isShortSettlement(error)) {
        throw error;
      }
    }
    return (await this.publicClient.readContract({
      address: this.address,
      abi: SETTLEMENT_REGISTRY_ABI,
      functionName: "getSettlement",
      args: [tradeId],
      blockNumber,
    })) as Settlement;
  }

  /**
   * Compute the `settlement_root` value a PATTERN proof MUST commit to in order
   * to finalize `tradeId` (audit H-1).
   *
   * Provers MUST call this BEFORE generating the PATTERN proof and pass the
   * result as `settlementRoot` in `PatternInput`. The registry's `finalizeTrade`
   * compares the proof's `settlement_root` public input to this value byte-for-byte;
   * mismatches revert with `SettlementRootMismatch`.
   *
   * Reverts on-chain with `TradeNotFound` if the trade isn't registered.
   */
  async computeSettlementRoot(tradeId: Hex): Promise<Hex> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: SETTLEMENT_REGISTRY_ABI,
      functionName: "computeSettlementRoot",
      args: [tradeId],
    })) as Hex;
  }

  async getSubSettlements(tradeId: Hex): Promise<SubSettlement[]> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: SETTLEMENT_REGISTRY_ABI,
      functionName: "getSubSettlements",
      args: [tradeId],
    })) as SubSettlement[];
  }

  /**
   * Where a split trade's recorded legs stand, for the finalize, abort and
   * keeper decisions (XIP-2 Execution flow), read at one block.
   *
   * A leg counts as dead only when its attestation was revoked
   * (`isAttestationRevoked`: guardian invalidation or a revoked verifier
   * version). It never calls `isAttestationValid`, which also turns false
   * when a leg's 24-hour attestation expires: that is expected inside a trade
   * whose legs span days, and `finalizeTrade` does not check it.
   *
   * - `readyToFinalize`: every leg recorded, none revoked, no L7 cause, neither
   *   closed nor past `expiresAt`; prove the pattern proof and call
   *   `finalizeTrade`.
   * - `unprovableCause` non-zero (ERC-8262 main registry): records and finalize
   *   revert; submit no further leg and honour `markBlockedDue`.
   * - `canAbandonWithoutProof`: `abandonTrade(tradeId)` closes the trade now,
   *   without a proof and unflagged; on a registry without it the trade lapses.
   * - `expired`: no leg can be recorded and the trade cannot be finalized.
   */
  async legStatus(
    tradeId: Hex,
    oracle: Pick<ERC8262Oracle, "isAttestationRevoked">,
  ): Promise<LegStatus> {
    const block = await this.publicClient.getBlock({ blockTag: "latest" });
    const [settlement, recorded] = await Promise.all([
      this.getSettlement(tradeId, block.number),
      // Recorded legs only, in index order.
      this.publicClient.readContract({
        address: this.address,
        abi: SETTLEMENT_REGISTRY_ABI,
        functionName: "getSubSettlements",
        args: [tradeId],
        blockNumber: block.number,
      }) as Promise<SubSettlement[]>,
    ]);
    // The twelve-field Settlement marks a registry with the L7 views.
    const target = settlement.abandoned !== undefined;
    const [revokedFlags, cause, abandon] = await Promise.all([
      Promise.all(recorded.map((leg) => oracle.isAttestationRevoked(leg.proofHash))),
      target ? this.unprovableCause(tradeId, block.number) : undefined,
      target ? this.canAbandon(tradeId, block.number) : { open: false, cause: 0 },
    ]);
    const revoked = recorded.filter((_, i) => revokedFlags[i]);
    const complete = settlement.settledCount === settlement.subTradeCount;
    // The registry refuses records and finalize once block.timestamp > expiresAt.
    const pastDeadline = block.timestamp > settlement.expiresAt;
    const expired = settlement.expired || pastDeadline;
    const abandoned = settlement.abandoned === true;
    const closed = settlement.finalized || abandoned;
    // Before expiresAt: any live cause. After it: seal an open cause 2 or 3
    // abandon (cause 1 and a sealed trade stay open without one; a live 0
    // with the abandon open means it is already sealed).
    const markBlockedDue =
      target &&
      !closed &&
      cause !== undefined &&
      (pastDeadline
        ? abandon.open &&
          (cause === UNPROVABLE_CAUSE.THRESHOLD_REVOKED ||
            cause === UNPROVABLE_CAUSE.PATTERN_REFUSED)
        : cause !== UNPROVABLE_CAUSE.NONE);
    return {
      settlement,
      readAt: block.timestamp,
      recorded,
      revoked,
      complete,
      expired,
      abandoned,
      readyToFinalize:
        complete && revoked.length === 0 && !expired && !closed && (cause ?? 0) === 0,
      unprovableCause: cause,
      canAbandonWithoutProof: abandon.open,
      abandonCause: abandon.open ? abandon.cause : 0,
      markBlockedDue,
    };
  }

  async oracle(): Promise<Address> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: SETTLEMENT_REGISTRY_ABI,
      functionName: "oracle",
    })) as Address;
  }
}
