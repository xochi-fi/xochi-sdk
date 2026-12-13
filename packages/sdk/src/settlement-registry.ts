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
import type { SubTrade } from "./split.js";

export interface Settlement {
  tradeId: Hex;
  subject: Address;
  jurisdictionId: number;
  subTradeCount: number;
  settledCount: number;
  createdAt: bigint;
  expiresAt: bigint;
  /** True only after `finalizeTrade` succeeds. */
  finalized: boolean;
  /** True after `expireTrade`; an expired trade is never `finalized`. */
  expired: boolean;
  /**
   * ERC-8262 #73 registry only (`SETTLEMENT_REGISTRY_TARGET_ABI`); `undefined`
   * on a registry without it, such as the published testnet deployments.
   * Block time of the latest `recordSubSettlement` (0 before any).
   */
  lastSettledAt?: bigint;
  /** ERC-8262 #73 only: the jurisdiction's reporting threshold, copied at `registerTrade`. */
  reportingThreshold?: bigint;
  /** ERC-8262 #73 only: true after `abandonTrade`; such a trade is never `finalized`. */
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
  /** Recorded legs, in index order. */
  recorded: SubSettlement[];
  /** Recorded legs whose attestation was revoked (`isAttestationRevoked`). */
  revoked: SubSettlement[];
  /** Every leg is recorded. */
  complete: boolean;
  /** Past `expiresAt` at the block read, or `expireTrade` was called. */
  expired: boolean;
  /** Closed by `abandonTrade` (ERC-8262 #73 registry; always false on one without it). */
  abandoned: boolean;
  /** Complete, none revoked, not expired, neither finalized nor abandoned. */
  readyToFinalize: boolean;
  /**
   * A recorded leg is revoked and the registry has ERC-8262 #73's
   * `abandonTrade`, which closes the trade without a proof (XIP-1 L7): call
   * `abandonTrade(tradeId)`. False on a registry without it, where the trade
   * can only lapse (`expireTrade` after `expiresAt`).
   */
  canAbandonWithoutProof: boolean;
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
 * ERC-8262 #73 (`a438a38`, the XIP-1 target registry): the entries the
 * pinned registry lacks, kept apart from `SETTLEMENT_REGISTRY_ABI`, which
 * matches the deployed registry entry for entry (`test/abi-drift.test.ts`).
 *
 * - `getSettlement` with the three fields #73 appends to `Settlement`
 *   (`lastSettledAt`, `reportingThreshold`, `abandoned`); the tuple keeps its
 *   prefix, so `SETTLEMENT_REGISTRY_ABI`'s nine-field read still decodes it.
 * - `abandonTrade` (XIP-1 L7, option b: close a trade a revoked leg blocks,
 *   without a proof), its `TradeAbandonedUnprovable` event and `computeTradeId`.
 * - The errors #73 adds, so `withDecodedErrors` names them.
 *
 * `registerTrade` also returns the trade id under #73; the client reads it from
 * `TradeRegistered` instead (`registerPlan`), which both registries emit.
 */
export const SETTLEMENT_REGISTRY_TARGET_ABI = [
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
  { type: "error", name: "TradeAlreadyAbandoned", inputs: [{ name: "tradeId", type: "bytes32" }] },
  { type: "error", name: "NoRevokedLeg", inputs: [{ name: "tradeId", type: "bytes32" }] },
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

/** Every registry error either registry can revert with, for `withDecodedErrors`. */
const DECODE_ABI = [
  ...SETTLEMENT_REGISTRY_ABI,
  ...SETTLEMENT_REGISTRY_TARGET_ABI.filter((item) => item.type === "error"),
];

/** A nine-field (pinned registry) `getSettlement` result read with the #73 twelve-field ABI. */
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
   * skip this client entirely (`plan.subTrades.length === 1`).
   *
   * Use the returned `tradeId`, read from the registry's `TradeRegistered`
   * event, for every later registry call, not `plan.tradeId`: under ERC-8262
   * #38 the registry derives the id from the subject and the caller's reference.
   * T0 of the plan's schedule is `getSettlement(tradeId).createdAt`.
   *
   * @returns the transaction hash and registered trade id, or `undefined` for one leg
   * @throws when the plan was made for another registry (`config.settlementRegistry`)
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
   * Close a trade that a revoked recorded leg blocks from finalizing, without
   * a proof (XIP-1 L7, option b; ERC-8262 #73's `abandonTrade`). The registry
   * sets `abandoned`, never `finalized`, and does not flag the trade. Check
   * `legStatus(...).canAbandonWithoutProof` first: the registry reverts
   * `NoRevokedLeg` when no recorded leg is revoked, and a registry without
   * #73 (the published testnet deployments) has no `abandonTrade` at all.
   * Abandoning with a closing STRUCTURING proof (XIP-1 L2) is ERC-8262 #39 and
   * not offered here.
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
   * The trade's record. Against an ERC-8262 #73 registry it carries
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
   * Where a split trade's recorded legs stand, for the finalize and abort
   * decisions (XIP-2 Execution flow), read at one block.
   *
   * A leg counts as dead only when its attestation was revoked
   * (`isAttestationRevoked`: guardian invalidation or a revoked verifier
   * version). It never calls `isAttestationValid`, which also turns false
   * when a leg's 24-hour attestation expires: that is expected inside a trade
   * whose legs span up to 7 days, and `finalizeTrade` does not check it.
   *
   * - `readyToFinalize`: every leg recorded, none revoked, neither finalized
   *   nor past `expiresAt`; prove the pattern proof and call `finalizeTrade`.
   * - A revoked leg: do not finalize; take the Abort path. Under the XIP-1
   *   target (ERC-8262 #73) a revoked leg blocks `finalizeTrade`, and
   *   `canAbandonWithoutProof` says `abandonTrade(tradeId)` closes the trade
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
    const revokedFlags = await Promise.all(
      recorded.map((leg) => oracle.isAttestationRevoked(leg.proofHash)),
    );
    const revoked = recorded.filter((_, i) => revokedFlags[i]);
    const complete = settlement.settledCount === settlement.subTradeCount;
    // The registry refuses records and finalize once block.timestamp > expiresAt.
    const expired = settlement.expired || block.timestamp > settlement.expiresAt;
    const abandoned = settlement.abandoned === true;
    const closed = settlement.finalized || settlement.expired || abandoned;
    return {
      settlement,
      recorded,
      revoked,
      complete,
      expired,
      abandoned,
      readyToFinalize: complete && revoked.length === 0 && !expired && !closed,
      // #73's abandonTrade works before or after expiresAt, until expireTrade runs.
      canAbandonWithoutProof: settlement.abandoned !== undefined && revoked.length > 0 && !closed,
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
