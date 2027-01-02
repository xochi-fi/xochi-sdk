import { getAddress, isAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  CANTON_COIN,
  STABLE_SYMBOLS,
  SUPPORTED_CHAIN_IDS,
  TOKEN_DECIMALS,
  TOKENS,
  TRON_CHAIN_ID,
  TRON_USDT,
  USDC_ADDRESSES,
  USDC_E_ADDRESSES,
  WETH_ADDRESSES,
  advertisedRoute,
  findTokenByAddress,
  findTokenBySymbol,
  getTokenDecimals,
  getTokenInfoByAddress,
  getTokenInfoForChain,
  isStableSymbol,
  tradedToken,
  parseCapabilities,
  tokenLabel,
  type ChainId,
} from "../index.js";

it("labels only bridged USDC for display", () => {
  expect(tokenLabel("USDC_E")).toBe("USDC.e");
  for (const symbol of ["USDC", "USDG", "OTHER_E"]) expect(tokenLabel(symbol)).toBe(symbol);
});

const DAI_BY_CHAIN = [
  [1, "0x6B175474E89094C44Da98b954EedeAC495271d0F"],
  [10, "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1"],
  [42161, "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1"],
  [8453, "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb"],
] as const satisfies readonly (readonly [ChainId, string])[];

describe("public token registry", () => {
  it("has metadata for every supported EVM chain", () => {
    expect(new Set(Object.keys(TOKENS).map(Number))).toEqual(new Set(SUPPORTED_CHAIN_IDS));
    for (const chainId of SUPPORTED_CHAIN_IDS) expect(TOKENS[chainId].length).toBeGreaterThan(0);
  });

  it("contains only valid canonically-checksummed EVM addresses", () => {
    for (const [chainId, tokens] of Object.entries(TOKENS)) {
      for (const token of tokens) {
        expect(isAddress(token.address, { strict: true }), `${chainId} ${token.symbol}`).toBe(true);
        expect(getAddress(token.address), `${chainId} ${token.symbol}`).toBe(token.address);
      }
    }
  });

  it.each(DAI_BY_CHAIN)("pins verified DAI metadata on chain %s", (chainId, address) => {
    expect(findTokenBySymbol(chainId, "DAI")).toMatchObject({
      address,
      symbol: "DAI",
      decimals: 18,
    });
    expect(getTokenInfoForChain(address, chainId)).toEqual({ symbol: "DAI", decimals: 18 });
  });
  it("pins Ethereum EURe metadata used by live capability routes", () => {
    const address = "0x39b8B6385416f4cA36a20319F70D28621895279D";
    expect(findTokenBySymbol(1, "EURe")).toEqual({
      address,
      symbol: "EURe",
      name: "Monerium EURe",
      decimals: 18,
    });
    expect(getTokenInfoForChain(address, 1)).toEqual({ symbol: "EURe", decimals: 18 });
  });
  // A missing or wrong row reads a PYUSD fill as an unknown 18-decimal token,
  // off by 10^12 in every amount the activity feed renders.
  it.each([
    [1, "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8"],
    [42161, "0x46850aD61C2B7d64d08c9C754F45254596696984"],
  ] as const)("pins PYUSD metadata on chain %s", (chainId, address) => {
    expect(findTokenBySymbol(chainId, "PYUSD")).toEqual({
      address,
      symbol: "PYUSD",
      name: "PayPal USD",
      decimals: 6,
    });
    expect(getTokenInfoForChain(address.toLowerCase(), chainId)).toEqual({
      symbol: "PYUSD",
      decimals: 6,
    });
  });

  // Circle EURC: 6 decimals everywhere. Names follow on-chain name(), which
  // differs on Ethereum ("Euro Coin") from Base and Arc ("EURC").
  it.each([
    [1, "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c", "Euro Coin"],
    [8453, "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", "EURC"],
    [5042, "0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1", "EURC"],
  ] as const)("pins EURC metadata on chain %s", (chainId, address, name) => {
    expect(findTokenBySymbol(chainId, "EURC")).toEqual({
      address,
      symbol: "EURC",
      name,
      decimals: 6,
    });
    expect(getTokenInfoForChain(address.toLowerCase(), chainId)).toEqual({
      symbol: "EURC",
      decimals: 6,
    });
  });

  // Consumers read Arc USDC as the first Arc row (gas and balance).
  it("lists Arc USDC first, then EURC", () => {
    expect(TOKENS[5042].map((token) => token.symbol)).toEqual(["USDC", "EURC"]);
    expect(USDC_ADDRESSES[5042]).toBe("0x3600000000000000000000000000000000000000");
  });

  it("derives address and decimal lookups from the registry", () => {
    for (const chainId of SUPPORTED_CHAIN_IDS) {
      for (const token of TOKENS[chainId]) {
        expect(findTokenByAddress(chainId, token.address.toUpperCase())).toEqual(token);
        expect(getTokenDecimals(token.address.toUpperCase())).toBe(token.decimals);
        expect(getTokenInfoByAddress(token.address.toUpperCase())).toEqual({
          symbol: token.symbol,
          decimals: token.decimals,
        });
        expect(TOKEN_DECIMALS[token.address.toLowerCase()]).toBe(token.decimals);
      }
    }
    expect(USDC_ADDRESSES[8453]).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(WETH_ADDRESSES[100]).toBeUndefined();
  });

  it("keeps safe fallbacks for missing and unknown addresses", () => {
    expect(getTokenInfoByAddress("")).toEqual({ symbol: "?", decimals: 18 });
    expect(getTokenInfoByAddress("0x1234567890abcdef1234567890abcdef12345678")).toEqual({
      symbol: "0x1234",
      decimals: 18,
    });
    expect(getTokenDecimals("0x1234567890abcdef1234567890abcdef12345678")).toBe(18);
  });

  it("preserves case-sensitive Tron address lookup", () => {
    expect(getTokenInfoForChain(TRON_USDT.address, TRON_CHAIN_ID)).toEqual({
      symbol: "USDT",
      decimals: 6,
    });
    expect(getTokenInfoForChain(TRON_USDT.address.toLowerCase(), TRON_CHAIN_ID)).toBeUndefined();
  });

  it("refuses metadata that is not registered on the named chain", () => {
    const ethereumEure = "0x39b8B6385416f4cA36a20319F70D28621895279D";
    expect(getTokenInfoForChain(ethereumEure, 8453)).toBeUndefined();
    expect(getTokenInfoForChain(ethereumEure, 31337)).toBeUndefined();
    // An untyped caller may hold no address.
    expect(getTokenInfoForChain(undefined as unknown as string, 1)).toBeUndefined();
  });

  it("does not expose inherited object properties as token metadata", () => {
    expect(TOKEN_DECIMALS.__proto__).toBeUndefined();
    expect(getTokenDecimals("constructor")).toBe(18);
    expect(getTokenInfoByAddress("__proto__")).toEqual({ symbol: "__prot", decimals: 18 });
    expect(getTokenInfoForChain("constructor", TRON_CHAIN_ID)).toBeUndefined();
  });

  it("does not advertise a route merely because metadata is registered", () => {
    expect(findTokenBySymbol(8453, "DAI")).toBeDefined();
    const capabilities = parseCapabilities({ routes: [] });
    if (!capabilities) throw new Error("capabilities object did not parse");
    expect(
      advertisedRoute(capabilities, {
        origin: { chainId: 8453, token: "USDC" },
        destination: { kind: "chain", chainId: 8453, token: "DAI" },
      }),
    ).toBeNull();
  });
});

describe("stable symbol vocabulary", () => {
  it("classifies dollar stablecoin wire symbols case-sensitively", () => {
    expect(STABLE_SYMBOLS).toContain("DAI");
    expect(isStableSymbol("USDC")).toBe(true);
    expect(isStableSymbol("DAI")).toBe(true);
    expect(isStableSymbol("EURe")).toBe(false);
    expect(isStableSymbol("usdc")).toBe(false);
  });
});

describe("tradedToken", () => {
  const ETH = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
  const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

  const bridgedUsdc = [
    [10, "0x7F5c764cBc14f9669B88837ca1490cCa17c31607", "USDC_E", 6],
    [137, "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", "USDC_E", 6],
    [42161, "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", "USDC_E", 6],
  ] satisfies [keyof typeof USDC_E_ADDRESSES, string, string, number][];

  it("exports only the bridged USDC contracts and keeps them outside the registry", () => {
    expect(Object.isFrozen(USDC_E_ADDRESSES)).toBe(true);
    expect(Object.keys(USDC_E_ADDRESSES)).toEqual(["10", "137", "42161"]);
    for (const [chainId, address, symbol] of bridgedUsdc) {
      expect(USDC_E_ADDRESSES[chainId]).toBe(address);
      expect(USDC_ADDRESSES[chainId]).toBeDefined();
      expect(USDC_ADDRESSES[chainId]).not.toBe(address);
      expect(findTokenBySymbol(chainId, symbol)).toBeUndefined();
      expect(findTokenByAddress(chainId, address)).toBeUndefined();
    }
  });

  // Everything that trades without a `TOKENS`, Tron or Canton row. A venue must hold the same four values.
  it.each([
    ...bridgedUsdc,
    [1, ETH, "ETH", 18],
    [10, ETH, "ETH", 18],
    [8453, ETH, "ETH", 18],
    [42161, ETH, "ETH", 18],
    [4663, ETH, "ETH", 18],
    [8253038, "native", "BTC", 8],
    [792703809, "native", "SOL", 9],
    [792703809, SOLANA_USDC, "USDC", 6],
  ])("holds %i %s to %s with %i decimals", (chainId, address, symbol, decimals) => {
    expect(getTokenInfoForChain(address, chainId)).toBeUndefined();
    expect(tradedToken(chainId, address)).toEqual({ address, symbol, decimals });
    expect(tradedToken(chainId, address, { symbol, decimals })).toBeDefined();
    expect(tradedToken(chainId, address, { symbol: "DAI", decimals })).toBeUndefined();
    expect(tradedToken(chainId, address, { symbol, decimals: decimals + 1 })).toBeUndefined();
    expect(tradedToken(chainId, address, { symbol, decimals: null })).toBeUndefined();
    expect(tradedToken(chainId, `${address.slice(0, -1)}0`)).toBeUndefined();
    // An EVM address in any case is that address; elsewhere the case is part of it.
    const lower = tradedToken(chainId, address.toLowerCase());
    expect(lower?.symbol).toBe(address === SOLANA_USDC ? undefined : symbol);
    expect(tradedToken(100, address)).toBeUndefined();
  });

  it("answers a registry token by chain and address alone, in its chain's own spelling", () => {
    const magic = "0x539bdE0d7Dbd336b79148AA742883198BBF60342";
    expect(tradedToken(42161, magic.toLowerCase())).toMatchObject({
      symbol: "MAGIC",
      decimals: 18,
    });
    expect(tradedToken(8453, magic)).toBeUndefined();
    expect(tradedToken(TRON_CHAIN_ID, TRON_USDT.address)).toBe(TRON_USDT);
    expect(tradedToken(TRON_CHAIN_ID, TRON_USDT.address.toLowerCase())).toBeUndefined();
    expect(tradedToken(792703809, SOLANA_USDC.toLowerCase())).toBeUndefined();
    expect(tradedToken(253340876, CANTON_COIN.address)).toBe(CANTON_COIN);
  });

  it("has native ETH only where ETH is the chain's own asset", () => {
    for (const chainId of [137, 5042, 100]) expect(tradedToken(chainId, ETH)).toBeUndefined();
  });
});
