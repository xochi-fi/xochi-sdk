/**
 * `SettlementRegistryClient`: refuses the zero address a registry-off
 * deployment records (ERC-8262 #62), registers an XIP-2 plan under its own
 * jurisdiction and registry, and reports recorded legs by revocation only.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  encodeAbiParameters,
  encodeEventTopics,
  http,
  zeroAddress,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { baseSepolia, foundry } from "viem/chains";
import { SETTLEMENT_REGISTRY_ABI, SettlementRegistryClient } from "../src/settlement-registry.js";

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

    it("returns the revoked legs, asking isAttestationRevoked and never isAttestationValid", async () => {
      vi.spyOn(registry, "getSubSettlements").mockResolvedValue([
        { index: 0, proofHash: proofHash(1), settledAt: 1n },
        { index: 1, proofHash: proofHash(2), settledAt: 2n },
        { index: 2, proofHash: proofHash(3), settledAt: 3n },
      ]);
      const oracle = {
        isAttestationRevoked: vi.fn(async (hash: Hex) => hash === proofHash(2)),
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
  });
});
