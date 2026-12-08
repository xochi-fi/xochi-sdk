/**
 * `SettlementRegistryClient` refuses the zero address a registry-off
 * deployment records (ERC-8262 #62), instead of sending calls to it.
 */

import { describe, expect, it } from "vitest";
import { createPublicClient, http, zeroAddress } from "viem";
import { baseSepolia, foundry } from "viem/chains";
import { SettlementRegistryClient } from "../src/settlement-registry.js";

const publicClient = createPublicClient({ chain: foundry, transport: http("http://127.0.0.1:1") });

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
    const registry = new SettlementRegistryClient(
      "0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5",
      publicClient,
    );
    const tradeId = `0x${"11".repeat(32)}` as const;

    it("sends nothing for a one-leg plan", async () => {
      await expect(
        registry.registerPlan({ tradeId, subTrades: [{ index: 0, amount: 1n }] }, 0),
      ).resolves.toBeUndefined();
    });

    it("registers a split plan through registerTrade", async () => {
      const subTrades = [
        { index: 0, amount: 1n },
        { index: 1, amount: 1n },
      ];
      await expect(registry.registerPlan({ tradeId, subTrades }, 0)).rejects.toThrow(
        "WalletClient required for write operations",
      );
    });
  });
});
