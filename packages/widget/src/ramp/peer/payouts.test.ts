import { describe, expect, it } from "vitest";
import { atomic, type RampIntent } from "@xochi/client";
import type { Config } from "wagmi";
import { createLiveMakerSDK, createLiveOfframpPort, payoutCurrencies } from "../offramp/port.js";
import { decodeFunctionData, getAddress, zeroAddress } from "viem";
import { getContracts } from "@zkp2p/sdk";
import { peerConfiguration } from "./discovery.js";
import { normalizePeerMakerEvidence } from "./maker.js";
import { minimumPayout } from "./marketRate.js";
import { paysOut } from "./payouts.js";
import { createSDKMakerIO } from "./sdkMaker.js";

const config = peerConfiguration({ environment: "production" });
const { rails, settlement } = config;
const escrowAbi = getContracts(8453, "production").abis.escrowV2!;
const maker = "0x000000000000000000000000000000000000dEaD";

const cashOut = (currency: string, usdc = "25000000"): RampIntent => ({
  contract_version: "ramp/1",
  kind: "intent",
  direction: "offramp",
  fiat: { kind: "fiat", currency, decimals: 6 },
  crypto: settlement,
  exact: { side: "crypto", money: { asset: settlement, atomic: atomic(usdc) } },
  recipient: maker,
});

/**
 * Read on Base, 2026-12-26: Peer's escrow lists each pair (getDepositCurrencyListed), its rate
 * adapter, and Chainlink's EUR / USD and GBP / USD feeds (`description()`).
 */
const LIVE = {
  adapter: "0xfC81D1b5841E697973AF3072fC8E03aF76cb39ef",
  feeds: {
    EUR: "0xc91D87E81faB8f93699ECf7Ee9B44D11e1D53F0F",
    GBP: "0xCceA6576904C118037695eB71195a5425E69Fa15",
  } as Partial<Record<string, string>>,
  methods: {
    revolut: "0x617f88ab82b5c1b014c539f7e75121427f0bb50a4c58b187a238531e7d58605d",
    wise: "0x554a007c2217df766b977723b276671aee5ebb4adaea0edb6433c88b3e61dac5",
  },
  currencies: {
    USD: "0xc4ae21aac0c6549d71dd96035b7e0bdb6c79ebdba8891b666115bc976d16a29e",
    EUR: "0xfff16d60be267153303bbfa66e593fb8d06e24ea5ef24b6acca5224c2ca6b907",
    GBP: "0x90832e2dc3221e4d56977c1aa8f6a6706b9ad6542fbbdaac13097d0fa5e42e67",
  },
} as const;

describe("payout currencies per app", () => {
  it.each([
    ["revolut", ["USD", "EUR", "GBP"]],
    ["wise", ["USD", "EUR", "GBP"]],
    ["venmo", ["USD"]],
    ["cashapp", ["USD"]],
    ["zelle", ["USD"]],
    ["xmoney", ["USD"]],
    ["chime", ["USD"]],
    // In Peer's catalog for USD, but not named here.
    ["paypal", []],
    ["monzo", []],
    ["unlisted", []],
  ])("%s pays %j", (rail, currencies) => {
    expect(payoutCurrencies(rail)).toEqual(currencies);
  });

  it("filters by app in the live port", () => {
    expect(createLiveOfframpPort({} as Config).payoutCurrencies("venmo")).toEqual(["USD"]);
  });

  it.each([
    ["revolut", "available"],
    ["venmo", "availability_unknown"],
  ])("takes EUR evidence for %s as %s", (rail, state) => {
    const now = Date.now();
    const evidence = {
      observed_at: new Date(now).toISOString(),
      valid_until: new Date(now + 20_000).toISOString(),
      rail,
      currency: "EUR",
      chain_id: "eip155:8453",
      asset_id: settlement.asset_id,
      decimals: 6,
      rate: { numerator: "93", denominator: "100" },
      bounds: { minimum: "1000000", maximum: "100000000" },
      fees: [],
      credential: "verified",
      wallet: maker,
    };
    const { offer } = normalizePeerMakerEvidence(
      evidence,
      cashOut("EUR"),
      config,
      rail,
      now,
      maker,
    );
    expect(offer.availability.state).toBe(state);
  });

  it("never prepares a deposit for an app in the catalog that is not named", async () => {
    expect(rails.paypal.currencies).toContain(LIVE.currencies.USD);
    let prepared = 0;
    const io = createSDKMakerIO({
      sdk: {
        prepareCreateDeposit: async () => {
          prepared++;
          throw new Error("prepared");
        },
      } as unknown as Parameters<typeof createSDKMakerIO>[0]["sdk"],
      discovery: { environment: "production" },
      reads: {} as Parameters<typeof createSDKMakerIO>[0]["reads"],
      executionTerms: async () => ({
        minimum: "1000000",
        maximum: "25000000",
        conversionRate: "1000000000000000000",
        validUntil: new Date(Date.now() + 20_000).toISOString(),
        capabilityRevision: "reviewed",
      }),
    });
    await expect(
      io.prepareDeposit({
        intent: cashOut("USD"),
        rail: "paypal",
        amount: "25000000",
        payeeHash: `0x${"ab".repeat(32)}`,
        capabilityRevision: "reviewed",
      }),
    ).rejects.toThrow("provider_declined");
    expect(prepared).toBe(0);
  });

  it("follows Peer's catalog when an app drops a currency", () => {
    const usdOnly = { revolut: { ...rails.revolut, currencies: [LIVE.currencies.USD] } };
    expect(paysOut(usdOnly, "revolut", "USD")).toBe(true);
    expect(paysOut(usdOnly, "revolut", "EUR")).toBe(false);
  });
});

describe("deposit encoding", () => {
  // conversionRate, USDC released and minor units paid: fills on Base (README "Payout currencies").
  it.each([
    ["revolut", "USD", 1027000000000000000n, 678726986n, 69706n],
    ["revolut", "EUR", 933131776869529515n, 21433199n, 2000n],
    ["revolut", "GBP", 789340002344574265n, 164643879n, 12996n],
    ["wise", "EUR", 933244986141311956n, 26000000n, 2427n],
    ["wise", "GBP", 925054876136719975n, 22906749n, 2119n],
    ["wise", "USD", 1020000000000000000n, 490196078n, 50000n],
  ] as const)("encodes %s %s as Peer's live fills", async (rail, currency, rate, usdc, paid) => {
    const io = createSDKMakerIO({
      sdk: createLiveMakerSDK(maker, { request: async () => null }, "production"),
      discovery: { environment: "production" },
      reads: {} as Parameters<typeof createSDKMakerIO>[0]["reads"],
      executionTerms: async () => ({
        minimum: "1000000",
        maximum: usdc.toString(),
        conversionRate: rate.toString(),
        validUntil: new Date(Date.now() + 20_000).toISOString(),
        capabilityRevision: "reviewed",
      }),
    });
    const prepared = await io.prepareDeposit({
      intent: cashOut(currency, usdc.toString()),
      rail,
      amount: usdc.toString(),
      payeeHash: `0x${"ab".repeat(32)}`,
      capabilityRevision: "reviewed",
    });
    const { args } = decodeFunctionData({ abi: escrowAbi, data: prepared.data });
    const feed = LIVE.feeds[currency];
    const floor = feed ? (rate * 99n + 99n) / 100n : rate;
    expect(args?.[0]).toMatchObject({
      amount: usdc,
      intentAmountRange: { min: 1000000n, max: usdc },
      retainOnEmpty: true,
      paymentMethods: [LIVE.methods[rail]],
      paymentMethodData: [{ payeeDetails: `0x${"ab".repeat(32)}`, data: "0x" }],
      currencies: [
        [
          {
            code: LIVE.currencies[currency],
            minConversionRate: floor,
            oracleRateConfig: feed
              ? {
                  adapter: getAddress(LIVE.adapter.toLowerCase()),
                  // The feed's address, and that it quotes USD per unit of fiat.
                  adapterConfig: `0x${feed.slice(2).toLowerCase().padStart(64, "0")}${"1".padStart(64, "0")}`,
                  spreadBps: 0,
                  maxStaleness: 86400,
                }
              : { adapter: zeroAddress, adapterConfig: "0x", spreadBps: 0, maxStaleness: 0 },
          },
        ],
      ],
    });
    // The review's `Minimum` never promises more than that floor pays.
    const estimate = (usdc * rate) / 10n ** 18n;
    const minimum = minimumPayout(currency, estimate.toString());
    expect(minimum).toBe(feed ? ((estimate * 99n) / 100n).toString() : undefined);
    if (minimum) expect(BigInt(minimum)).toBeLessThanOrEqual((usdc * floor) / 10n ** 18n);
    // 18-decimal fiat per USDC; the buyer pays it rounded up to the minor unit.
    const scale = 10n ** 22n;
    expect((usdc * rate + scale - 1n) / scale).toBe(paid);
  });
});
