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
  decodeContractError,
} from "../src/errors.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const publicClient = createPublicClient({ chain: foundry, transport: http("http://127.0.0.1:1") });
const REGISTRY = "0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5" as const;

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
    const registry = new SettlementRegistryClient(REGISTRY, publicClient);
    const tradeId = `0x${"11".repeat(32)}` as const;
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
    }) {
      vi.spyOn(publicClient, "getBlock").mockResolvedValue({
        number: 42n,
        timestamp: opts.now,
      } as never);
      vi.spyOn(publicClient, "readContract").mockImplementation((async (args: {
        functionName: string;
        blockNumber?: bigint;
      }) => {
        expect(args.blockNumber).toBe(42n);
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

    function oracle(revoked: Hex[] = []) {
      return {
        isAttestationRevoked: vi.fn(async (hash: Hex) => revoked.includes(hash)),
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

    // The keeper duty: mark on any cause before expiresAt; seal an open cause
    // 2 or 3 abandon at the first block past it.
    it.each([
      ["no cause before expiresAt", { now: 4_000n, cause: 0 }, false],
      ["cause 1 before expiresAt", { now: 4_000n, cause: 1, canAbandon: [true, 1] }, true],
      ["cause 2 before expiresAt", { now: 4_000n, cause: 2, canAbandon: [false, 2] }, true],
      ["cause 3 before expiresAt", { now: 4_000n, cause: 3, canAbandon: [false, 3] }, true],
      [
        "cause 3 past expiresAt, open: seal",
        { now: 605_301n, cause: 3, canAbandon: [true, 3] },
        true,
      ],
      [
        "cause 2 past expiresAt, open: seal",
        { now: 605_301n, cause: 2, canAbandon: [true, 2] },
        true,
      ],
      [
        "cause 3 past expiresAt, closed",
        { now: 605_301n, cause: 3, canAbandon: [false, 3] },
        false,
      ],
      [
        "cause 1 past expiresAt: permanent",
        { now: 605_301n, cause: 1, canAbandon: [true, 1] },
        false,
      ],
      ["sealed, block lifted", { now: 605_301n, cause: 0, canAbandon: [true, 3] }, false],
      ["abandoned", { now: 4_000n, cause: 3, abandoned: true }, false],
      ["finalized", { now: 4_000n, cause: 3, finalized: true }, false],
    ] as const)("markBlockedDue: %s", async (_case, chain, due) => {
      mockChain({ settledCount: 2, target: true, ...chain });
      expect((await registry.legStatus(tradeId, oracle())).markBlockedDue).toBe(due);
    });

    it("markIfBlocked sends markBlocked only when due, and says whether it seals", async () => {
      const hash = `0x${"cd".repeat(32)}` as const;
      const markBlocked = vi.spyOn(registry, "markBlocked").mockResolvedValue(hash);
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 0 });
      expect(await registry.markIfBlocked(tradeId, oracle())).toBeUndefined();
      expect(markBlocked).not.toHaveBeenCalled();

      vi.restoreAllMocks();
      const mark = vi.spyOn(registry, "markBlocked").mockResolvedValue(hash);
      mockChain({ now: 4_000n, settledCount: 2, target: true, cause: 3, canAbandon: [false, 3] });
      expect(await registry.markIfBlocked(tradeId, oracle())).toEqual({
        hash,
        seal: false,
        cause: 3,
      });
      expect(mark).toHaveBeenCalledWith(tradeId);

      vi.restoreAllMocks();
      const seal = vi.spyOn(registry, "markBlocked").mockResolvedValue(hash);
      mockChain({ now: 605_301n, settledCount: 2, target: true, cause: 3, canAbandon: [true, 3] });
      expect(await registry.markIfBlocked(tradeId, oracle())).toEqual({
        hash,
        seal: true,
        cause: 3,
      });
      expect(seal).toHaveBeenCalledWith(tradeId);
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
      expect(await client.markBlocked(tradeId)).toBe(`0x${"ab".repeat(32)}`);
      expect(sent()?.to?.toLowerCase()).toBe(REGISTRY.toLowerCase());
      expect(
        decodeFunctionData({ abi: SETTLEMENT_REGISTRY_TARGET_ABI, data: sent()!.data! }),
      ).toEqual({ functionName: "markBlocked", args: [tradeId] });
    });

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
