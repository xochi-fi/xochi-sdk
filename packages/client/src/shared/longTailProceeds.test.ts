import { describe, expect, it } from "vitest";
import { TRUSTED_PROCEEDS_TOKENS, trustedProceedsTokens } from "./longTailProceeds.js";

describe("TRUSTED_PROCEEDS_TOKENS", () => {
  // Pinned so a registry edit that widens the proceeds list shows up in review.
  it("is the registry's inventory symbols, per origin chain", () => {
    expect(TRUSTED_PROCEEDS_TOKENS).toMatchInlineSnapshot(`
      {
        "1": [
          {
            "address": "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
            "decimals": 18,
          },
          {
            "address": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
            "decimals": 6,
          },
          {
            "address": "0xdAC17F958D2ee523a2206206994597C13D831ec7",
            "decimals": 6,
          },
          {
            "address": "0x6B175474E89094C44Da98b954EedeAC495271d0F",
            "decimals": 18,
          },
          {
            "address": "0x39b8B6385416f4cA36a20319F70D28621895279D",
            "decimals": 18,
          },
          {
            "address": "0xB58E61C3098d85632Df34EecfB899A1Ed80921cB",
            "decimals": 18,
          },
          {
            "address": "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8",
            "decimals": 6,
          },
          {
            "address": "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c",
            "decimals": 6,
          },
        ],
        "10": [
          {
            "address": "0x4200000000000000000000000000000000000006",
            "decimals": 18,
          },
          {
            "address": "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
            "decimals": 6,
          },
          {
            "address": "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
            "decimals": 6,
          },
          {
            "address": "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
            "decimals": 18,
          },
        ],
        "100": [
          {
            "address": "0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430",
            "decimals": 18,
          },
        ],
        "137": [
          {
            "address": "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
            "decimals": 18,
          },
          {
            "address": "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
            "decimals": 6,
          },
          {
            "address": "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
            "decimals": 6,
          },
        ],
        "42161": [
          {
            "address": "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
            "decimals": 18,
          },
          {
            "address": "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
            "decimals": 6,
          },
          {
            "address": "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
            "decimals": 6,
          },
          {
            "address": "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
            "decimals": 18,
          },
          {
            "address": "0x0c06cCF38114ddfc35e07427B9424adcca9F44F8",
            "decimals": 18,
          },
          {
            "address": "0x46850aD61C2B7d64d08c9C754F45254596696984",
            "decimals": 6,
          },
        ],
        "4663": [
          {
            "address": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
            "decimals": 18,
          },
          {
            "address": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
            "decimals": 6,
          },
        ],
        "5042": [
          {
            "address": "0x3600000000000000000000000000000000000000",
            "decimals": 6,
          },
          {
            "address": "0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1",
            "decimals": 6,
          },
        ],
        "8453": [
          {
            "address": "0x4200000000000000000000000000000000000006",
            "decimals": 18,
          },
          {
            "address": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            "decimals": 6,
          },
          {
            "address": "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
            "decimals": 6,
          },
          {
            "address": "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
            "decimals": 18,
          },
          {
            "address": "0xD4dD9e2F021BB459D5A5f6c24C12fE09c5D45553",
            "decimals": 18,
          },
          {
            "address": "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42",
            "decimals": 6,
          },
        ],
      }
    `);
  });

  it("lists no RAXOL and no zero address", () => {
    const all = Object.values(TRUSTED_PROCEEDS_TOKENS)
      .flat()
      .map((t) => t!.address);
    expect(all).not.toContain("0xf44702b17d9abD53815F703e772F35E9c71A53af");
    expect(all.every((a) => /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/.test(a))).toBe(true);
  });
});

describe("trustedProceedsTokens", () => {
  const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
  it("lets a host narrow, never widen", () => {
    expect(
      trustedProceedsTokens({
        42161: [ARB_USDC.toLowerCase(), "0x00000000000000000000000000000000DeaDBeef"],
        999: [ARB_USDC],
      }),
    ).toEqual({ 42161: [{ address: ARB_USDC, decimals: 6 }] });
  });

  it("keeps the registry's decimals with every token", () => {
    expect(TRUSTED_PROCEEDS_TOKENS[42161]).toContainEqual({
      address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
      decimals: 18,
    });
  });

  it("is the list itself when the host names none", () => {
    expect(trustedProceedsTokens(undefined)).toBe(TRUSTED_PROCEEDS_TOKENS);
  });
});
