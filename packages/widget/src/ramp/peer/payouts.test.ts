import { describe, expect, it } from "vitest";
import { atomic, type RampIntent } from "@xochi/client";
import type { Config } from "wagmi";
import { createLiveMakerSDK, createLiveOfframpPort, payoutCurrencies } from "../offramp/port.js";
import { decodeFunctionData } from "viem";
import { getContracts } from "@zkp2p/sdk";
import { peerConfiguration } from "./discovery.js";
import { normalizePeerMakerEvidence } from "./maker.js";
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

/** Read from Peer's escrow on Base, 2026-12-26: getDepositCurrencyListed is true for each pair. */
const LIVE = {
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
    // In Peer's catalog, but not verified here.
    ["paypal", ["USD"]],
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
    expect(args?.[0]).toMatchObject({
      amount: usdc,
      paymentMethods: [LIVE.methods[rail]],
      currencies: [[{ code: LIVE.currencies[currency], minConversionRate: rate }]],
    });
    // 18-decimal fiat per USDC; the buyer pays it rounded up to the minor unit.
    const scale = 10n ** 22n;
    expect((usdc * rate + scale - 1n) / scale).toBe(paid);
  });
});
