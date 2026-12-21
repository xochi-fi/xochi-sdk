/**
 * `SettlementRegistryClient`: refuses the zero address a registry-off
 * deployment records (ERC-8262 #62), registers an XIP-2 plan under its own
 * jurisdiction and registry (at most 16 legs), reports recorded legs by
 * revocation only, and follows ERC-8262 main's XIP-1 L7 views (`canAbandon`,
 * `unprovableCause`) and keeper duty (`markBlocked`).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionResult,
  http,
  zeroAddress,
  zeroHash,
  TransactionReceiptNotFoundError,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { baseSepolia, foundry } from "viem/chains";
import {
  MAX_TRADE_LIFETIME_SECONDS,
  SETTLEMENT_REGISTRY_ABI,
  SETTLEMENT_REGISTRY_TARGET_ABI,
  SettlementRegistryClient,
  UNPROVABLE_CAUSE,
} from "../src/settlement-registry.js";
import {
  ClosingBlockedTransientlyError,
  ClosingNotBlockedError,
  TradeUnprovableError,
  TransactionRevertedError,
  UnsupportedRegistryError,
  decodeContractError,
} from "../src/errors.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const publicClient = createPublicClient({ chain: foundry, transport: http("http://127.0.0.1:1") });
const REGISTRY = "0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5" as const;
const ORACLE = "0x00000000000000000000000000000000000000AA" as const;
const ROUTER = "0x00000000000000000000000000000000000000bB" as const;
/** A wallet for `markIfBlocked`'s gas estimate; its sends are mocked. */
const wallet = createWalletClient({
  account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  chain: foundry,
  transport: http("http://127.0.0.1:1"),
});
/** The block hash and the transaction hash of the mark in block `n` (`version` > 0: after a reorg). */
const blockHashOf = (n: bigint, version = 0) =>
  `0x${(n * 1000n + BigInt(version)).toString(16).padStart(64, "b")}` as Hex;
const txHashOf = (n: bigint) => `0x${n.toString(16).padStart(64, "e")}` as Hex;

/** A `TradeMarkedBlocked` log: its block, that block's time and the event's fields. */
interface Mark {
  block: bigint;
  timestamp: bigint;
  blockedSince: bigint;
  expiresAt: bigint;
}

/** A twelve-field (ERC-8262 main) or nine-field (pinned) `Settlement` for `tradeId`. */
function settlementOf(tradeId: Hex, target: boolean) {
  return {
    tradeId,
    subject: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const,
    jurisdictionId: 0,
    subTradeCount: 3,
    settledCount: 2,
    createdAt: 500n,
    expiresAt: 500n + 604_800n,
    finalized: false,
    expired: false,
    ...(target ? { lastSettledAt: 3_000n, reportingThreshold: 10_000n, abandoned: false } : {}),
  };
}

describe("SettlementRegistryClient", () => {
  it("refuses a zero registry address, naming the client's chain", () => {
    expect(() => new SettlementRegistryClient(zeroAddress, publicClient)).toThrow(
      "SettlementRegistry not deployed on chain 31337",
    );
  });

  it("names the explicit chain over the public client's", () => {
    expect(
      () => new SettlementRegistryClient(zeroAddress, publicClient, undefined, baseSepolia),
    ).toThrow("SettlementRegistry not deployed on chain 84532");
  });

  it("accepts a non-zero registry address", () => {
    expect(
      () =>
        new SettlementRegistryClient("0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5", publicClient),
    ).not.toThrow();
  });

  // XIP-2 "No split": a one-leg plan never reaches registerTrade, which the
  // registry reverts with InvalidSubTradeCount(1). The client has no wallet, so
  // any attempt to send would throw "WalletClient required".
  describe("registerPlan", () => {
    const registry = new SettlementRegistryClient(REGISTRY, publicClient);
    const tradeId = `0x${"11".repeat(32)}` as const;
    const splitPlan = (jurisdictionId: number, settlementRegistry: Hex = REGISTRY) => ({
      tradeId,
      jurisdictionId,
      subTrades: [
        { index: 0, amount: 1n },
        { index: 1, amount: 1n },
      ],
      config: { settlementRegistry },
    });

    it("sends nothing for a one-leg plan", async () => {
      await expect(
        registry.registerPlan({
          tradeId,
          jurisdictionId: 0,
          subTrades: [{ index: 0, amount: 1n }],
          config: { settlementRegistry: zeroAddress },
        }),
      ).resolves.toBeUndefined();
    });

    it("registers a split plan through registerTrade", async () => {
      await expect(registry.registerPlan(splitPlan(0))).rejects.toThrow(
        "WalletClient required for write operations",
      );
    });

    // Owner decision 2026-12-14: the registry's MAX_SUB_TRADES is 16.
    it("refuses a plan of more than 16 legs before sending", async () => {
      const registerTrade = vi.spyOn(registry, "registerTrade");
      const legs = (n: number) => Array.from({ length: n }, (_, index) => ({ index, amount: 1n }));
      await expect(registry.registerPlan({ ...splitPlan(0), subTrades: legs(17) })).rejects.toThrow(
        "A plan of 17 legs cannot be registered: the registry takes at most 16 (MAX_SUB_TRADES)",
      );
      expect(registerTrade).not.toHaveBeenCalled();
      // 16 legs reach registerTrade (which needs a wallet here).
      await expect(registry.registerPlan({ ...splitPlan(0), subTrades: legs(16) })).rejects.toThrow(
        "WalletClient required for write operations",
      );
    });

    it("refuses a plan made for another registry before sending", async () => {
      const registerTrade = vi.spyOn(registry, "registerTrade");
      await expect(
        registry.registerPlan(splitPlan(0, "0x000000000000000000000000000000000000bEEF")),
      ).rejects.toThrow(
        "The plan was made for SettlementRegistry 0x000000000000000000000000000000000000bEEF",
      );
      expect(registerTrade).not.toHaveBeenCalled();
    });

    // XIP-1 target (ERC-8262 #38): the registry derives the trade id, so the
    // caller uses the id the registry emitted, not the one it sent.
    it("registers under the plan's jurisdiction and returns the trade id the registry emitted", async () => {
      const emitted = `0x${"22".repeat(32)}` as const;
      const registeredLog = (address: Hex, id: Hex) => ({
        address,
        topics: encodeEventTopics({
          abi: SETTLEMENT_REGISTRY_ABI,
          eventName: "TradeRegistered",
          args: {
            tradeId: id,
            subject: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
            jurisdictionId: 1,
          },
        }),
        data: encodeAbiParameters([{ type: "uint8" }], [2]),
      });
      const hash = `0x${"aa".repeat(32)}` as const;
      vi.spyOn(registry, "registerTrade").mockResolvedValue(hash);
      vi.spyOn(publicClient, "waitForTransactionReceipt").mockResolvedValue({
        status: "success",
        logs: [
          registeredLog("0x000000000000000000000000000000000000bEEF", `0x${"33".repeat(32)}`),
          registeredLog(REGISTRY, emitted),
        ],
      } as unknown as TransactionReceipt);

      await expect(registry.registerPlan(splitPlan(1))).resolves.toEqual({
        hash,
        tradeId: emitted,
      });
      expect(registry.registerTrade).toHaveBeenCalledWith(tradeId, 1, 2);
    });
  });

  // A leg attestation expires after 24 h while a trade's legs can span 7 days,
  // so only revocation, never expiry, marks a recorded leg dead.
  describe("legStatus", () => {
    // Fresh per mockChain: the client caches the marks it has read.
    let registry = new SettlementRegistryClient(REGISTRY, publicClient, wallet as never);
    const tradeId = `0x${"11".repeat(32)}` as const;
    const otherTradeId = `0x${"55".repeat(32)}` as const;
    const proofHash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
    const legs = [
      { index: 0, proofHash: proofHash(1), settledAt: 1_000n },
      { index: 1, proofHash: proofHash(2), settledAt: 2_000n },
      { index: 2, proofHash: proofHash(3), settledAt: 3_000n },
    ];

    /**
     * `target`: the registry is ERC-8262 main's, whose `Settlement` carries
     * `abandoned` and which answers `unprovableCause` and `canAbandon`.
     */
    function mockChain(opts: {
      now: bigint;
      settledCount: number;
      expired?: boolean;
      target?: boolean;
      abandoned?: boolean;
      finalized?: boolean;
      expiresAt?: bigint;
      cause?: number;
      canAbandon?: readonly [boolean, number];
      /** `TradeMarkedBlocked` logs of the trade, oldest first. */
      marks?: readonly Mark[];
      /** The resume epoch at a block (default 0 throughout; latest when unnamed). */
      epochAt?: (block: bigint) => bigint;
      /** The latest block (default 42). */
      latest?: bigint;
      /** The RPC refuses an `eth_getLogs` over more blocks than this. */
      logCap?: bigint;
      /** The message of a `logCap` refusal. */
      logCapMessage?: string;
      /** Every `eth_getLogs` fails with this. */
      logError?: Error;
      /** The node serves no block below this one (history expiry). */
      historyFrom?: bigint;
    }) {
      registry = new SettlementRegistryClient(REGISTRY, publicClient, wallet as never);
      const marks = opts.marks ?? [];
      const latest = opts.latest ?? 42n;
      vi.spyOn(publicClient, "getBlock").mockImplementation((async (args?: {
        blockNumber?: bigint;
      }) => {
        if (args?.blockNumber === undefined) return { number: latest, timestamp: opts.now };
        if (opts.historyFrom !== undefined && args.blockNumber < opts.historyFrom) {
          throw new Error("pruned history unavailable");
        }
        const mark = marks.find((m) => m.block === args.blockNumber);
        if (mark) return { number: mark.block, timestamp: mark.timestamp };
        // Other blocks 20 s apart: createdAt 500 is block 25.
        if (args.blockNumber > latest) throw new Error(`unexpected block ${args.blockNumber}`);
        return { number: args.blockNumber, timestamp: args.blockNumber * 20n };
      }) as never);
      vi.spyOn(publicClient, "getLogs").mockImplementation((async (args: {
        fromBlock: bigint;
        toBlock: bigint;
        args: { tradeId: Hex };
      }) => {
        expect([tradeId, otherTradeId]).toContain(args.args.tradeId);
        if (opts.logError) throw opts.logError;
        if (opts.logCap !== undefined && args.toBlock - args.fromBlock + 1n > opts.logCap) {
          throw new Error(
            opts.logCapMessage ?? `eth_getLogs block range too large, max ${opts.logCap} blocks`,
          );
        }
        return marks
          .filter((m) => m.block >= args.fromBlock && m.block <= args.toBlock)
          .map((m) => ({
            blockNumber: m.block,
            blockHash: blockHashOf(m.block),
            transactionHash: txHashOf(m.block),
            removed: false,
            args: { tradeId, cause: 3, blockedSince: m.blockedSince, expiresAt: m.expiresAt },
          }));
      }) as never);
      vi.spyOn(publicClient, "readContract").mockImplementation((async (args: {
        address: Hex;
        functionName: string;
        blockNumber?: bigint;
      }) => {
        if (args.functionName === "oracle") return ORACLE;
        if (args.functionName === "verifier") return ROUTER;
        if (args.functionName === "resumeCount") {
          // The epoch is the Oracle's count plus the router's.
          return args.address === ORACLE
            ? (opts.epochAt ?? (() => 0n))(args.blockNumber ?? latest)
            : 0n;
        }
        expect(args.blockNumber).toBe(latest);
        if (args.functionName === "getSettlement") {
          return {
            tradeId,
            subject: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
            jurisdictionId: 0,
            subTradeCount: 3,
            settledCount: opts.settledCount,
            createdAt: 500n,
            expiresAt: opts.expiresAt ?? 500n + 604_800n,
            finalized: opts.finalized ?? false,
            expired: opts.expired ?? false,
            ...(opts.target
              ? { lastSettledAt: 3_000n, reportingThreshold: 10_000n, abandoned: !!opts.abandoned }
              : {}),
          };
        }
        if (args.functionName === "getSubSettlements") {
          return legs.slice(0, opts.settledCount);
        }
        if (opts.target && args.functionName === "unprovableCause") {
          return opts.cause ?? 0;
        }
        if (opts.target && args.functionName === "canAbandon") {
          return opts.canAbandon ?? [false, 0];
        }
        throw new Error(`unexpected read ${args.functionName}`);
      }) as never);
    }

    function oracle(revoked: Hex[] = [], at = 42n) {
      return {
        isAttestationRevoked: vi.fn(async (hash: Hex, blockNumber?: bigint) => {
          // Read at the same block as the rest of the status.
          expect(blockNumber).toBe(at);
          return revoked.includes(hash);
        }),
        isAttestationValid: vi.fn(async () => false),
      };
    }

    it("is ready to finalize with every leg recorded, even after the legs' attestations expired", async () => {
      // Two days after the last leg: every 24-hour leg attestation has expired.
      mockChain({ now: 3_000n + 2n * 86_400n, settledCount: 3 });
      const o = oracle();

      const status = await registry.legStatus(tradeId, o);

      expect(status).toMatchObject({ complete: true, expired: false, readyToFinalize: true });
      expect(status.recorded.map((leg) => leg.index)).toEqual([0, 1, 2]);
      expect(status.revoked).toEqual([]);
      expect(o.isAttestationRevoked).toHaveBeenCalledTimes(3);
      expect(o.isAttestationValid).not.toHaveBeenCalled();
    });

    it("reports revoked legs, which block finalizing", async () => {
      mockChain({ now: 4_000n, settledCount: 3 });
      const o = oracle([proofHash(2)]);

      const status = await registry.legStatus(tradeId, o);

      expect(status.revoked.map((leg) => leg.index)).toEqual([1]);
      expect(status.readyToFinalize).toBe(false);
      expect(o.isAttestationValid).not.toHaveBeenCalled();
    });

    it("is not ready while legs are missing, nor once the trade is past expiresAt", async () => {
      mockChain({ now: 4_000n, settledCount: 2 });
      expect(await registry.legStatus(tradeId, oracle())).toMatchObject({
        complete: false,
        expired: false,
        readyToFinalize: false,
      });
      vi.restoreAllMocks();

      mockChain({ now: 500n + 604_801n, settledCount: 3 });
      expect(await registry.legStatus(tradeId, oracle())).toMatchObject({
        complete: true,
        expired: true,
        readyToFinalize: false,
      });
    });

    // XIP-2 Abort under the XIP-1 target: the registry's canAbandon decides,
    // for causes 1-3, before or after expiresAt and after expireTrade.
    it("offers abandoning without a proof exactly when the registry's canAbandon is open", async () => {
      mockChain({
        now: 4_000n,
        settledCount: 2,
        target: true,
        cause: UNPROVABLE_CAUSE.REVOKED_LEG,
        canAbandon: [true, 1],
      });
      expect(await registry.legStatus(tradeId, oracle([proofHash(1)]))).toMatchObject({
        abandoned: false,
        readyToFinalize: false,
        unprovableCause: 1,
        canAbandonWithoutProof: true,
        abandonCause: 1,
      });
      // Past expiresAt and after expireTrade: still open (ERC-8262 #73 H-1).
      vi.restoreAllMocks();
      mockChain({
        now: 500n + 604_801n,
        settledCount: 2,
        target: true,
        expired: true,
        cause: 1,
        canAbandon: [true, 1],
      });
      expect(
        (await registry.legStatus(tradeId, oracle([proofHash(1)]))).canAbandonWithoutProof,
      ).toBe(true);
      // Cause 3 before the block outlasted expiresAt: the registry says closed.
      vi.restoreAllMocks();
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, canAbandon: [false, 3] });
      expect(await registry.legStatus(tradeId, oracle())).toMatchObject({
        unprovableCause: 3,
        canAbandonWithoutProof: false,
        abandonCause: 0,
      });
      // Sealed, then the block lifted: live cause 0, abandon still open with the sealed cause.
      vi.restoreAllMocks();
      mockChain({
        now: 500n + 604_801n,
        settledCount: 2,
        target: true,
        cause: 0,
        canAbandon: [true, 3],
      });
      expect(await registry.legStatus(tradeId, oracle())).toMatchObject({
        unprovableCause: 0,
        canAbandonWithoutProof: true,
        abandonCause: 3,
        markBlockedDue: false,
      });
      // The pinned registry has no abandonTrade or L7 views: the trade can only lapse.
      vi.restoreAllMocks();
      mockChain({ now: 4_000n, settledCount: 2 });
      const pinned = await registry.legStatus(tradeId, oracle([proofHash(1)]));
      expect(pinned).toMatchObject({
        abandoned: false,
        canAbandonWithoutProof: false,
        markBlockedDue: false,
      });
      expect(pinned.unprovableCause).toBeUndefined();
    });

    it("is not ready to finalize while an L7 cause holds, even with every leg recorded", async () => {
      mockChain({ now: 4_000n, settledCount: 3, target: true, cause: 3 });
      expect(await registry.legStatus(tradeId, oracle())).toMatchObject({
        complete: true,
        readyToFinalize: false,
        unprovableCause: 3,
        markBlockedDue: true,
      });
      vi.restoreAllMocks();
      mockChain({ now: 4_000n, settledCount: 3, target: true, cause: 0 });
      expect((await registry.legStatus(tradeId, oracle())).readyToFinalize).toBe(true);
    });

    // markBlocked can push expiresAt past createdAt + 14 days (up to 90 days):
    // the client reads expiresAt and never caches a maximum.
    it("follows an expiresAt that markBlocked moved past createdAt + 14 days", async () => {
      const day = 86_400n;
      const expiresAt = 500n + 14n * day + day / 2n;
      mockChain({ now: 500n + 14n * day + 1n, settledCount: 3, target: true, expiresAt });
      expect(await registry.legStatus(tradeId, oracle())).toMatchObject({
        expired: false,
        readyToFinalize: true,
      });
      vi.restoreAllMocks();
      mockChain({ now: expiresAt + 1n, settledCount: 3, target: true, expiresAt });
      expect(await registry.legStatus(tradeId, oracle())).toMatchObject({
        expired: true,
        readyToFinalize: false,
      });
      expect(MAX_TRADE_LIFETIME_SECONDS).toBe(90 * 86_400);
    });

    // The keeper duty, bounded (XIP-1 L8): before expiresAt a first mark, one
    // per resume and one per day of extension; past it one seal, any cause.
    // createdAt 500, expiresAt 605,300 unless moved; the block read is 42.
    const DAY = 86_400n;
    const marked = 3_900n + 604_800n; // expiresAt after a mark at 3,900
    const sameEpochMark = {
      block: 40n,
      timestamp: 3_900n,
      blockedSince: 3_900n,
      expiresAt: marked,
    };
    const seal = { block: 41n, timestamp: 605_301n, blockedSince: 3_900n, expiresAt: 605_300n };
    it.each([
      ["no cause before expiresAt", { now: 4_000n, cause: 0 }, undefined],
      [
        "cause 1 before expiresAt, unmarked",
        { now: 4_000n, cause: 1, canAbandon: [true, 1] },
        "first",
      ],
      [
        "cause 2 before expiresAt, unmarked",
        { now: 4_000n, cause: 2, canAbandon: [false, 2] },
        "first",
      ],
      [
        "cause 3 before expiresAt, unmarked",
        { now: 4_000n, cause: 3, canAbandon: [false, 3] },
        "first",
      ],
      [
        "same epoch, already marked: no repeat",
        { now: 4_000n, cause: 3, expiresAt: marked, marks: [sameEpochMark] },
        undefined,
      ],
      [
        "same epoch, a re-mark moves expiresAt by under a day",
        { now: 3_900n + DAY - 1n, cause: 3, expiresAt: marked, marks: [sameEpochMark] },
        undefined,
      ],
      [
        "same epoch, a re-mark moves expiresAt by a day",
        { now: 3_900n + DAY, cause: 3, expiresAt: marked, marks: [sameEpochMark] },
        "extend",
      ],
      [
        "a resume since the last mark",
        {
          now: 4_000n,
          cause: 3,
          expiresAt: marked,
          marks: [sameEpochMark],
          epochAt: (block: bigint) => (block >= 41n ? 1n : 0n),
        },
        "resume",
      ],
      [
        "a resume in the mark's block, before it: one extra mark",
        {
          now: 4_000n,
          cause: 3,
          expiresAt: marked,
          marks: [sameEpochMark],
          epochAt: (block: bigint) => (block >= 40n ? 1n : 0n),
        },
        "resume",
      ],
      [
        "cause 3 past expiresAt, open, unsealed: seal",
        { now: 605_301n, cause: 3, canAbandon: [true, 3] },
        "seal",
      ],
      [
        "cause 2 past expiresAt, open, unsealed: seal",
        { now: 605_301n, cause: 2, canAbandon: [true, 2] },
        "seal",
      ],
      [
        "cause 1 past expiresAt, open, unsealed: seal (any cause)",
        { now: 605_301n, cause: 1, canAbandon: [true, 1] },
        "seal",
      ],
      [
        "sealed, cause still live: no repeat seal",
        { now: 605_400n, cause: 3, canAbandon: [true, 3], marks: [sameEpochMark, seal] },
        undefined,
      ],
      [
        "cause 3 past expiresAt, closed",
        { now: 605_301n, cause: 3, canAbandon: [false, 3] },
        undefined,
      ],
      ["sealed, block lifted", { now: 605_301n, cause: 0, canAbandon: [true, 3] }, undefined],
      ["abandoned", { now: 4_000n, cause: 3, abandoned: true }, undefined],
      ["finalized", { now: 4_000n, cause: 3, finalized: true }, undefined],
    ] as const)("markBlockedDue: %s", async (_case, chain, reason) => {
      mockChain({ settledCount: 2, target: true, ...chain });
      const status = await registry.legStatus(tradeId, oracle());
      expect(status.markBlockedReason).toBe(reason);
      expect(status.markBlockedDue).toBe(reason !== undefined);
    });

    it("reads only the marks after fromBlock, each settled block once and the newest every poll", async () => {
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, expiresAt: marked });
      const policy = { fromBlock: 30n, confirmations: 4n };
      await registry.legStatus(tradeId, oracle(), policy);
      await registry.legStatus(tradeId, oracle(), policy);
      const getLogs = vi.mocked(publicClient.getLogs);
      expect(getLogs.mock.calls.map(([args]) => [args?.fromBlock, args?.toBlock])).toEqual([
        [30n, 38n],
        [39n, 42n],
        [39n, 42n],
      ]);
    });

    it("reads from the trade's createdAt block by default", async () => {
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, expiresAt: marked });
      await registry.legStatus(tradeId, oracle(), { confirmations: 0n });
      const getLogs = vi.mocked(publicClient.getLogs);
      // createdAt 500 is block 25's timestamp.
      expect(getLogs.mock.calls.map(([args]) => [args?.fromBlock, args?.toBlock])).toEqual([
        [25n, 42n],
      ]);
    });

    // N1: an RPC that caps eth_getLogs ranges; the trade spans ~200k blocks.
    describe("on a range-capped RPC", () => {
      const latest = 200_000n;
      const late = { block: 150_000n, timestamp: 3_900n, blockedSince: 3_900n, expiresAt: marked };

      it("pages the scan within the cap and finds a mark far from createdAt", async () => {
        mockChain({
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks: [late],
          latest,
          logCap: 1_000n,
        });
        const status = await registry.legStatus(tradeId, oracle([], latest));
        expect(status.markBlockedDue).toBe(false);
        const ranges = vi
          .mocked(publicClient.getLogs)
          .mock.calls.map(([args]) => [args!.fromBlock as bigint, args!.toBlock as bigint]);
        const served = ranges.filter(([from, to]) => to - from + 1n <= 1_000n);
        // Contiguous from the createdAt block to the latest.
        expect(served[0]![0]).toBe(25n);
        expect(served.at(-1)![1]).toBe(latest);
        for (let i = 1; i < served.length; i++) {
          expect(served[i]![0]).toBe(served[i - 1]![1] + 1n);
        }
        // The refused sizes are learnt once: later polls send capped ranges only.
        vi.mocked(publicClient.getLogs).mockClear();
        await registry.legStatus(tradeId, oracle([], latest));
        for (const [args] of vi.mocked(publicClient.getLogs).mock.calls) {
          expect((args!.toBlock! as bigint) - (args!.fromBlock as bigint) + 1n).toBeLessThanOrEqual(
            1_000n,
          );
        }
      });

      it("reads a first mark as due when unmarked, instead of throwing", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, latest, logCap: 1_000n });
        expect((await registry.legStatus(tradeId, oracle([], latest))).markBlockedReason).toBe(
          "first",
        );
      });

      it("honours a smaller maxLogRange", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, latest });
        await registry.legStatus(tradeId, oracle([], latest), {
          fromBlock: 190_000n,
          maxLogRange: 2_500n,
        });
        const calls = vi.mocked(publicClient.getLogs).mock.calls;
        expect(calls).toHaveLength(Math.ceil(10_001 / 2_500));
        for (const [args] of calls) {
          expect((args!.toBlock! as bigint) - (args!.fromBlock as bigint) + 1n).toBeLessThanOrEqual(
            2_500n,
          );
        }
      });
    });

    // N1: logs that cannot be read at all read as due, never as a throw out of legStatus.
    it.each([
      ["before expiresAt", { now: 4_000n, cause: 3 }, "first"],
      ["past expiresAt, abandon open", { now: 605_301n, cause: 3, canAbandon: [true, 3] }, "seal"],
      [
        "past expiresAt, abandon closed",
        { now: 605_301n, cause: 3, canAbandon: [false, 3] },
        undefined,
      ],
    ] as const)("unreadable logs, %s: conservative reason", async (_case, chain, reason) => {
      mockChain({
        settledCount: 2,
        target: true,
        ...chain,
        logError: new Error("upstream connect error"),
      });
      expect((await registry.legStatus(tradeId, oracle())).markBlockedReason).toBe(reason);
    });

    // R1: -32005 is also what providers throttle with; only a message naming
    // the range or result size shrinks the page.
    it.each([
      ["daily request rate limit exceeded"],
      ["project ID request rate exceeded"],
      ["Request exceeds defined limit."],
      ["limit exceeded"],
      ["Your app has exceeded its compute units per second capacity"],
      // S1: the throttles of the providers the range caps below come from.
      ["daily request count exceeded, request rate limited"], // Infura
      ["request limit reached - reduce calls per second or upgrade your account"], // QuickNode
      ["over rate limit"], // Base and Base Sepolia public RPC
      ["Too Many Requests"], // Sepolia public RPC (publicnode), HTTP 429
      ["exceeded rps limit"],
      ["exceeded maximum requests per second"],
    ])("does not shrink pages for a -32005 %j", async (message) => {
      mockChain({
        now: 4_000n,
        settledCount: 2,
        target: true,
        cause: 3,
        latest: 200_000n,
        logError: Object.assign(new Error(message), { code: -32005 }),
      });
      expect((await registry.legStatus(tradeId, oracle([], 200_000n))).markBlockedReason).toBe(
        "first",
      );
      const calls = vi.mocked(publicClient.getLogs).mock.calls;
      expect(calls).toHaveLength(1);
      expect((calls[0]![0]!.toBlock as bigint) - (calls[0]![0]!.fromBlock as bigint)).toBe(4_999n);
    });

    // S1: each provider's range or result-size cap shrinks the page, whatever
    // else its message names (Alchemy's says "requests"). Texts as the
    // providers document them, not captured live.
    it.each([
      // Alchemy, result size on a paid tier
      [
        "Log response size exceeded. You can make eth_getLogs requests with up to a 2K block range and no limit on the response size, or you can request any block range with a cap of 10K logs in the response. Based on your parameters, this block range should work: [0x2e630, 0x2ee00]",
      ],
      // Alchemy, free tier
      [
        "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range. Based on your parameters, this block range should work: [0x2e630, 0x2e639]",
      ],
      // Infura
      ["query returned more than 10000 results. Try with this block range [0x2e630, 0x2ee00]."],
      // QuickNode
      ["eth_getLogs is limited to a 10,000 range"],
      ["eth_getLogs and eth_newFilter are limited to a 10,000 blocks range"],
      // Base and Base Sepolia public RPC
      ["block range greater than 10000 max"],
      // Sepolia public RPC (publicnode)
      ["exceed maximum block range: 50000"],
      // dRPC, Nethermind
      ["ranges over 10000 blocks are not supported on freetier"],
      ["'eth_getLogs' is limited to 1000 blocks"],
    ])("shrinks pages for the range cap %j", async (message) => {
      mockChain({
        now: 4_000n,
        settledCount: 2,
        target: true,
        cause: 3,
        latest: 200_000n,
        logCap: 1_000n,
        logCapMessage: message,
      });
      await registry.legStatus(tradeId, oracle([], 200_000n), { fromBlock: 190_000n });
      const sizes = vi
        .mocked(publicClient.getLogs)
        .mock.calls.map(([args]) => (args!.toBlock as bigint) - (args!.fromBlock as bigint) + 1n);
      expect(sizes.slice(0, 4)).toEqual([5_000n, 2_500n, 1_250n, 625n]);
    });

    describe("page size (R1)", () => {
      const latest = 200_000n;
      const sizes = () =>
        vi
          .mocked(publicClient.getLogs)
          .mock.calls.map(([args]) => (args!.toBlock as bigint) - (args!.fromBlock as bigint) + 1n);
      const ranges = () =>
        vi
          .mocked(publicClient.getLogs)
          .mock.calls.map(([args]) => [args!.fromBlock as bigint, args!.toBlock as bigint]);

      it("halves no further than maxLogRange / 64, then reads the logs as unreadable", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, latest, logCap: 10n });
        expect((await registry.legStatus(tradeId, oracle([], latest))).markBlockedReason).toBe(
          "first",
        );
        // 5,000 down to 78, then a refusal at the floor ends the poll.
        expect(sizes()).toEqual([5_000n, 2_500n, 1_250n, 625n, 312n, 156n, 78n]);
      });

      it("keeps the smaller size per trade, not for the client", async () => {
        const chain = { now: 4_000n, settledCount: 2, target: true, cause: 3, latest };
        mockChain({ ...chain, logCap: 1_000n });
        await registry.legStatus(tradeId, oracle([], latest), { fromBlock: 190_000n });
        vi.mocked(publicClient.getLogs).mockClear();
        await registry.legStatus(otherTradeId, oracle([], latest), { fromBlock: 190_000n });
        expect(sizes()[0]).toBe(5_000n);
      });

      it("doubles back after 8 pages served in a row", async () => {
        const chain = {
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          latest,
          logCap: 1_000n as bigint | undefined,
        };
        mockChain(chain);
        await registry.legStatus(tradeId, oracle([], latest), { fromBlock: 190_000n });
        expect(sizes()).toContain(625n);
        // The RPC lifts its cap: the size grows back to maxLogRange.
        chain.logCap = undefined;
        vi.mocked(publicClient.getLogs).mockClear();
        await registry.legStatus(tradeId, oracle([], latest), { fromBlock: 100_000n });
        // Full pages only (the last of the stable range and the tail are shorter).
        const grown = sizes().slice(0, -2);
        expect(grown[0]).toBeLessThan(5_000n);
        for (let i = 1; i < grown.length; i++)
          expect(grown[i]).toBeGreaterThanOrEqual(grown[i - 1]!);
        // At most 8 pages at each halved size: 625/1,250, 2,500, then 5,000.
        expect(grown.filter((size) => size < 5_000n).length).toBeLessThanOrEqual(24);
        expect(grown.at(-1)).toBe(5_000n);
      });

      it("keeps each page read, so a failed scan resumes where it stopped", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, latest });
        const getLogs = vi.mocked(publicClient.getLogs).getMockImplementation()!;
        let calls = 0;
        vi.mocked(publicClient.getLogs).mockImplementation((async (args: never) => {
          if (++calls === 4) throw new Error("upstream connect error");
          return getLogs(args);
        }) as never);
        const policy = { fromBlock: 100_000n };
        expect(
          (await registry.legStatus(tradeId, oracle([], latest), policy)).markBlockedReason,
        ).toBe("first");
        expect(ranges()).toHaveLength(4);
        expect(ranges()[3]).toEqual([115_000n, 119_999n]);
        vi.mocked(publicClient.getLogs).mockClear();
        await registry.legStatus(tradeId, oracle([], latest), policy);
        expect(ranges()[0]).toEqual([115_000n, 119_999n]);
      });

      // S4: a provider capped below maxLogRange / 64 (78 blocks).
      it("halves down to a lower minLogRange", async () => {
        const near = {
          block: 199_950n,
          timestamp: 3_900n,
          blockedSince: 3_900n,
          expiresAt: marked,
        };
        const chain = {
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks: [near],
          latest,
          logCap: 10n,
        };
        mockChain(chain);
        // At the default floor the logs stay unreadable.
        expect(
          (await registry.legStatus(tradeId, oracle([], latest), { fromBlock: 199_900n }))
            .markBlockedReason,
        ).toBe("first");
        mockChain(chain);
        vi.mocked(publicClient.getLogs).mockClear();
        expect(
          (
            await registry.legStatus(tradeId, oracle([], latest), {
              fromBlock: 199_900n,
              minLogRange: 10n,
            })
          ).markBlockedDue,
        ).toBe(false);
        // The stable range is 37 blocks: refused down to 39, then 19, served at 10.
        expect(sizes().slice(0, 10)).toEqual([...Array<bigint>(8).fill(37n), 19n, 10n]);
      });

      // S4: a first scan over a long trade, spread over polls.
      it("sends at most maxLogPages requests a poll and resumes on the next", async () => {
        const far = { block: 150_000n, timestamp: 3_900n, blockedSince: 3_900n, expiresAt: marked };
        mockChain({
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks: [far],
          latest,
        });
        const policy = { fromBlock: 100_000n, maxLogPages: 3 };
        expect(
          (await registry.legStatus(tradeId, oracle([], latest), policy)).markBlockedReason,
        ).toBe("first");
        expect(ranges()).toEqual([
          [100_000n, 104_999n],
          [105_000n, 109_999n],
          [110_000n, 114_999n],
        ]);
        vi.mocked(publicClient.getLogs).mockClear();
        await registry.legStatus(tradeId, oracle([], latest), policy);
        expect(ranges()[0]).toEqual([115_000n, 119_999n]);
        expect(ranges()).toHaveLength(3);
        // 20 stable pages and the tail: the seventh poll reads the mark.
        let polls = 2;
        while ((await registry.legStatus(tradeId, oracle([], latest), policy)).markBlockedDue) {
          polls++;
          expect(polls).toBeLessThan(10);
        }
        expect(polls + 1).toBe(7);
      });
    });

    // R3: on a history-expired node the createdAt search reads only blocks
    // near the trade's.
    it("finds the createdAt block on a node without old history, once", async () => {
      mockChain({
        now: 4_000n,
        settledCount: 2,
        target: true,
        cause: 3,
        expiresAt: marked,
        historyFrom: 22n,
        latest: 5_000n,
      });
      await registry.legStatus(tradeId, oracle([], 5_000n), { confirmations: 0n });
      const search = vi.mocked(publicClient.getBlock).mock.calls.length;
      await registry.legStatus(tradeId, oracle([], 5_000n), { confirmations: 0n });
      expect(vi.mocked(publicClient.getLogs).mock.calls.map(([args]) => args?.fromBlock)).toEqual([
        25n,
      ]);
      // The second poll searches nothing: one getBlock (latest) only.
      expect(vi.mocked(publicClient.getBlock).mock.calls.length - search).toBe(1);
    });

    // S2: a read near the head fails because the RPC did, not because history
    // expired: it never moves the scan's first block up to the head.
    describe("a getBlock failure near the head", () => {
      const early = { block: 30n, timestamp: 3_900n, blockedSince: 3_900n, expiresAt: marked };

      /** `getBlock(block)` fails `times` times (every time when omitted). */
      function failBlock(block: bigint, times = Infinity) {
        const getBlock = vi.mocked(publicClient.getBlock).getMockImplementation()!;
        let failures = 0;
        vi.mocked(publicClient.getBlock).mockImplementation((async (args?: {
          blockNumber?: bigint;
        }) => {
          if (args?.blockNumber === block && failures++ < times) {
            throw new Error("upstream connect error");
          }
          return getBlock(args as never);
        }) as never);
      }

      it("is retried: a transient failure neither moves fromBlock nor makes a mark due", async () => {
        mockChain({
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks: [early],
        });
        failBlock(41n, 1);
        const status = await registry.legStatus(tradeId, oracle(), { confirmations: 0n });
        expect(status.markBlockedDue).toBe(false);
        expect(vi.mocked(publicClient.getLogs).mock.calls.map(([args]) => args?.fromBlock)).toEqual(
          [25n],
        );
      });

      it("reads the logs as unreadable for the poll when it persists, never scanning from the head", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, marks: [early] });
        failBlock(41n);
        expect((await registry.legStatus(tradeId, oracle())).markBlockedReason).toBe("first");
        expect(publicClient.getLogs).not.toHaveBeenCalled();
      });

      it("keeps the previous poll's bound, and its progress, while the search is inexact", async () => {
        // Block 24 has expired, so the search never reads the block before 25.
        mockChain({
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks: [early],
          latest: 5_000n,
          historyFrom: 25n,
        });
        expect((await registry.legStatus(tradeId, oracle([], 5_000n))).markBlockedDue).toBe(false);
        expect(vi.mocked(publicClient.getLogs).mock.calls.map(([args]) => args?.fromBlock)).toEqual(
          [25n, 4_937n],
        );
        vi.mocked(publicClient.getLogs).mockClear();
        failBlock(4_999n);
        expect((await registry.legStatus(tradeId, oracle([], 5_000n))).markBlockedDue).toBe(false);
        expect(vi.mocked(publicClient.getLogs).mock.calls.map(([args]) => args?.fromBlock)).toEqual(
          [4_937n],
        );
      });
    });

    it("probes back from the latest block, not from block 0", async () => {
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, latest: 20_000_000n });
      await registry.legStatus(tradeId, oracle([], 20_000_000n), { confirmations: 0n });
      const probed = vi
        .mocked(publicClient.getBlock)
        .mock.calls.map(([args]) => args?.blockNumber)
        .filter((block): block is bigint => block !== undefined);
      expect(probed.slice(0, 3)).toEqual([19_999_999n, 19_999_998n, 19_999_996n]);
      expect(vi.mocked(publicClient.getLogs).mock.calls[0]![0]!.fromBlock).toBe(25n);
    });

    // N4
    it.each([0n, -1n, 604_801n])("refuses extensionStep %s", async (extensionStep) => {
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3 });
      await expect(registry.legStatus(tradeId, oracle(), { extensionStep })).rejects.toThrow(
        RangeError,
      );
      await expect(registry.markIfBlocked(tradeId, oracle(), { extensionStep })).rejects.toThrow(
        RangeError,
      );
    });

    it.each([
      [{ extensionStep: 1n }],
      [{ extensionStep: 604_800n }],
      [{ maxLogRange: 1n, confirmations: 0n }],
      [{ minLogRange: 1n }],
      [{ maxLogRange: 100n, minLogRange: 100n }],
      [{ maxLogPages: 1 }],
    ])("accepts %o", async (policy) => {
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3 });
      expect((await registry.legStatus(tradeId, oracle(), policy)).markBlockedReason).toBe("first");
    });

    it.each([
      [{ maxLogRange: 0n }],
      [{ confirmations: -1n }],
      [{ fromBlock: -1n }],
      [{ minLogRange: 0n }],
      [{ maxLogRange: 100n, minLogRange: 101n }],
      [{ minLogRange: 5_001n }],
      [{ maxLogPages: 0 }],
      [{ maxLogPages: 1.5 }],
      [{ maxLogPages: Number.NaN }],
    ])("refuses %o", async (policy) => {
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3 });
      await expect(registry.legStatus(tradeId, oracle(), policy)).rejects.toThrow(RangeError);
    });

    // N2: a mark inside the confirmation window that a reorg removes is due again.
    it("re-reads marks in the newest confirmations blocks, so a reorged-out mark is due again", async () => {
      const recent = { block: 40n, timestamp: 3_900n, blockedSince: 3_900n, expiresAt: marked };
      mockChain({
        now: 4_000n,
        settledCount: 2,
        target: true,
        cause: 3,
        expiresAt: marked,
        marks: [recent],
      });
      expect((await registry.legStatus(tradeId, oracle())).markBlockedDue).toBe(false);
      // Block 40 reorged: the mark is gone from the canonical logs.
      vi.mocked(publicClient.getLogs).mockResolvedValue([]);
      expect((await registry.legStatus(tradeId, oracle())).markBlockedReason).toBe("first");
    });

    describe("markIfBlocked", () => {
      const hash = `0x${"cd".repeat(32)}` as const;

      /** The receipt of a `markBlocked` mined in `block` (default 43), emitting `event`. */
      function mined(
        status: "success" | "reverted",
        event?: { blockedSince: bigint; expiresAt: bigint },
        block = 43n,
      ): TransactionReceipt {
        const logs = event
          ? [
              {
                address: REGISTRY,
                topics: encodeEventTopics({
                  abi: SETTLEMENT_REGISTRY_TARGET_ABI,
                  eventName: "TradeMarkedBlocked",
                  args: { tradeId },
                }),
                data: encodeAbiParameters(
                  [{ type: "uint8" }, { type: "uint256" }, { type: "uint256" }],
                  [3, event.blockedSince, event.expiresAt],
                ),
                blockNumber: block,
                logIndex: 0,
              },
            ]
          : [];
        return { status, blockNumber: block, blockHash: blockHashOf(block), logs } as never;
      }

      /** Block `block` (default 43) is at `timestamp`. */
      function minedAt(timestamp: bigint, block = 43n) {
        const getBlock = vi.mocked(publicClient.getBlock).getMockImplementation()!;
        vi.mocked(publicClient.getBlock).mockImplementation((async (args?: {
          blockNumber?: bigint;
        }) =>
          args?.blockNumber === block
            ? { number: block, timestamp }
            : getBlock(args as never)) as never);
      }

      /**
       * `markBlocked` sends `hash`; the receipt is `receipt`, found later
       * while `stands()` (a reorg drops it otherwise).
       */
      function sends(receipt: TransactionReceipt, stands: () => boolean = () => true) {
        vi.spyOn(publicClient, "estimateContractGas").mockResolvedValue(100_000n);
        vi.spyOn(publicClient, "waitForTransactionReceipt").mockResolvedValue(receipt);
        vi.spyOn(publicClient, "getTransactionReceipt").mockImplementation((async () => {
          if (!stands()) throw new TransactionReceiptNotFoundError({ hash });
          return receipt;
        }) as never);
        return vi.spyOn(registry, "markBlocked").mockResolvedValue(hash);
      }

      it("sends nothing when no mark is due", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 0 });
        const markBlocked = vi.spyOn(registry, "markBlocked").mockResolvedValue(hash);
        expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
        expect(markBlocked).not.toHaveBeenCalled();
      });

      // H1: a keeper polling every block while the cause holds sends one mark,
      // not one per poll.
      it("waits for the mark, returns its log, and does not mark again on the next polls", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, canAbandon: [false, 3] });
        const markBlocked = sends(
          mined("success", { blockedSince: 4_012n, expiresAt: 4_012n + 604_800n }),
        );
        minedAt(4_012n);

        expect(await registry.markIfBlocked(tradeId, oracle())).toEqual({
          hash,
          blockNumber: 43n,
          reason: "first",
          seal: false,
          cause: 3,
          blockedSince: 4_012n,
          expiresAt: 4_012n + 604_800n,
        });
        expect(markBlocked).toHaveBeenCalledTimes(1);
        // N5: 20% over the estimate, at least 150,000.
        expect(markBlocked).toHaveBeenCalledWith(tradeId, { gas: 150_000n });

        // The next polls see the trade's moved expiresAt and send nothing.
        const getSettlement = vi.spyOn(registry, "getSettlement");
        getSettlement.mockImplementation(async () => ({
          tradeId,
          subject: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
          jurisdictionId: 0,
          subTradeCount: 3,
          settledCount: 2,
          createdAt: 500n,
          expiresAt: 4_012n + 604_800n,
          finalized: false,
          expired: false,
          lastSettledAt: 3_000n,
          reportingThreshold: 10_000n,
          abandoned: false,
        }));
        for (let poll = 0; poll < 20; poll++) {
          expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
        }
        expect(markBlocked).toHaveBeenCalledTimes(1);
      });

      it("reports a seal once, then never seals again", async () => {
        mockChain({
          now: 605_301n,
          settledCount: 2,
          target: true,
          cause: 3,
          canAbandon: [true, 3],
        });
        const markBlocked = sends(mined("success", { blockedSince: 3_900n, expiresAt: 605_300n }));
        minedAt(605_313n);
        expect(await registry.markIfBlocked(tradeId, oracle())).toMatchObject({
          reason: "seal",
          seal: true,
          cause: 3,
        });
        for (let poll = 0; poll < 20; poll++) {
          expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
        }
        expect(markBlocked).toHaveBeenCalledTimes(1);
      });

      // H2: a mark mined reverted (it crossed expiresAt with the abandon
      // closed) is an error, never a hash the keeper takes for a mark.
      it("throws TransactionRevertedError with the replayed registry error when the mark reverted", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, canAbandon: [false, 3] });
        sends(mined("reverted"));
        // Both registries' error; the replay's ABI (the target's) lacks it.
        const data = encodeErrorResult({
          abi: SETTLEMENT_REGISTRY_ABI,
          errorName: "TradeExpiredError",
          args: [tradeId],
        });
        const replay = vi.spyOn(publicClient, "simulateContract").mockImplementation((async () => {
          const transport = custom({
            request: async ({ method }: { method: string }) => {
              if (method === "eth_chainId") return "0x7a69";
              throw Object.assign(new Error("execution reverted"), { code: 3, data });
            },
          });
          return createPublicClient({ chain: foundry, transport }).simulateContract({
            address: REGISTRY,
            abi: SETTLEMENT_REGISTRY_TARGET_ABI,
            functionName: "markBlocked",
            args: [tradeId],
            account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
          });
        }) as never);

        const error = await registry.markIfBlocked(tradeId, oracle()).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TransactionRevertedError);
        expect(error).toMatchObject({ functionName: "markBlocked", txHash: hash });
        expect((error as TransactionRevertedError).revert?.errorName).toBe("TradeExpiredError");
        expect(replay.mock.calls[0]?.[0]).toMatchObject({ blockNumber: 43n });
        // Not recorded as a mark: the next poll is still due.
        expect((await registry.legStatus(tradeId, oracle())).markBlockedReason).toBe("first");
      });

      // N2: the seal's block is reorged out and the transaction dropped.
      it("re-sends a seal a reorg removed", async () => {
        mockChain({
          now: 605_301n,
          settledCount: 2,
          target: true,
          cause: 3,
          canAbandon: [true, 3],
        });
        let canonical = true;
        const markBlocked = sends(
          mined("success", { blockedSince: 3_900n, expiresAt: 605_300n }),
          () => canonical,
        );
        minedAt(605_313n);
        expect(await registry.markIfBlocked(tradeId, oracle())).toMatchObject({ seal: true });
        expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
        canonical = false;
        expect((await registry.legStatus(tradeId, oracle())).markBlockedReason).toBe("seal");
        expect(await registry.markIfBlocked(tradeId, oracle())).toMatchObject({ seal: true });
        expect(markBlocked).toHaveBeenCalledTimes(2);
      });

      // N2: a mark re-included in another block counts only where it now is.
      it("drops a mark whose receipt moved to another block", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, canAbandon: [false, 3] });
        const receipt = mined("success", { blockedSince: 4_012n, expiresAt: 4_012n + 604_800n });
        sends(receipt);
        minedAt(4_012n);
        await registry.markIfBlocked(tradeId, oracle());
        vi.mocked(publicClient.getTransactionReceipt).mockResolvedValue({
          ...receipt,
          blockHash: blockHashOf(43n, 1),
        } as never);
        expect((await registry.legStatus(tradeId, oracle())).markBlockedReason).toBe("first");
      });

      // N3: a node without historical state cannot say which epoch a mark
      // followed; the keeper re-marks once, then trusts its own epoch.
      it("re-marks at most once when the mark's epoch is unreadable", async () => {
        const old = { block: 30n, timestamp: 3_900n, blockedSince: 3_900n, expiresAt: marked };
        mockChain({
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks: [old],
          epochAt: (block) => {
            if (block !== 42n) throw new Error("missing trie node");
            return 0n;
          },
        });
        // Mined in block 45: its parent's state is unreadable too.
        const markBlocked = sends(
          mined("success", { blockedSince: 3_900n, expiresAt: marked }, 45n),
        );
        minedAt(4_012n, 45n);
        expect(await registry.markIfBlocked(tradeId, oracle())).toMatchObject({ reason: "resume" });
        for (let poll = 0; poll < 10; poll++) {
          expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
        }
        expect(markBlocked).toHaveBeenCalledTimes(1);
      });

      // R2: two keepers on nodes without historical state. The registry keeps
      // blockedSince within an epoch, so the other keeper's newer mark with the
      // same blockedSince inherits this keeper's known epoch: no re-mark loop.
      it("reads another keeper's mark with a known blockedSince as the same epoch", async () => {
        const marks: Mark[] = [
          { block: 30n, timestamp: 3_900n, blockedSince: 3_900n, expiresAt: marked },
        ];
        mockChain({
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks,
          epochAt: (block) => {
            if (block !== 42n) throw new Error("missing trie node");
            return 0n;
          },
        });
        // This keeper re-marks once for the unknown epoch (block 41) ...
        const markBlocked = sends(
          mined("success", { blockedSince: 3_900n, expiresAt: marked }, 41n),
        );
        minedAt(3_990n, 41n);
        expect(await registry.markIfBlocked(tradeId, oracle())).toMatchObject({ reason: "resume" });
        // ... then the other keeper, which could not read this one's epoch either, marks at 42.
        marks.push({ block: 42n, timestamp: 4_000n, blockedSince: 3_900n, expiresAt: marked });
        for (let poll = 0; poll < 5; poll++) {
          expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
        }
        expect(markBlocked).toHaveBeenCalledTimes(1);
      });

      // S3: a resume, then this keeper's mark in the same second as the
      // pre-resume mark (same blockedSince), on a node without historical
      // state. A reorg removes the own mark; its epoch must not pass to the
      // older mark, or the resume mark due again is never sent.
      it("forgets a reorged own mark's epoch, so the older mark with its blockedSince reads as a resume", async () => {
        const before = { block: 30n, timestamp: 3_900n, blockedSince: 3_900n, expiresAt: marked };
        mockChain({
          now: 4_000n,
          settledCount: 2,
          target: true,
          cause: 3,
          expiresAt: marked,
          marks: [before],
          epochAt: (block) => {
            if (block !== 42n) throw new Error("missing trie node");
            return 1n;
          },
        });
        let canonical = true;
        const markBlocked = sends(
          mined("success", { blockedSince: 3_900n, expiresAt: marked }, 41n),
          () => canonical,
        );
        minedAt(3_900n, 41n);
        expect(await registry.markIfBlocked(tradeId, oracle())).toMatchObject({ reason: "resume" });
        expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
        canonical = false;
        expect((await registry.legStatus(tradeId, oracle())).markBlockedReason).toBe("resume");
        canonical = true;
        expect(await registry.markIfBlocked(tradeId, oracle())).toMatchObject({ reason: "resume" });
        expect(markBlocked).toHaveBeenCalledTimes(2);
      });

      // N5
      it("pads a large estimate by 20%", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, canAbandon: [false, 3] });
        const markBlocked = sends(
          mined("success", { blockedSince: 4_012n, expiresAt: 4_012n + 604_800n }),
        );
        vi.mocked(publicClient.estimateContractGas).mockResolvedValue(200_000n);
        minedAt(4_012n);
        await registry.markIfBlocked(tradeId, oracle());
        expect(markBlocked).toHaveBeenCalledWith(tradeId, { gas: 240_000n });
      });

      // N7
      it("sends one mark for overlapping polls of one trade", async () => {
        mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, canAbandon: [false, 3] });
        const markBlocked = sends(
          mined("success", { blockedSince: 4_012n, expiresAt: 4_012n + 604_800n }),
        );
        minedAt(4_012n);
        const [a, b] = await Promise.all([
          registry.markIfBlocked(tradeId, oracle()),
          registry.markIfBlocked(tradeId, oracle()),
        ]);
        expect(a?.reason).toBe("first");
        expect(b).toBeUndefined();
        expect(markBlocked).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      ["abandoned", { abandoned: true }],
      ["expired", { expired: true }],
      ["finalized", { finalized: true }],
    ] as const)("never finalizes a trade already %s", async (_closed, flags) => {
      mockChain({ now: 4_000n, settledCount: 3, target: true, ...flags });
      expect((await registry.legStatus(tradeId, oracle())).readyToFinalize).toBe(false);
    });
  });

  // ERC-8262 main (#73) appends three fields to Settlement; the pinned registry
  // returns nine. Decoded for real through a JSON-RPC transport.
  describe("getSettlement", () => {
    const tradeId = `0x${"22".repeat(32)}` as const;
    const settlement = {
      tradeId,
      subject: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      jurisdictionId: 1,
      subTradeCount: 3,
      settledCount: 2,
      createdAt: 500n,
      expiresAt: 500n + 604_800n,
      finalized: false,
      expired: false,
    } as const;

    function clientReturning(data: Hex): { client: SettlementRegistryClient; calls: () => number } {
      let calls = 0;
      const transport = custom({
        request: async ({ method }: { method: string }) => {
          if (method === "eth_call") {
            calls++;
            return data;
          }
          if (method === "eth_chainId") return "0x7a69";
          throw new Error(`unexpected ${method}`);
        },
      });
      const client = createPublicClient({ chain: foundry, transport });
      return { client: new SettlementRegistryClient(REGISTRY, client), calls: () => calls };
    }

    it("reads the pinned registry's nine-field Settlement, the #73 fields undefined", async () => {
      const { client, calls } = clientReturning(
        encodeFunctionResult({
          abi: SETTLEMENT_REGISTRY_ABI,
          functionName: "getSettlement",
          result: settlement,
        }),
      );
      const read = await client.getSettlement(tradeId);
      expect(read).toEqual(settlement);
      expect(read.abandoned).toBeUndefined();
      expect(calls()).toBe(2);
    });

    it("reads #73's twelve-field Settlement in one call", async () => {
      const target = {
        ...settlement,
        lastSettledAt: 3_000n,
        reportingThreshold: 10_000n,
        abandoned: true,
      };
      const { client, calls } = clientReturning(
        encodeFunctionResult({
          abi: SETTLEMENT_REGISTRY_TARGET_ABI,
          functionName: "getSettlement",
          result: target,
        }),
      );
      expect(await client.getSettlement(tradeId)).toEqual(target);
      expect(calls()).toBe(1);
    });
  });

  it("abandonTrade sends #73's abandonTrade(tradeId, 0, 0x): no proof", async () => {
    const tradeId = `0x${"33".repeat(32)}` as const;
    let sent: { to?: Hex; data?: Hex } | undefined;
    const transport = custom({
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        if (method === "eth_chainId") return "0x7a69";
        if (method === "eth_sendTransaction") {
          sent = (params as [{ to: Hex; data: Hex }])[0];
          return `0x${"ab".repeat(32)}`;
        }
        throw new Error(`unexpected ${method}`);
      },
    });
    const wallet = createWalletClient({
      account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      chain: foundry,
      transport,
    });
    const client = new SettlementRegistryClient(REGISTRY, publicClient, wallet as never, foundry);
    vi.spyOn(client, "getSettlement").mockResolvedValue(settlementOf(tradeId, true));

    expect(await client.abandonTrade(tradeId)).toBe(`0x${"ab".repeat(32)}`);
    expect(sent?.to?.toLowerCase()).toBe(REGISTRY.toLowerCase());
    expect(decodeFunctionData({ abi: SETTLEMENT_REGISTRY_TARGET_ABI, data: sent!.data! })).toEqual({
      functionName: "abandonTrade",
      args: [tradeId, zeroHash, "0x"],
    });
  });

  describe("XIP-1 L7 calls (ERC-8262 main)", () => {
    const tradeId = `0x${"44".repeat(32)}` as const;

    function walletRecording(): {
      client: SettlementRegistryClient;
      sent: () => { to?: Hex; data?: Hex } | undefined;
    } {
      let sent: { to?: Hex; data?: Hex } | undefined;
      const transport = custom({
        request: async ({ method, params }: { method: string; params?: unknown[] }) => {
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_sendTransaction") {
            sent = (params as [{ to: Hex; data: Hex }])[0];
            return `0x${"ab".repeat(32)}`;
          }
          throw new Error(`unexpected ${method}`);
        },
      });
      const wallet = createWalletClient({
        account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        chain: foundry,
        transport,
      });
      return {
        client: new SettlementRegistryClient(REGISTRY, publicClient, wallet as never, foundry),
        sent: () => sent,
      };
    }

    function readerReturning(data: Hex): SettlementRegistryClient {
      const transport = custom({
        request: async ({ method }: { method: string }) => {
          if (method === "eth_call") return data;
          if (method === "eth_chainId") return "0x7a69";
          throw new Error(`unexpected ${method}`);
        },
      });
      return new SettlementRegistryClient(
        REGISTRY,
        createPublicClient({ chain: foundry, transport }),
      );
    }

    it("markBlocked sends markBlocked(tradeId)", async () => {
      const { client, sent } = walletRecording();
      vi.spyOn(client, "getSettlement").mockResolvedValue(settlementOf(tradeId, true));
      expect(await client.markBlocked(tradeId)).toBe(`0x${"ab".repeat(32)}`);
      expect(sent()?.to?.toLowerCase()).toBe(REGISTRY.toLowerCase());
      expect(
        decodeFunctionData({ abi: SETTLEMENT_REGISTRY_TARGET_ABI, data: sent()!.data! }),
      ).toEqual({ functionName: "markBlocked", args: [tradeId] });
    });

    it.each(["markBlocked", "abandonTrade"] as const)(
      "%s refuses a registry without it (nine-field Settlement) before sending",
      async (call) => {
        const { client, sent } = walletRecording();
        const probe = vi
          .spyOn(client, "getSettlement")
          .mockResolvedValue(settlementOf(tradeId, false));
        await expect(client[call](tradeId)).rejects.toBeInstanceOf(UnsupportedRegistryError);
        await expect(client[call](tradeId)).rejects.toThrow(
          `${call} requires an ERC-8262 main registry`,
        );
        expect(sent()).toBeUndefined();
        expect(probe).toHaveBeenCalledTimes(1);
      },
    );

    it("canAbandon decodes (open, cause)", async () => {
      const client = readerReturning(
        encodeFunctionResult({
          abi: SETTLEMENT_REGISTRY_TARGET_ABI,
          functionName: "canAbandon",
          result: [true, 2],
        }),
      );
      expect(await client.canAbandon(tradeId)).toEqual({ open: true, cause: 2 });
    });

    it("unprovableCause decodes the raw cause", async () => {
      const client = readerReturning(
        encodeFunctionResult({
          abi: SETTLEMENT_REGISTRY_TARGET_ABI,
          functionName: "unprovableCause",
          result: 3,
        }),
      );
      expect(await client.unprovableCause(tradeId)).toBe(3);
    });

    it("legProofTrade decodes the trade a leg proof backs", async () => {
      const client = readerReturning(
        encodeFunctionResult({
          abi: SETTLEMENT_REGISTRY_TARGET_ABI,
          functionName: "legProofTrade",
          result: tradeId,
        }),
      );
      expect(await client.legProofTrade(`0x${"55".repeat(32)}`)).toBe(tradeId);
    });

    // The ABI the client decodes reverts with: NoRevokedLeg is gone on main.
    it("carries main's L7 errors and not the withdrawn NoRevokedLeg", () => {
      const errors = SETTLEMENT_REGISTRY_TARGET_ABI.filter((item) => item.type === "error").map(
        (item) => item.name,
      );
      expect(errors).toEqual(
        expect.arrayContaining([
          "TradeUnprovable",
          "ClosingBlockedTransiently",
          "ClosingNotBlocked",
        ]),
      );
      expect(errors).not.toContain("NoRevokedLeg");
    });

    // viem decodes a revert only against the call's ABI: recordSubSettlement is
    // sent with the pinned ABI, which lacks TradeUnprovable, so the decoder
    // falls back to the raw revert data and the caller's ABI.
    it("decodes an error the call's own ABI lacks from the raw revert data", async () => {
      const data = encodeErrorResult({
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        errorName: "TradeUnprovable",
        args: [tradeId, 2],
      });
      const transport = custom({
        request: async ({ method }: { method: string }) => {
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_call") {
            throw Object.assign(new Error("execution reverted"), { code: 3, data });
          }
          throw new Error(`unexpected ${method}`);
        },
      });
      let caught: unknown;
      try {
        await createPublicClient({ chain: foundry, transport }).simulateContract({
          address: REGISTRY,
          abi: SETTLEMENT_REGISTRY_ABI,
          functionName: "recordSubSettlement",
          args: [tradeId, 0, zeroHash],
          account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        });
      } catch (error) {
        caught = error;
      }
      expect(decodeContractError(caught, SETTLEMENT_REGISTRY_ABI)?.errorName).toBe("UnknownRevert");
      const decoded = decodeContractError(caught, [
        ...SETTLEMENT_REGISTRY_ABI,
        ...SETTLEMENT_REGISTRY_TARGET_ABI,
      ]);
      expect(decoded).toBeInstanceOf(TradeUnprovableError);
      expect((decoded as TradeUnprovableError).cause).toBe(2);
    });

    it.each([
      ["TradeUnprovable", [tradeId, 3], TradeUnprovableError],
      ["ClosingBlockedTransiently", [tradeId, 2], ClosingBlockedTransientlyError],
      ["ClosingNotBlocked", [tradeId], ClosingNotBlockedError],
    ] as const)("decodes %s to its typed error", async (errorName, args, ErrorClass) => {
      const data = encodeErrorResult({
        abi: SETTLEMENT_REGISTRY_TARGET_ABI,
        errorName,
        args: args as never,
      });
      const transport = custom({
        request: async ({ method }: { method: string }) => {
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_call") {
            throw Object.assign(new Error("execution reverted"), { code: 3, data });
          }
          throw new Error(`unexpected ${method}`);
        },
      });
      const client = createPublicClient({ chain: foundry, transport });
      let caught: unknown;
      try {
        await client.simulateContract({
          address: REGISTRY,
          abi: SETTLEMENT_REGISTRY_TARGET_ABI,
          functionName: "markBlocked",
          args: [tradeId],
          account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        });
      } catch (error) {
        caught = error;
      }
      const decoded = decodeContractError(caught, SETTLEMENT_REGISTRY_TARGET_ABI);
      expect(decoded).toBeInstanceOf(ErrorClass);
      expect(decoded?.args).toEqual(args.map((a) => a));
      if (args.length === 2) {
        expect((decoded as TradeUnprovableError).cause).toBe(args[1]);
      }
    });
  });
});
