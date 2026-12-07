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
});
