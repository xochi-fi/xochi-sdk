import { describe, expect, it, vi } from "vitest";
import { CANTON_COIN_MAINNET, parseCapabilities, TOKENS } from "@xochi/client";
import { readFileSync } from "node:fs";
import type { WidgetSettings } from "./config.js";

const DEPLOYMENT: unknown = JSON.parse(
  readFileSync(
    new URL("../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json", import.meta.url),
    "utf8",
  ),
);

it.each([
  { name: "missing browser transport", arcRpcUrl: undefined, offered: false },
  { name: "configured browser transport", arcRpcUrl: "https://arc.example.test", offered: true },
])("resolves Arc after model-first configuration: $name", async ({ arcRpcUrl, offered }) => {
  vi.resetModules();
  // Model consumers import this entry before configuring the lazy rendered surfaces.
  const model = await import("./configurator-model.js");
  const { configureWidget } = await import("./config.js");
  configureWidget({
    apiUrl: "https://api.example.test",
    arcLive: true,
    arcRpcUrl,
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
    depositAttestationSigner: "",
  });
  const address = (chainId: 5042 | 8453) => {
    const token = TOKENS[chainId].find((candidate) => candidate.symbol === "USDC");
    if (!token) throw new Error("USDC fixture is missing");
    return token.address;
  };
  const caps = parseCapabilities({
    chains: [5042, 8453].map((chain_id) => ({ chain_id, vm_type: "evm" })),
    tokens: [
      {
        symbol: "USDC",
        decimals: 6,
        roles: ["origin", "destination"],
        addresses: { 5042: address(5042), 8453: address(8453) },
      },
    ],
    routes: [
      {
        origin: { chain_id: 5042, token: "USDC" },
        destination: { kind: "chain", chain_id: 8453, token: "USDC" },
        privacy_modes: ["public"],
      },
    ],
  });
  if (!caps) throw new Error("Capability fixture is invalid");
  expect(model.embedOffer(caps, "live").sourceChainIds.includes(5042)).toBe(offered);
});

it.each([undefined, "production", "preproduction", "staging"] as const)(
  "selects Peer environment only from runtime settings: %s",
  async (peerEnvironment) => {
    vi.resetModules();
    const config = await import("./config.js");
    expect(config.PEER_ENVIRONMENT).toBe("production");
    config.configureWidget({
      apiUrl: "https://api.example.test",
      peerEnvironment,
      solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
      depositAttestationSigner: "",
    });
    expect(config.PEER_ENVIRONMENT).toBe(peerEnvironment ?? "production");
    const { peerConfiguration } = await import("./ramp/peer/discovery.js");
    expect(peerConfiguration()).toEqual(
      peerConfiguration({ environment: peerEnvironment ?? "production" }),
    );
  },
);

it("keeps the Peer referral code and both canary caps unset unless configured", async () => {
  vi.resetModules();
  const config = await import("./config.js");
  const base = {
    apiUrl: "https://api.example.test",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
    depositAttestationSigner: "",
  };
  config.configureWidget(base);
  expect(config.PEER_REFERRAL_CODE).toBeUndefined();
  expect(config.OFFRAMP_CANARY_CAP_ATOMIC).toBeUndefined();
  expect(config.ONRAMP_CANARY_CAP_ATOMIC).toBeUndefined();

  vi.resetModules();
  const set = await import("./config.js");
  set.configureWidget({
    ...base,
    peerReferralCode: "ABC123",
    offrampCanaryCapAtomic: "5000000",
    onrampCanaryCapAtomic: "7000000",
  });
  expect(set.PEER_REFERRAL_CODE).toBe("ABC123");
  expect(set.OFFRAMP_CANARY_CAP_ATOMIC).toBe("5000000");
  expect(set.ONRAMP_CANARY_CAP_ATOMIC).toBe("7000000");

  for (const bad of [
    { peerReferralCode: "abc" },
    { peerReferralCode: "ABC-12" },
    { offrampCanaryCapAtomic: "5.0" },
    { offrampCanaryCapAtomic: "0" },
    { onrampCanaryCapAtomic: "1e6" },
    { onrampCanaryCapAtomic: "0" },
  ]) {
    vi.resetModules();
    const fresh = await import("./config.js");
    expect(() => fresh.configureWidget({ ...base, ...bad })).toThrow();
  }
});

describe("Canton destination is a per-deploy setting", () => {
  const CANTON = 253340876;
  const ESCROW = "0x4438a8b3EE5AAf58343B18629040a4BCB8b0feCb";
  const base = {
    apiUrl: "https://api.example.test",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
    depositAttestationSigner: "",
    escrows: { 8453: ESCROW },
  };
  // Riddler's shape: Canton Coin destination-only, no pull method.
  const caps = (withCanton: boolean) => {
    const usdc = TOKENS[8453].find((token) => token.symbol === "USDC");
    if (!usdc) throw new Error("USDC fixture is missing");
    const parsed = parseCapabilities({
      chains: [
        { chain_id: 8453, chain_name: "Base", vm_type: "evm" },
        ...(withCanton
          ? [{ chain_id: CANTON, chain_name: "Canton", vm_type: "cvm", roles: ["destination"] }]
          : []),
      ],
      tokens: [
        {
          symbol: "USDC",
          decimals: 6,
          pull_method: "erc3009",
          gasless_origin: true,
          roles: ["origin"],
          addresses: { 8453: usdc.address },
        },
        ...(withCanton
          ? [
              {
                symbol: "CC",
                decimals: 10,
                pull_method: null,
                pull_methods: [],
                gasless_origin: false,
                roles: ["destination"],
                addresses: { [CANTON]: CANTON_COIN_MAINNET },
              },
            ]
          : []),
      ],
      routes: withCanton
        ? [
            {
              origin: { chain_id: 8453, token: "USDC" },
              destination: { kind: "chain", chain_id: CANTON, token: "CC" },
              privacy_modes: ["public"],
            },
          ]
        : [],
    });
    if (!parsed) throw new Error("Capability fixture is invalid");
    return parsed;
  };

  const configure = async (settings: Partial<WidgetSettings>) => {
    vi.resetModules();
    const model = await import("./configurator-model.js");
    const config = await import("./config.js");
    config.configureWidget({ ...base, ...settings });
    return { model, config };
  };

  it.each([
    { name: "unset", cantonLive: undefined },
    { name: "false", cantonLive: false },
  ])("hides Canton and withholds the escrow pins when $name", async ({ cantonLive }) => {
    const { model, config } = await configure({ cantonLive });
    const offer = model.embedOffer(caps(true), "live");
    expect(offer.destinationChainIds).not.toContain(CANTON);
    expect(config.machineEscrowPins()).toBeUndefined();
    const { isOfferedChainId } = await import("./pages/trade/canton.js");
    expect(isOfferedChainId(CANTON)).toBe(false);
  });

  it("refuses a non-boolean truthy value", async () => {
    const { model, config } = await configure({ cantonLive: "true" as unknown as boolean });
    expect(model.embedOffer(caps(true), "live").destinationChainIds).not.toContain(CANTON);
    expect(config.machineEscrowPins()).toBeUndefined();
  });

  it("offers Canton when on, only once a route and token exist", async () => {
    const { model, config } = await configure({ cantonLive: true });
    const offer = model.embedOffer(caps(true), "live");
    expect(offer.destinationChainIds).toContain(CANTON);
    expect(offer.sourceChainIds).not.toContain(CANTON);
    // The origin token keeps its pull method beside a null-pull destination token.
    expect(offer.sourceChainIds).toContain(8453);
    expect(model.embedOffer(caps(false), "live").destinationChainIds).not.toContain(CANTON);
    expect(config.machineEscrowPins()).toEqual({ 8453: ESCROW });
  });

  it("accepts an all-lowercase pin", async () => {
    const { config } = await configure({
      cantonLive: true,
      escrows: { 8453: ESCROW.toLowerCase() },
    });
    expect(config.machineEscrowPins()).toEqual({ 8453: ESCROW.toLowerCase() });
  });

  it("on without an escrows pin, passes no escrow pin", async () => {
    const { config } = await configure({ cantonLive: true, escrows: undefined });
    expect(config.machineEscrowPins()).toBeUndefined();
  });

  it.each([
    { 8453: "" },
    { 8453: "0x4438" },
    { 8453: `0x${"0".repeat(40)}` },
    { base: ESCROW },
    { 8453: 42 },
    { 8453: "0x4438A8b3EE5AAf58343B18629040a4BCB8b0feCb" },
  ] as unknown as NonNullable<WidgetSettings["escrows"]>[])(
    "rejects a malformed escrow pin: %o",
    async (escrows) => {
      vi.resetModules();
      const config = await import("./config.js");
      expect(() => config.configureWidget({ ...base, cantonLive: true, escrows })).toThrow(
        "Invalid escrow pin",
      );
    },
  );
});

describe("staging surfaces follow the deployment, not the Peer environment", () => {
  const base = {
    apiUrl: "https://api.example.test",
    look: "candidate-d" as const,
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
    depositAttestationSigner: "",
  };
  it.each([
    // A staging build trading on Peer production keeps its staging look.
    { deployment: "staging", peerEnvironment: "production", look: "candidate-d" },
    { deployment: "staging", peerEnvironment: undefined, look: "candidate-d" },
    { deployment: "production", peerEnvironment: "staging", look: "classic" },
    // Unset: hosts from before the setting keep the Peer-environment rule.
    { deployment: undefined, peerEnvironment: "staging", look: "candidate-d" },
    { deployment: undefined, peerEnvironment: "production", look: "classic" },
    { deployment: undefined, peerEnvironment: undefined, look: "classic" },
  ] as const)(
    "deployment $deployment, Peer $peerEnvironment: $look",
    async ({ deployment, peerEnvironment, look }) => {
      vi.resetModules();
      const config = await import("./config.js");
      config.configureWidget({ ...base, deployment, peerEnvironment });
      expect(config.WIDGET_LOOK).toBe(look);
      expect((await import("./index.js")).widgetLook()).toBe(look);
      expect(config.PEER_ENVIRONMENT).toBe(peerEnvironment ?? "production");
    },
  );
  it.each([
    // A staging build on Peer production keeps World ID.
    { deployment: "staging", peerEnvironment: "production", worldId: true },
    // A production build on Peer staging drops it.
    { deployment: "production", peerEnvironment: "staging", worldId: false },
    { deployment: undefined, peerEnvironment: "staging", worldId: true },
    { deployment: undefined, peerEnvironment: "production", worldId: false },
  ] as const)(
    "World ID with deployment $deployment, Peer $peerEnvironment: $worldId",
    async ({ deployment, peerEnvironment, worldId }) => {
      vi.resetModules();
      const config = await import("./config.js");
      const WORLD = {
        appId: "app_3125140908951847c7425cb7635f092e",
        rpId: "rp_a561e2d5635bc8a5",
        action: "xochi-personhood-84532",
        environment: "staging" as const,
        issuerUrl: "https://issuer-world.example.test/",
      };
      config.configureWidget({
        ...base,
        deployment,
        peerEnvironment,
        credentialProof: {
          live: true,
          chainId: 84532,
          rpcUrl: "https://sepolia.base.org",
          issuerUrl: "https://issuer.example.test/",
          deployment: DEPLOYMENT,
          worldId: WORLD,
          providerNames: { "84532": { "4": { catalog: "world-id" } } },
        },
      });
      expect(config.CREDENTIAL_PROOF?.worldId ?? null).toEqual(
        worldId ? { ...WORLD, providerId: "4" } : null,
      );
    },
  );
  it("refuses an unknown deployment", async () => {
    vi.resetModules();
    const config = await import("./config.js");
    expect(() =>
      config.configureWidget({
        ...base,
        deployment: "preview" as unknown as WidgetSettings["deployment"],
      }),
    ).toThrow("Invalid deployment");
  });
});

it.each([undefined, null, {}])(
  "keeps long-tail seller pins of %o as set",
  async (longTailSellers) => {
    vi.resetModules();
    const config = await import("./config.js");
    config.configureWidget({
      apiUrl: "https://api.example.test",
      solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
      depositAttestationSigner: "",
      longTailSellers: longTailSellers as undefined,
    });
    expect(config.LONG_TAIL_SELLERS).toEqual(longTailSellers);
  },
);
