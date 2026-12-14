/**
 * SettlementRegistryClient -- XIP-1 typed viem wrapper for the SettlementRegistry contract.
 *
 * Follows the same pattern as ERC8262Oracle: constructor takes address + clients,
 * methods map to contract functions with typed inputs/outputs.
 */

import {
  BaseError,
  getAbiItem,
  isAddressEqual,
  parseEventLogs,
  TransactionReceiptNotFoundError,
  zeroAddress,
  zeroHash,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { writeContract } from "viem/actions";
import type { ConfiguredWalletClient, ERC8262Oracle } from "./oracle.js";
import { ORACLE_ABI, ORACLE_TARGET_ABI, VERIFIER_TARGET_ABI } from "./abis.js";
import {
  decodeContractError,
  TransactionRevertedError,
  UnsupportedRegistryError,
  withDecodedErrors,
  type ERC8262ContractError,
} from "./errors.js";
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
   * The keeper duty (XIP-1 L8) is due now: call `markBlocked(tradeId)`
   * (`markIfBlocked` does, and waits for it). Bounded, so a keeper polling
   * every block sends at most one transaction per reason
   * (`markBlockedReason`), never one per poll:
   *
   * - before `expiresAt`, while an L7 cause holds: when no mark of this trade
   *   exists yet (`first`); when an Oracle or router resume happened since the
   *   last mark (`resume`, the new block needs its own observation); or when
   *   re-marking now would move `expiresAt` by at least
   *   `MarkPolicy.extensionStep`, default one day (`extend`);
   * - past `expiresAt`, while `canAbandon` is open for any cause and no seal
   *   exists yet: once (`seal`), before any resume closes a cause 2 or 3
   *   abandon for good.
   *
   * Earlier marks are read from the registry's `TradeMarkedBlocked` logs
   * (from `MarkPolicy.fromBlock`, in pages of at most `maxLogRange` blocks)
   * and cached per client only once `confirmations` deep. When the logs
   * cannot be read, the duty reads as due (`first`, or `seal` past
   * `expiresAt`) instead of throwing: an extra mark is harmless, a missed one
   * is not. Always false on a registry without `markBlocked`.
   */
  markBlockedDue: boolean;
  /** Why `markBlockedDue` is true; `undefined` when it is false. */
  markBlockedReason?: MarkBlockedReason;
}

/** Why the keeper duty is due (`LegStatus.markBlockedReason`). */
export type MarkBlockedReason = "first" | "resume" | "extend" | "seal";

/** How `legStatus` and `markIfBlocked` bound the keeper duty. */
export interface MarkPolicy {
  /**
   * First block to read the trade's `TradeMarkedBlocked` logs from: its
   * registration block (the `registerPlan` receipt's). Default: the first
   * block at or after the trade's `createdAt`, found once per trade and client
   * by a search back from the latest block over block timestamps (it reads
   * only blocks near the trade's, so it works on history-expired nodes). A
   * later block that skips an earlier mark costs at most one extra mark per
   * client.
   */
  fromBlock?: bigint;
  /**
   * Inside one resume epoch, re-mark only when that moves `expiresAt` by at
   * least this many seconds. Default 86,400 (one day): the trade then keeps at
   * least `TRADE_TTL - 1 day` after the latest poll, up to the registry's cap.
   * Between 1 and `TRADE_TTL_SECONDS`; anything else throws `RangeError`
   * (0 would re-mark every poll, more than a TTL would never extend).
   */
  extensionStep?: bigint;
  /**
   * Most blocks one `eth_getLogs` covers. Default 5,000; set it to your
   * provider's cap when you know it. A request the RPC refuses for its block
   * range or result size (named in its message; a bare JSON-RPC -32005 or a
   * rate limit is not one) is retried in halves, down to `minLogRange`; a
   * refusal at that floor makes the logs unreadable for the poll. The smaller
   * size is kept for the trade and doubles back after 8 pages in a row are
   * served. Each page read is kept, so a scan that fails resumes where it
   * stopped. At least 1.
   */
  maxLogRange?: bigint;
  /**
   * Smallest page a refused `eth_getLogs` halves down to. Default
   * `maxLogRange / 64`, at least 1 (78 blocks at the default `maxLogRange`).
   * Lower it for a provider that caps ranges below that (some free tiers
   * allow 10 blocks). Between 1 and `maxLogRange`; anything else throws
   * `RangeError`.
   */
  minLogRange?: bigint;
  /**
   * Most `eth_getLogs` requests (refused ones included) one poll sends for a
   * trade. Default: no limit. A scan that runs out reads as unreadable for
   * that poll (the duty is due, at most one mark while `markIfBlocked`'s own
   * mark stands) and resumes where it stopped on the next, so a first scan
   * over a long trade behind a small cap is spread over polls. Passing
   * `fromBlock` avoids that scan. An integer of at least 1; anything else
   * throws `RangeError`.
   */
  maxLogPages?: number;
  /**
   * Blocks behind the latest after which a mark is cached. Default 64. Logs in
   * the newest `confirmations` blocks are read again every poll, and a mark
   * `markIfBlocked` sent counts only while its receipt is still in the chain,
   * so a mark or seal a reorg removes is due again. A reorg deeper than this
   * is not handled; 0 caches up to the latest block and so turns reorg
   * handling off. At least 0.
   */
  confirmations?: bigint;
}

/** A mined `markBlocked` (`markIfBlocked`), from its `TradeMarkedBlocked` log. */
export interface MarkBlockedResult {
  hash: Hex;
  blockNumber: bigint;
  /** Why it was sent. */
  reason: MarkBlockedReason;
  /** It landed past `expiresAt`: a seal, which extends nothing. */
  seal: boolean;
  /** The cause the registry recorded. */
  cause: number;
  /** First observation of the current unbroken block. */
  blockedSince: bigint;
  /** The trade's `expiresAt` after the call. */
  expiresAt: bigint;
}

/** The latest `TradeMarkedBlocked` of a trade, as the keeper policy reads it. */
interface MarkRecord {
  blockNumber: bigint;
  blockHash: Hex;
  transactionHash: Hex;
  blockedSince: bigint;
  /** Emitted past `expiresAt` (`block.timestamp > expiresAt`). */
  sealed: boolean;
}

/** Per trade: the marks read from logs deep enough to keep. */
interface MarkCache {
  from: bigint;
  /** Last block of `[from, latest - confirmations]` read. */
  stableTo: bigint;
  /** Newest mark in `[from, stableTo]`. */
  stable?: MarkRecord;
}

/** Per trade: the `eth_getLogs` page size the RPC allows, learnt from refusals. */
interface PageSize {
  size?: bigint;
  /** Pages served in a row at `size`. */
  served: number;
}

/** `MarkPolicy` with its defaults, validated. */
interface ResolvedMarkPolicy {
  fromBlock?: bigint;
  extensionStep: bigint;
  maxLogRange: bigint;
  minLogRange: bigint;
  maxLogPages?: number;
  confirmations: bigint;
}

/** One poll's `eth_getLogs` requests left (`MarkPolicy.maxLogPages`). */
interface LogBudget {
  left: number;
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
 * - XIP-1 L7 and L8: `abandonTrade` (close a trade governance blocks from
 *   closing, without a proof; L7), `markBlocked` (record or seal a block; the
 *   L8 keeper duty), `canAbandon`, `unprovableCause`, `legProofTrade`,
 *   `computeTradeId`, and the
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

const TRADE_MARKED_BLOCKED = getAbiItem({
  abi: SETTLEMENT_REGISTRY_TARGET_ABI,
  name: "TradeMarkedBlocked",
});

/** `SettlementRegistry.MIN_BLOCK_BEFORE_DEADLINE`, and the default `MarkPolicy.extensionStep`. */
const DAY = 86_400n;

/** Default `MarkPolicy.maxLogRange`. */
const DEFAULT_MAX_LOG_RANGE = 5_000n;

/** Default `MarkPolicy.minLogRange`: `maxLogRange / LOG_RANGE_FLOOR_DIVISOR`, at least 1. */
const LOG_RANGE_FLOOR_DIVISOR = 64n;

/**
 * Blocks behind the latest that every node serves: a `getBlock` there that
 * fails twice is an RPC error, not history expiry (EIP-4444 drops only old
 * blocks), and fails the `createdAt` search instead of reading as older.
 */
const RECENT_BLOCKS = 1_024n;

/** Pages served in a row before a halved page size doubles back. */
const LOG_RANGE_GROW_AFTER = 8;

/** Default `MarkPolicy.confirmations`. */
const DEFAULT_CONFIRMATIONS = 64n;

/**
 * Least gas `markIfBlocked` sends a mark with: XIP-1 L8 measures a first mark
 * at about 102k; a cause 2 seal adds two Oracle reads. The estimate runs at
 * `latest` and `markBlocked`'s writes depend on `block.timestamp`.
 */
const MARK_GAS_FLOOR = 150_000n;

function resolveMarkPolicy(policy: MarkPolicy): ResolvedMarkPolicy {
  const extensionStep = policy.extensionStep ?? DAY;
  if (extensionStep < 1n || extensionStep > BigInt(TRADE_TTL_SECONDS)) {
    throw new RangeError(
      `MarkPolicy.extensionStep must be between 1 and ${TRADE_TTL_SECONDS} seconds, got ${extensionStep}`,
    );
  }
  const maxLogRange = policy.maxLogRange ?? DEFAULT_MAX_LOG_RANGE;
  if (maxLogRange < 1n) {
    throw new RangeError(`MarkPolicy.maxLogRange must be at least 1, got ${maxLogRange}`);
  }
  const divided = maxLogRange / LOG_RANGE_FLOOR_DIVISOR;
  const minLogRange = policy.minLogRange ?? (divided > 1n ? divided : 1n);
  if (minLogRange < 1n || minLogRange > maxLogRange) {
    throw new RangeError(
      `MarkPolicy.minLogRange must be between 1 and maxLogRange (${maxLogRange}), got ${minLogRange}`,
    );
  }
  const { maxLogPages } = policy;
  if (maxLogPages !== undefined && !(Number.isSafeInteger(maxLogPages) && maxLogPages >= 1)) {
    throw new RangeError(
      `MarkPolicy.maxLogPages must be an integer of at least 1, got ${maxLogPages}`,
    );
  }
  const confirmations = policy.confirmations ?? DEFAULT_CONFIRMATIONS;
  if (confirmations < 0n) {
    throw new RangeError(`MarkPolicy.confirmations must be at least 0, got ${confirmations}`);
  }
  if (policy.fromBlock !== undefined && policy.fromBlock < 0n) {
    throw new RangeError(`MarkPolicy.fromBlock must be at least 0, got ${policy.fromBlock}`);
  }
  return {
    fromBlock: policy.fromBlock,
    extensionStep,
    maxLogRange,
    minLogRange,
    maxLogPages,
    confirmations,
  };
}

/**
 * What RPCs say when an `eth_getLogs` spans too many blocks or returns too
 * many logs. The text decides, not the code: JSON-RPC -32005 ("limit
 * exceeded", EIP-1474) is also what providers throttle with.
 */
const LOG_RANGE_ERROR =
  /block range|range (is )?too (large|wide|big)|too many (blocks|results|logs)|query returned more than|response size|max(imum)? (block )?range|exceeds? (the )?max(imum)? (block )?range|limited to .*(range|blocks)|ranges? over [\d,]+ blocks|max(imum)? (number of )?results/i;

/**
 * A rate limit or quota, which a smaller page does not help. Checked first,
 * so it must not match a range cap: Alchemy's "Log response size exceeded.
 * You can make eth_getLogs requests with up to a 2K block range" names
 * requests, so only a rate ("requests per second", "rps") counts here.
 */
const RATE_LIMIT_ERROR =
  /\brate\b|too many requests|\b429\b|\brps\b|requests? per (second|minute|hour|day)|back ?off|throttl|quota|compute units|capacity/i;

/** An `eth_getLogs` refused for its range or result size (retried smaller). */
function isLogRangeError(error: unknown): boolean {
  const texts: string[] = [];
  for (let e: unknown = error, depth = 0; e && depth < 10; depth++) {
    const err = e as { message?: unknown; details?: unknown; cause?: unknown };
    if (typeof err.message === "string") texts.push(err.message);
    if (typeof err.details === "string") texts.push(err.details);
    e = err.cause;
  }
  if (texts.some((text) => RATE_LIMIT_ERROR.test(text))) return false;
  return texts.some((text) => LOG_RANGE_ERROR.test(text));
}

/** The cache key of a trade's marks with one `blockedSince`. */
function sinceKey(tradeId: Hex, mark: MarkRecord): string {
  return `${tradeId.toLowerCase()}:${mark.blockedSince}`;
}

/** The cache key of a mark's resume epoch: its transaction in its block. */
function epochKey(mark: MarkRecord): string {
  return `${mark.transactionHash.toLowerCase()}:${mark.blockHash.toLowerCase()}`;
}

/**
 * The `expiresAt` a `markBlocked` before the deadline sets at `now` within the
 * block first seen at `since` (`SettlementRegistry.markBlocked`): one
 * `TRADE_TTL` after `now`, at most `createdAt + 2 TTL`, at least a day after
 * `since`, never past `createdAt + MAX_TRADE_LIFETIME`; never below the current `expiresAt`.
 */
function markedExpiry(settlement: Settlement, now: bigint, since: bigint): bigint {
  let extended = now + BigInt(TRADE_TTL_SECONDS);
  const cap = settlement.createdAt + 2n * BigInt(TRADE_TTL_SECONDS);
  if (extended > cap) extended = cap;
  if (extended < since + DAY) extended = since + DAY;
  const ceiling = settlement.createdAt + BigInt(MAX_TRADE_LIFETIME_SECONDS);
  if (extended > ceiling) extended = ceiling;
  return extended > settlement.expiresAt ? extended : settlement.expiresAt;
}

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

  /** Per trade: the marks read from logs at least `confirmations` deep. */
  private marks = new Map<string, MarkCache>();
  /** Per trade: the mark `markIfBlocked` mined, kept while its receipt stands. */
  private ownMarks = new Map<string, MarkRecord>();
  /** Resume epoch before each mark (`epochKey`), once known. */
  private markEpochs = new Map<string, bigint>();
  /** Per trade: the first block at or after `createdAt`. */
  private createdAtBlocks = new Map<string, bigint>();
  /** Per trade: the `eth_getLogs` page size the RPC allows. */
  private pageSizes = new Map<string, PageSize>();
  /** Per trade and `blockedSince`: the resume epoch of a mark with that `blockedSince`. */
  private sinceEpochs = new Map<string, bigint>();
  /** `markEpochs` entries taken from `sinceEpochs`, by the `sinceEpochs` key they came from. */
  private inferredEpochs = new Map<string, string>();
  /** Per trade: the `markIfBlocked` running now. */
  private inflight = new Map<string, Promise<MarkBlockedResult | undefined>>();
  /** Whether the registry is ERC-8262 main's (twelve-field `Settlement`), once seen. */
  private targetRegistry?: boolean;
  /** The Oracle and router whose `resumeCount`s make the registry's resume epoch. */
  private epochSources?: Promise<{ oracle: Address; router: Address }>;

  private requireWallet(): ConfiguredWalletClient {
    if (!this.walletClient) {
      throw new Error("WalletClient required for write operations");
    }
    return this.walletClient;
  }

  /**
   * Refuse a main-only call on a registry whose `getSettlement` is the
   * nine-field form (it would revert without data). Probed once per client;
   * when the probe itself reverts (e.g. `TradeNotFound`) the call goes ahead
   * and reports its own error.
   */
  private async requireTargetRegistry(functionName: string, tradeId: Hex): Promise<void> {
    if (this.targetRegistry === undefined) {
      try {
        this.targetRegistry = (await this.getSettlement(tradeId)).abandoned !== undefined;
      } catch {
        return;
      }
    }
    if (!this.targetRegistry) {
      throw new UnsupportedRegistryError(functionName, this.address);
    }
  }

  /**
   * The registry's resume epoch (`_resumeEpoch`): the Oracle's plus its
   * router's `resumeCount`, at `blockNumber` (default latest).
   */
  private async resumeEpoch(blockNumber?: bigint): Promise<bigint> {
    this.epochSources ??= (async () => {
      const oracle = await this.oracle();
      const router = (await this.publicClient.readContract({
        address: oracle,
        abi: ORACLE_ABI,
        functionName: "verifier",
      })) as Address;
      return { oracle, router };
    })();
    let sources: { oracle: Address; router: Address };
    try {
      sources = await this.epochSources;
    } catch (error) {
      this.epochSources = undefined;
      throw error;
    }
    const [oracleCount, routerCount] = await Promise.all([
      this.publicClient.readContract({
        address: sources.oracle,
        abi: ORACLE_TARGET_ABI,
        functionName: "resumeCount",
        blockNumber,
      }) as Promise<bigint>,
      this.publicClient.readContract({
        address: sources.router,
        abi: VERIFIER_TARGET_ABI,
        functionName: "resumeCount",
        blockNumber,
      }) as Promise<bigint>,
    ]);
    return oracleCount + routerCount;
  }

  /**
   * The epoch in force just before a mark's block: a resume in that block
   * before the mark makes it read as changed (one extra mark at most), never
   * one after the mark as unchanged. `undefined` when the node cannot serve
   * that block's state.
   */
  private async epochBefore(blockNumber: bigint): Promise<bigint | undefined> {
    try {
      return await this.resumeEpoch(blockNumber - 1n);
    } catch {
      return undefined;
    }
  }

  /**
   * The first block whose timestamp is at least `timestamp`, at most `latest`:
   * probes back from `latest` in doubling steps, then bisects, so it reads
   * only blocks near the trade's (`O(log(latest - block))` reads) and never
   * the pre-deployment history a history-expired node (EIP-4444) refuses. A
   * block read is tried twice; one that still cannot be read counts as before
   * `timestamp` (expiry drops only old blocks), unless it is within
   * `RECENT_BLOCKS` of `latest`, where the error is thrown: a transient
   * failure near the head must not move the result up to it. Unless the block
   * before the result was read, the result is `exact: false`: used for this
   * poll only and searched again on the next.
   */
  private async firstBlockAt(
    timestamp: bigint,
    latest: bigint,
  ): Promise<{ block: bigint; exact: boolean }> {
    // Whether the block before `lo` was read and is before `timestamp`.
    let exact = true;
    const before = async (blockNumber: bigint): Promise<boolean> => {
      let block: { timestamp: bigint };
      try {
        block = await this.publicClient.getBlock({ blockNumber });
      } catch {
        try {
          block = await this.publicClient.getBlock({ blockNumber });
        } catch (error) {
          if (latest - blockNumber < RECENT_BLOCKS) throw error;
          exact = false;
          return true;
        }
      }
      const read = block.timestamp < timestamp;
      if (read) exact = true;
      return read;
    };
    let lo = 0n;
    let hi = latest;
    for (let step = 1n; hi > 0n; step *= 2n) {
      const probe = latest > step ? latest - step : 0n;
      if (await before(probe)) {
        lo = probe + 1n;
        break;
      }
      hi = probe;
    }
    while (lo < hi) {
      const mid = (lo + hi) / 2n;
      if (await before(mid)) lo = mid + 1n;
      else hi = mid;
    }
    return { block: lo, exact };
  }

  /**
   * The newest `TradeMarkedBlocked` of the trade in `[from, to]`, read in
   * pages of at most `policy.maxLogRange` blocks. A page the RPC refuses for
   * its range is retried in halves down to `policy.minLogRange`; the size is
   * kept in `pages` and doubles back after `LOG_RANGE_GROW_AFTER` pages served
   * in a row. Each request spends one of `budget`, and none is sent once it
   * is spent (throws). `onPage` sees each page as it is read, with the newest
   * mark so far, so a caller can keep the progress of a scan that later
   * throws.
   */
  private async newestMarkIn(
    tradeId: Hex,
    from: bigint,
    to: bigint,
    policy: ResolvedMarkPolicy,
    pages: PageSize,
    budget?: LogBudget,
    onPage?: (end: bigint, newest: MarkRecord | undefined) => void,
  ): Promise<MarkRecord | undefined> {
    const { maxLogRange: maxRange, minLogRange: floor } = policy;
    let newest: MarkRecord | undefined;
    let start = from;
    while (start <= to) {
      const size = pages.size !== undefined && pages.size < maxRange ? pages.size : maxRange;
      const end = start + size - 1n < to ? start + size - 1n : to;
      if (budget) {
        if (budget.left < 1) {
          throw new Error(`MarkPolicy.maxLogPages spent at block ${start}`);
        }
        budget.left--;
      }
      let logs;
      try {
        logs = await this.publicClient.getLogs({
          address: this.address,
          event: TRADE_MARKED_BLOCKED,
          args: { tradeId },
          fromBlock: start,
          toBlock: end,
        });
      } catch (error) {
        if (size > floor && isLogRangeError(error)) {
          const half = size / 2n;
          pages.size = half > floor ? half : floor;
          pages.served = 0;
          continue;
        }
        throw error;
      }
      let last: (typeof logs)[number] | undefined;
      for (const log of logs) {
        if (!log.removed) last = log;
      }
      if (last) {
        const { timestamp } = await this.publicClient.getBlock({ blockNumber: last.blockNumber });
        newest = {
          blockNumber: last.blockNumber,
          blockHash: last.blockHash,
          transactionHash: last.transactionHash,
          blockedSince: last.args.blockedSince!,
          // A mark before the deadline leaves block.timestamp <= expiresAt; a seal does not.
          sealed: timestamp > last.args.expiresAt!,
        };
      }
      onPage?.(end, newest);
      start = end + 1n;
      if (size < maxRange && ++pages.served >= LOG_RANGE_GROW_AFTER) {
        pages.size = size * 2n < maxRange ? size * 2n : maxRange;
        pages.served = 0;
      }
    }
    return newest;
  }

  /**
   * Whether the mark `markIfBlocked` mined is still in the chain: its receipt
   * is found in the same block. Any other read error keeps it.
   */
  private async ownMarkStands(mark: MarkRecord): Promise<boolean> {
    try {
      const receipt = await this.publicClient.getTransactionReceipt({
        hash: mark.transactionHash,
      });
      return receipt.status === "success" && receipt.blockHash === mark.blockHash;
    } catch (error) {
      return !(error instanceof TransactionReceiptNotFoundError);
    }
  }

  /**
   * The trade's latest `TradeMarkedBlocked` at `latest`, or `"unreadable"`
   * when its logs cannot be read. Logs at least `confirmations` deep are read
   * once and cached; newer ones every call. The mark `markIfBlocked` mined
   * counts until a log scan finds a mark at or after it, or its receipt is
   * gone (reorged out).
   */
  private async lastMark(
    tradeId: Hex,
    settlement: Settlement,
    latest: bigint,
    policy: ResolvedMarkPolicy,
  ): Promise<MarkRecord | undefined | "unreadable"> {
    const key = tradeId.toLowerCase();
    let scanned: MarkRecord | undefined;
    let readable = true;
    try {
      let from = policy.fromBlock ?? this.createdAtBlocks.get(key);
      if (from === undefined) {
        // An inexact search can only land at or after the createdAt block, so
        // an earlier bound from a previous poll is kept (with its progress),
        // as it is when the search fails.
        const previous = this.marks.get(key)?.from;
        let found: { block: bigint; exact: boolean };
        try {
          found = await this.firstBlockAt(settlement.createdAt, latest);
        } catch (error) {
          if (previous === undefined) throw error;
          found = { block: previous, exact: false };
        }
        from = found.block;
        if (found.exact) this.createdAtBlocks.set(key, from);
        else if (previous !== undefined && previous < from) from = previous;
      }
      const budget = policy.maxLogPages !== undefined ? { left: policy.maxLogPages } : undefined;
      let pages = this.pageSizes.get(key);
      if (!pages) {
        pages = { served: 0 };
        this.pageSizes.set(key, pages);
      }
      let cache = this.marks.get(key);
      if (!cache || cache.from !== from) {
        cache = { from, stableTo: from - 1n };
        this.marks.set(key, cache);
      }
      const stableTarget = latest - policy.confirmations;
      if (stableTarget > cache.stableTo) {
        const stable = cache;
        // Kept page by page: a scan that fails resumes where it stopped.
        await this.newestMarkIn(
          tradeId,
          stable.stableTo + 1n,
          stableTarget,
          policy,
          pages,
          budget,
          (end, newest) => {
            stable.stableTo = end;
            if (newest) stable.stable = newest;
          },
        );
      }
      const tailFrom = cache.stableTo + 1n > from ? cache.stableTo + 1n : from;
      const tail =
        tailFrom <= latest
          ? await this.newestMarkIn(tradeId, tailFrom, latest, policy, pages, budget)
          : undefined;
      scanned = tail ?? cache.stable;
    } catch {
      readable = false;
    }
    let own = this.ownMarks.get(key);
    if (own && readable && scanned && scanned.blockNumber >= own.blockNumber) {
      this.ownMarks.delete(key);
      own = undefined;
    }
    if (own && !(await this.ownMarkStands(own))) {
      this.ownMarks.delete(key);
      this.forgetEpoch(tradeId, own);
      own = undefined;
    }
    if (!readable && !own) return "unreadable";
    if (own && (!scanned || own.blockNumber > scanned.blockNumber)) return own;
    return scanned;
  }

  /** Record the resume epoch before `mark`, also under its `blockedSince`. */
  private recordEpoch(tradeId: Hex, mark: MarkRecord, epoch: bigint): void {
    this.markEpochs.set(epochKey(mark), epoch);
    this.inferredEpochs.delete(epochKey(mark));
    this.sinceEpochs.set(sinceKey(tradeId, mark), epoch);
  }

  /**
   * Forget the epoch of a mark a reorg removed (`markIfBlocked`'s own): its
   * `blockedSince` entry, when it still holds that epoch, and every epoch
   * inferred from that entry. Left, it could give an older mark with the same
   * `blockedSince` (from the epoch before a resume in the same second) the
   * current epoch and hide the `resume` mark that is due.
   */
  private forgetEpoch(tradeId: Hex, mark: MarkRecord): void {
    const key = epochKey(mark);
    const epoch = this.markEpochs.get(key);
    this.markEpochs.delete(key);
    this.inferredEpochs.delete(key);
    const since = sinceKey(tradeId, mark);
    if (epoch === undefined || this.sinceEpochs.get(since) !== epoch) return;
    this.sinceEpochs.delete(since);
    for (const [inferred, from] of this.inferredEpochs) {
      if (from !== since) continue;
      this.markEpochs.delete(inferred);
      this.inferredEpochs.delete(inferred);
    }
  }

  /**
   * The resume epoch in force before `mark`, once known: the one
   * `markIfBlocked` recorded for its own mark, read at its block minus one,
   * or, when the node cannot serve that state, the epoch of a known mark of
   * the trade with the same `blockedSince`. The registry keeps `since` across
   * marks of one epoch and resets it to `block.timestamp` on a resume, so two
   * keepers on such nodes read each other's marks as unchanged instead of
   * re-marking each poll. `undefined` when none of these is known.
   */
  private async markEpoch(tradeId: Hex, mark: MarkRecord): Promise<bigint | undefined> {
    const key = epochKey(mark);
    const known = this.markEpochs.get(key);
    if (known !== undefined) return known;
    const read = await this.epochBefore(mark.blockNumber);
    if (read !== undefined) {
      this.recordEpoch(tradeId, mark, read);
      return read;
    }
    const since = sinceKey(tradeId, mark);
    const inferred = this.sinceEpochs.get(since);
    if (inferred !== undefined) {
      this.markEpochs.set(key, inferred);
      this.inferredEpochs.set(key, since);
    }
    return inferred;
  }

  /** The keeper duty's reason at `block`, or `undefined` (see `LegStatus.markBlockedDue`). */
  private async markReason(
    tradeId: Hex,
    settlement: Settlement,
    block: { number: bigint; timestamp: bigint },
    cause: number,
    abandonOpen: boolean,
    policy: ResolvedMarkPolicy,
  ): Promise<MarkBlockedReason | undefined> {
    if (cause === UNPROVABLE_CAUSE.NONE) {
      // Before the deadline nothing to mark; past it, an open abandon with no
      // live cause stands on a seal already.
      return undefined;
    }
    if (block.timestamp > settlement.expiresAt) {
      if (!abandonOpen) return undefined;
      const last = await this.lastMark(tradeId, settlement, block.number, policy);
      // Unreadable logs: seal (a repeat seal changes nothing).
      return last !== "unreadable" && last?.sealed ? undefined : "seal";
    }
    const last = await this.lastMark(tradeId, settlement, block.number, policy);
    if (last === "unreadable" || !last) return "first";
    const epoch = await this.resumeEpoch(block.number);
    // An unknown epoch reads as a resume: one mark, whose epoch markIfBlocked records.
    if ((await this.markEpoch(tradeId, last)) !== epoch) return "resume";
    const extended = markedExpiry(settlement, block.timestamp, last.blockedSince);
    return extended > settlement.expiresAt &&
      extended - settlement.expiresAt >= policy.extensionStep
      ? "extend"
      : undefined;
  }

  /** The registry error a re-run of `markBlocked` at `blockNumber` decodes to, if any. */
  private async replayMarkRevert(
    tradeId: Hex,
    blockNumber: bigint,
  ): Promise<ERC8262ContractError | undefined> {
    try {
      await this.publicClient.simulateContract({
        address: this.address,
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        functionName: "markBlocked",
        args: [tradeId],
        account: this.walletClient?.account,
        blockNumber,
      });
      return undefined;
    } catch (error) {
      return decodeContractError(error, DECODE_ABI) ?? undefined;
    }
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
   * published testnet deployments) has no `abandonTrade` at all: the client
   * throws `UnsupportedRegistryError` before sending. Abandoning
   * with a closing STRUCTURING proof (XIP-1 L2) is ERC-8262 #39 and not
   * offered here.
   */
  async abandonTrade(tradeId: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    await this.requireTargetRegistry("abandonTrade", tradeId);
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
   * permissionless `markBlocked`, XIP-1 L8); anyone may send it. Returns once
   * sent, without waiting: a keeper uses `markIfBlocked`, which applies the
   * bounded duty (`LegStatus.markBlockedDue`) and checks the receipt. The
   * duty:
   *
   * - Before `expiresAt`, mark when a cause is first seen, and again after any
   *   unpause or other Oracle or router resume while it holds: a resume breaks
   *   the recorded block, and only a mark after it starts a new one. Each mark
   *   keeps the trade one `TRADE_TTL` after the block it saw (up to
   *   `createdAt + 14 days`, or a day after the block's start, never past
   *   `createdAt + 90 days`), so the trade can still record and finalize once
   *   the cause lifts; re-marking inside one block only moves that deadline.
   * - Past `expiresAt`, seal once at the first block where `canAbandon` is
   *   open, for any cause: it extends nothing and keeps the abandon open
   *   whatever resumes later. A resume before anyone seals or abandons closes
   *   a cause 2 or 3 abandon for good. The registry accepts repeat seals; they
   *   change nothing.
   *
   * Reverts `ClosingNotBlocked` when no cause holds before `expiresAt`, and
   * `TradeExpiredError` past `expiresAt` unless `canAbandon` is open.
   *
   * `options.gas` sets the gas limit (default: viem's estimate at `latest`,
   * which a change of `block.timestamp` before inclusion can undershoot;
   * `markIfBlocked` adds headroom).
   *
   * @throws `UnsupportedRegistryError` on a registry without `markBlocked`
   */
  async markBlocked(tradeId: Hex, options: { gas?: bigint } = {}): Promise<Hex> {
    const wallet = this.requireWallet();
    await this.requireTargetRegistry("markBlocked", tradeId);
    return withDecodedErrors(DECODE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        chain: this.chain,
        functionName: "markBlocked",
        args: [tradeId],
        gas: options.gas,
      }),
    );
  }

  /**
   * The keeper duty (XIP-1 L8) for one open split trade: send `markBlocked`
   * if `legStatus(...).markBlockedDue`, wait for it to be mined and read its
   * `TradeMarkedBlocked` log; else send nothing. Call it every poll: the
   * policy is bounded (one mark per trade, per resume, per `extensionStep`
   * of extension, and one seal), so polling every block costs reads only.
   * Poll at least once per block-time window you can afford to miss after
   * `expiresAt`: the seal must land before any resume.
   *
   * The mark is sent with 20% gas over the estimate, at least 150,000:
   * `markBlocked`'s writes depend on `block.timestamp`, which can move
   * between the estimate and inclusion. A mark is trusted only while its
   * receipt stays in the chain (`MarkPolicy.confirmations`): one a reorg
   * removes is due again. A call that overlaps a running one for the same
   * trade on this client waits for it and sends nothing (`undefined`).
   *
   * A mark predicted before `expiresAt` that lands after it is a seal if the
   * abandon is open then (`seal: true`), else the registry reverts it.
   *
   * @returns the mined mark, or `undefined` when none was due
   * @throws `TransactionRevertedError` when the transaction was mined but
   *   reverted. Its `revert` is the registry error a re-run of `markBlocked`
   *   at the mined block decodes to, e.g. `TradeExpiredError` for a mark that
   *   crossed `expiresAt` with the abandon closed. The re-run sees the state
   *   after that block, so `revert` is `undefined` both for a mark that ran
   *   out of gas and for one whose revert a later transaction in the same
   *   block undid (another keeper's seal, a resume). A reverted mark is not
   *   recorded, so the next poll is still due. The decoded registry error
   *   when it reverts at estimation; `UnsupportedRegistryError` on a registry
   *   without `markBlocked`; `RangeError` for an invalid `policy`
   */
  async markIfBlocked(
    tradeId: Hex,
    oracle: Pick<ERC8262Oracle, "isAttestationRevoked">,
    policy: MarkPolicy = {},
  ): Promise<MarkBlockedResult | undefined> {
    const key = tradeId.toLowerCase();
    const running = this.inflight.get(key);
    if (running) {
      await running.catch(() => undefined);
      return undefined;
    }
    const mark = this.sendMarkIfDue(tradeId, oracle, policy);
    this.inflight.set(key, mark);
    try {
      return await mark;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async sendMarkIfDue(
    tradeId: Hex,
    oracle: Pick<ERC8262Oracle, "isAttestationRevoked">,
    policy: MarkPolicy,
  ): Promise<MarkBlockedResult | undefined> {
    const status = await this.legStatus(tradeId, oracle, policy);
    if (!status.markBlockedDue || !status.markBlockedReason) {
      return undefined;
    }
    const wallet = this.requireWallet();
    // Read before sending: a resume between this read and the mark makes the
    // recorded epoch older, so it reads as changed (one extra mark), never the
    // other way.
    const pollEpoch = await this.resumeEpoch().catch(() => undefined);
    const estimate = await withDecodedErrors(DECODE_ABI, () =>
      this.publicClient.estimateContractGas({
        address: this.address,
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        functionName: "markBlocked",
        args: [tradeId],
        account: wallet.account,
      }),
    );
    const padded = (estimate * 6n) / 5n;
    const hash = await this.markBlocked(tradeId, {
      gas: padded > MARK_GAS_FLOOR ? padded : MARK_GAS_FLOOR,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new TransactionRevertedError(
        "markBlocked",
        hash,
        await this.replayMarkRevert(tradeId, receipt.blockNumber),
      );
    }
    const [event] = parseEventLogs({
      abi: SETTLEMENT_REGISTRY_TARGET_ABI,
      eventName: "TradeMarkedBlocked",
      logs: receipt.logs,
    }).filter(
      (log) =>
        isAddressEqual(log.address, this.address) &&
        log.args.tradeId.toLowerCase() === tradeId.toLowerCase(),
    );
    if (!event) {
      throw new Error(
        `markBlocked transaction ${hash} emitted no TradeMarkedBlocked for ${tradeId}`,
      );
    }
    const { timestamp } = await this.publicClient.getBlock({ blockNumber: receipt.blockNumber });
    const seal = timestamp > event.args.expiresAt;
    const record: MarkRecord = {
      blockNumber: receipt.blockNumber,
      blockHash: receipt.blockHash,
      transactionHash: hash,
      blockedSince: event.args.blockedSince,
      sealed: seal,
    };
    if (!seal) {
      // Prefer the exact epoch; a node without that block's state falls back
      // to the one read before sending, so the next poll never re-marks for
      // an unknown epoch.
      const epoch = (await this.epochBefore(receipt.blockNumber)) ?? pollEpoch;
      if (epoch !== undefined) this.recordEpoch(tradeId, record, epoch);
    }
    this.ownMarks.set(tradeId.toLowerCase(), record);
    return {
      hash,
      blockNumber: receipt.blockNumber,
      reason: status.markBlockedReason,
      seal,
      cause: event.args.cause,
      blockedSince: event.args.blockedSince,
      expiresAt: event.args.expiresAt,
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
   * keeper decisions (XIP-2 Execution flow), read at one block (revocations
   * included). `policy` bounds the keeper duty (`markBlockedDue`); an
   * invalid one throws `RangeError`.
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
    policy: MarkPolicy = {},
  ): Promise<LegStatus> {
    const markPolicy = resolveMarkPolicy(policy);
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
    this.targetRegistry = target;
    const [revokedFlags, cause, abandon] = await Promise.all([
      Promise.all(recorded.map((leg) => oracle.isAttestationRevoked(leg.proofHash, block.number))),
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
    const markBlockedReason =
      target && !closed && cause !== undefined
        ? await this.markReason(tradeId, settlement, block, cause, abandon.open, markPolicy)
        : undefined;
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
      markBlockedDue: markBlockedReason !== undefined,
      markBlockedReason,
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
