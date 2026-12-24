import { describe, expect, it } from "vitest";
import {
  HELD_MOVE_7702_DELEGATES,
  PIMLICO_ERC20_PAYMASTER_V08,
  SIMPLE_7702_ACCOUNT,
  TRUSTED_7702_DELEGATES,
  TRUSTED_ERC20_PAYMASTERS,
} from "./stealth.js";

describe("held-move pins (Riddler item 633)", () => {
  it("adds Gnosis and Robinhood to the held-move delegates only", () => {
    expect(HELD_MOVE_7702_DELEGATES[100]).toEqual([SIMPLE_7702_ACCOUNT]);
    expect(HELD_MOVE_7702_DELEGATES[4663]).toEqual([SIMPLE_7702_ACCOUNT]);
    expect(TRUSTED_7702_DELEGATES[100]).toBeUndefined();
    expect(TRUSTED_7702_DELEGATES[4663]).toBeUndefined();
  });

  it("covers Base Sepolia (84532) for the staging rehearsal", () => {
    expect(HELD_MOVE_7702_DELEGATES[84532]).toEqual([SIMPLE_7702_ACCOUNT]);
    expect(TRUSTED_ERC20_PAYMASTERS[84532]).toEqual([PIMLICO_ERC20_PAYMASTER_V08]);
  });

  it("pins Pimlico's v0.8 ERC-20 paymaster on the chains Riddler quotes, Base Sepolia included", () => {
    expect(PIMLICO_ERC20_PAYMASTER_V08).toBe("0x888888888888Ec68A58AB8094Cc1AD20Ba3D2402");
    expect(
      Object.keys(TRUSTED_ERC20_PAYMASTERS)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual([1, 10, 100, 137, 4663, 8453, 42161, 84532]);
    for (const pins of Object.values(TRUSTED_ERC20_PAYMASTERS))
      expect(pins).toEqual([PIMLICO_ERC20_PAYMASTER_V08]);
  });
});
