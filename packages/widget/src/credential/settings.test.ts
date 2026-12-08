/**
 * The credential proof stays off unless a deploy sets `credentialProof.live`
 * exactly to `true`, and then fails closed on anything it cannot pin to an
 * ERC-8262 address file. The fixture is a `deployments/84532.json` written by
 * ERC-8262's own Deploy and Bootstrap scripts (@xochi/sdk test fixtures).
 */

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { forChain, parseCredentialProofSettings } from "./settings.js";

const DEPLOYMENT: unknown = JSON.parse(
  readFileSync(
    new URL("../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json", import.meta.url),
    "utf8",
  ),
);

/** erc8262-testnet-v4's Oracle, the same CREATE2 address on Base Sepolia and Sepolia. */
const TESTNET_ORACLE = "0x8d4C0fE05503Fb2e693bC315fe617BB675A10557";

const LIVE = {
  live: true,
  chainId: 84532,
  rpcUrl: "https://sepolia.base.org",
  issuerUrl: "https://issuer.example.test/",
  deployment: DEPLOYMENT,
};

const BASE_SETTINGS = {
  apiUrl: "https://api.example.test",
  solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
  depositAttestationSigner: "",
};

describe("parseCredentialProofSettings", () => {
  it("pins the chain and Oracle from the address file", () => {
    const settings = parseCredentialProofSettings(LIVE);
    expect(settings.chainId).toBe(84532);
    expect(settings.jurisdictionId).toBe(0);
    expect(settings.deployment.contracts.ERC8262Oracle).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(Object.isFrozen(settings)).toBe(true);
    expect(settings.providerNames).toEqual({});
  });

  it("keeps provider display names for the receipt, trimmed", () => {
    const settings = parseCredentialProofSettings({
      ...LIVE,
      providerNames: { "84532": { "1": " Xochi test issuer " } },
    });
    expect(settings.providerNames).toEqual({ "1": "Xochi test issuer" });
  });

  it.each([
    ["a mainnet chain", { chainId: 8453 }, /chainId/],
    [
      "a file for the other testnet",
      { chainId: 11155111 },
      /is for chain 84532, expected 11155111/,
    ],
    ["a non-http issuer", { issuerUrl: "javascript:alert(1)" }, /issuerUrl/],
    ["a plain-http issuer", { issuerUrl: "http://issuer.example.test/" }, /issuerUrl/],
    ["a plain-http RPC", { rpcUrl: "http://sepolia.base.org" }, /rpcUrl/],
    ["plain http to a LAN host", { rpcUrl: "http://192.168.1.10:8545" }, /rpcUrl/],
    ["plain http to a lookalike host", { issuerUrl: "http://localhost.example/" }, /issuerUrl/],
    ["an unknown field", { extra: 1 }, /extra|Unrecognized/i],
    ["a jurisdiction out of range", { jurisdictionId: 9 }, /jurisdictionId/],
    ["provider names not keyed by chain", { providerNames: { "1": "Issuer" } }, /providerNames/],
    ["names for a mainnet chain", { providerNames: { "8453": { "1": "I" } } }, /providerNames/],
    [
      "a provider name keyed by a non-id",
      { providerNames: { "84532": { one: "Issuer" } } },
      /providerNames/,
    ],
    ["an empty provider name", { providerNames: { "84532": { "1": " " } } }, /providerNames/],
    [
      "a provider name too long",
      { providerNames: { "84532": { "1": "x".repeat(41) } } },
      /providerNames/,
    ],
    [
      "a name for a config provider the deployment does not register",
      {
        deployment: {
          ...(DEPLOYMENT as { providers: unknown[] }),
          providers: (DEPLOYMENT as { providers: unknown[] }).providers.slice(0, 2),
        },
        providerNames: { "84532": { "3": "Ghost" } },
      },
      /providerNames\.84532\.3/,
    ],
    [
      "a name for a provider outside the config that is not allowlisted (a typo)",
      { providerNames: { "84532": { "5": { catalog: "world-id", testSigner: true } } } },
      /providerNames\.84532\.5/,
    ],
    [
      "a plain name for the allowlisted outside provider",
      { providerNames: { "84532": { "4": "Personhood" } } },
      /providerNames\.84532\.4/,
    ],
    // The look moved to the top-level `look` setting (look.test.ts).
    ["the retired panel style", { panelStyle: "candidate-d" }, /panelStyle/],
    [
      "a catalog provider without the test-signer mark (testnets only)",
      { providerNames: { "84532": { "1": { catalog: "zkpassport" } } } },
      /providerNames/,
    ],
    [
      "a catalog provider marked as not a test signer",
      { providerNames: { "84532": { "1": { catalog: "zkpassport", testSigner: false } } } },
      /providerNames/,
    ],
    [
      "a plain name passing for a catalog provider",
      { providerNames: { "84532": { "1": "chainalysis" } } },
      /providerNames/,
    ],
    [
      "a plain name passing for a catalog provider, spaced",
      { providerNames: { "84532": { "1": "Human  passport" } } },
      /providerNames/,
    ],
  ])("refuses %s", (_label, change, message) => {
    expect(() => parseCredentialProofSettings({ ...LIVE, ...change })).toThrow(message);
  });

  it.each(["Coinbase", "World", "ZK-Passport", "Human-Passport", "Gitcoin Passport", "worldcoin"])(
    "refuses the plain name %s passing for a catalog provider",
    (name) => {
      expect(() =>
        parseCredentialProofSettings({ ...LIVE, providerNames: { "84532": { "1": name } } }),
      ).toThrow(/providerNames/);
    },
  );

  it("accepts a plain name that is not a catalog provider's (Xochi's own issuer included)", () => {
    for (const name of ["Xochi test issuer", "Test signer B", "Kestrel Screening"]) {
      const parsed = parseCredentialProofSettings({
        ...LIVE,
        providerNames: { "84532": { "1": name } },
      });
      expect(parsed.providerNames["1"]).toBe(name);
    }
  });

  it("maps a catalog provider with its mark, caption and test-signer label", () => {
    const parsed = parseCredentialProofSettings({
      ...LIVE,
      providerNames: { "84532": { "1": { catalog: "human-passport", testSigner: true } } },
    });
    const first = parsed.providers.find((provider) => provider.id === "1");
    expect(first?.name).toBe("Human Passport");
    expect(first?.testSigner).toBe(true);
    expect(first?.logo?.key).toBe("humanPassport");
    expect(parsed.providerNames["1"]).toBe("Human Passport (test signer)");
  });

  it("names a provider outside the config as a signer, never as a counted provider", () => {
    // World ID's provider 4: on the Oracle, outside providerConfig.providerIds,
    // so no address file lists it. Its 0x04 credentials still name it.
    const parsed = parseCredentialProofSettings({
      ...LIVE,
      providerNames: {
        "84532": {
          "4": { catalog: "world-id", testSigner: true },
          "1": { catalog: "human-passport", testSigner: true },
        },
      },
    });
    expect(parsed.deployment.providerConfig.providerIds).toEqual([1, 2, 3]);
    expect(parsed.providers.map((provider) => provider.id)).toEqual(["1", "2", "3"]);
    expect(parsed.signers.map((provider) => provider.id)).toEqual(["1", "2", "3", "4"]);
    expect(parsed.signers[3]).toMatchObject({ name: "World ID", testSigner: true });
    expect(parsed.providerNames["4"]).toBe("World ID (test signer)");
  });

  it.each(["http://localhost:8545", "http://127.0.0.1:8545"])(
    "accepts plain http only for a local host (%s)",
    (local) => {
      const settings = parseCredentialProofSettings({ ...LIVE, rpcUrl: local, issuerUrl: local });
      expect(settings.rpcUrl).toBe(local);
      expect(settings.issuerUrl).toBe(local);
    },
  );

  it.each([84532, 11155111])(
    "uses @xochi/sdk's published erc8262-testnet-v4 file for %i when no file is given",
    (chainId) => {
      const { deployment: _omit, ...withoutFile } = LIVE;
      const settings = parseCredentialProofSettings({ ...withoutFile, chainId });
      expect(settings.deployment.chainId).toBe(chainId);
      expect(settings.deployment.contracts.ERC8262Oracle).toBe(TESTNET_ORACLE);
    },
  );
});

describe("both testnets", () => {
  const BASE_CHAIN = {
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
  };
  const SEPOLIA = {
    chainId: 11155111,
    rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    issuerUrl: "https://issuer-sepolia.example.test/",
  };
  const BOTH = { live: true, chains: [BASE_CHAIN, SEPOLIA] };

  it("offers each chain with its own RPC and issuer, the first the default", () => {
    const settings = parseCredentialProofSettings(BOTH);
    expect(settings.chains.map((chain) => chain.chainId)).toEqual([84532, 11155111]);
    expect(settings).toMatchObject(BASE_CHAIN);
    const sepolia = forChain(settings, 11155111);
    expect(sepolia).toMatchObject(SEPOLIA);
    expect(sepolia.deployment.chainId).toBe(11155111);
    expect(sepolia.deployment.contracts.ERC8262Oracle).toBe(TESTNET_ORACLE);
    expect(sepolia.chains).toBe(settings.chains);
    expect(Object.isFrozen(sepolia)).toBe(true);
    expect(forChain(settings, 84532)).toBe(settings);
    expect(forChain(settings, 8453)).toBe(settings);
  });

  it("names providers per chain, never across chains", () => {
    const settings = parseCredentialProofSettings({
      ...BOTH,
      providerNames: {
        "84532": { "1": "Xochi test issuer" },
        "11155111": { "2": "Test signer B" },
      },
    });
    expect(settings.providerNames).toEqual({ "1": "Xochi test issuer" });
    expect(forChain(settings, 11155111).providerNames).toEqual({ "2": "Test signer B" });
    expect(forChain(forChain(settings, 11155111), 84532).providerNames).toEqual({
      "1": "Xochi test issuer",
    });
  });

  it("takes a chain's own address file", () => {
    const settings = parseCredentialProofSettings({
      live: true,
      chains: [SEPOLIA, { ...BASE_CHAIN, deployment: DEPLOYMENT }],
    });
    expect(settings.chainId).toBe(11155111);
    expect(forChain(settings, 84532).deployment.contracts.ERC8262Oracle).not.toBe(TESTNET_ORACLE);
  });

  it.each([
    ["a chain listed twice", { chains: [BASE_CHAIN, BASE_CHAIN] }, /chains/],
    ["no chain", { chains: [] }, /chains/],
    ["chains and a single chain", { chains: [SEPOLIA], chainId: 84532 }, /chainId/],
    ["a mainnet chain", { chains: [{ ...SEPOLIA, chainId: 8453 }] }, /chains\.0\.chainId/],
    ["a plain-http issuer", { chains: [{ ...SEPOLIA, issuerUrl: "http://x.test/" }] }, /issuerUrl/],
    ["neither form", { chains: undefined }, /chainId, rpcUrl, issuerUrl/],
  ])("refuses %s", (_label, change, message) => {
    expect(() => parseCredentialProofSettings({ ...BOTH, ...change })).toThrow(message);
  });

  it("registers both testnets with wagmi, each on its RPC", async () => {
    vi.resetModules();
    const config = await import("../config.js");
    config.configureWidget({ ...BASE_SETTINGS, credentialProof: BOTH });
    const { credentialProofChain, credentialProofChains } = await import("../wagmi.js");
    expect(credentialProofChains().map((chain) => [chain.id, chain.rpcUrls.default.http])).toEqual([
      [84532, [BASE_CHAIN.rpcUrl]],
      [11155111, [SEPOLIA.rpcUrl]],
    ]);
    expect(credentialProofChain(11155111)?.id).toBe(11155111);
    expect(credentialProofChain()?.id).toBe(84532);
  });
});

describe("proof and jurisdiction choice", () => {
  it("offers 0x04 at the configured jurisdiction by default", () => {
    const settings = parseCredentialProofSettings(LIVE);
    expect(settings.proofTypes).toEqual([4]);
    expect(settings.jurisdictionIds).toEqual([0]);
  });

  it("keeps 0x04 first", () => {
    expect(parseCredentialProofSettings({ ...LIVE, proofTypes: [9, 4] }).proofTypes).toEqual([
      4, 9,
    ]);
  });

  it("keeps the jurisdictions' order without forcing EU first, and drops repeats", () => {
    const listed = parseCredentialProofSettings({ ...LIVE, jurisdictionIds: [1, 3, 1, 2] });
    expect(listed.jurisdictionId).toBe(1);
    expect(listed.jurisdictionIds).toEqual([1, 3, 2]);
    const chosen = parseCredentialProofSettings({
      ...LIVE,
      jurisdictionId: 3,
      jurisdictionIds: [1, 3, 3],
    });
    expect(chosen.jurisdictionId).toBe(3);
    expect(chosen.jurisdictionIds).toEqual([1, 3]);
    const missing = parseCredentialProofSettings({
      ...LIVE,
      jurisdictionId: 2,
      jurisdictionIds: [1],
    });
    expect(missing.jurisdictionIds).toEqual([2, 1]);
  });

  it("refuses a proof type it does not offer", () => {
    expect(() => parseCredentialProofSettings({ ...LIVE, proofTypes: [7] })).toThrow(/proofTypes/);
  });
});

describe("configureWidget credentialProof gate", () => {
  it.each([undefined, { ...LIVE, live: false }, { ...LIVE, live: "true" }])(
    "stays off for %j",
    async (credentialProof) => {
      vi.resetModules();
      const config = await import("../config.js");
      config.configureWidget({
        ...BASE_SETTINGS,
        ...(credentialProof === undefined ? {} : { credentialProof: credentialProof as never }),
      });
      expect(config.CREDENTIAL_PROOF).toBeUndefined();
    },
  );

  it("turns on only for live: true, and registers its testnet with wagmi", async () => {
    vi.resetModules();
    const config = await import("../config.js");
    config.configureWidget({ ...BASE_SETTINGS, credentialProof: LIVE });
    expect(config.CREDENTIAL_PROOF?.chainId).toBe(84532);
    const { credentialProofChain } = await import("../wagmi.js");
    expect(credentialProofChain()).toMatchObject({
      id: 84532,
      rpcUrls: { default: { http: ["https://sepolia.base.org"] } },
    });
  });

  it("configures from the published deployment without a deploy-supplied file", async () => {
    vi.resetModules();
    const config = await import("../config.js");
    const { deployment: _omit, ...withoutFile } = LIVE;
    config.configureWidget({ ...BASE_SETTINGS, credentialProof: withoutFile });
    expect(config.CREDENTIAL_PROOF?.deployment.contracts.ERC8262Oracle).toBe(TESTNET_ORACLE);
    expect(config.CREDENTIAL_PROOF?.deployment.network).toBe("base-sepolia");
  });

  it.each([8453, 1])(
    "fails configuration closed for chain %i when no deployment file is given",
    async (chainId) => {
      vi.resetModules();
      const config = await import("../config.js");
      const { deployment: _omit, ...withoutFile } = LIVE;
      expect(() =>
        config.configureWidget({
          ...BASE_SETTINGS,
          credentialProof: { ...withoutFile, chainId },
        }),
      ).toThrow(/Invalid credential proof settings: chainId/);
      expect(config.CREDENTIAL_PROOF).toBeUndefined();
    },
  );

  it("fails configuration closed on invalid live settings", async () => {
    vi.resetModules();
    const config = await import("../config.js");
    expect(() =>
      config.configureWidget({ ...BASE_SETTINGS, credentialProof: { ...LIVE, rpcUrl: "nope" } }),
    ).toThrow(/Invalid credential proof settings: rpcUrl/);
  });
});

describe("World ID (staging)", () => {
  const WORLD = {
    appId: "app_3125140908951847c7425cb7635f092e",
    rpId: "rp_a561e2d5635bc8a5",
    action: "xochi-personhood-84532",
    environment: "staging",
    issuerUrl: "https://issuer-world.example.test/",
  };
  const settings = {
    ...LIVE,
    deployment: DEPLOYMENT,
    worldId: WORLD,
    providerNames: {
      "84532": {
        "1": { catalog: "human-passport", testSigner: true },
        "4": { catalog: "world-id" },
      },
    },
  };

  it("connects World ID on its own issuer for the world-id provider", () => {
    const parsed = parseCredentialProofSettings(settings, { staging: true });
    expect(parsed.worldId).toEqual({ ...WORLD, providerId: "4" });
    expect(parsed.chains[0]?.worldId).toEqual(parsed.worldId);
    expect(Object.isFrozen(parsed.worldId)).toBe(true);
  });

  it("names provider 4 honestly: World checks, Xochi's issuer signs, on the simulator", () => {
    const parsed = parseCredentialProofSettings(settings, { staging: true });
    // Outside the config: a signer a record may name, never a screening provider.
    expect(parsed.providers.map((provider) => provider.id)).toEqual(["1", "2", "3"]);
    const world = parsed.signers.find((provider) => provider.id === "4");
    expect(world).toMatchObject({
      name: "World ID",
      caption:
        "Human verified by World ID; credential signed by Xochi's issuer (staging, simulator)",
      testSigner: false,
      xochiIssuer: true,
      logo: { key: "world" },
    });
    expect(parsed.providerNames["4"]).toBe("World ID (signed by Xochi issuer)");
    expect(parsed.providerNames["1"]).toBe("Human Passport (test signer)");
  });

  it("says simulator only for World's staging environment", () => {
    const parsed = parseCredentialProofSettings(
      { ...settings, worldId: { ...WORLD, environment: "production" } },
      { staging: true },
    );
    expect(parsed.signers.find((provider) => provider.id === "4")?.caption).toBe(
      "Human verified by World ID; credential signed by Xochi's issuer",
    );
  });

  it("is staging-only: any other build drops it", () => {
    expect(parseCredentialProofSettings(settings).worldId).toBeNull();
  });

  it("takes World ID per chain with chains", () => {
    const parsed = parseCredentialProofSettings(
      {
        live: true,
        chains: [
          {
            chainId: 84532,
            rpcUrl: LIVE.rpcUrl,
            issuerUrl: LIVE.issuerUrl,
            deployment: DEPLOYMENT,
            worldId: WORLD,
          },
        ],
        providerNames: settings.providerNames,
      },
      { staging: true },
    );
    expect(parsed.worldId?.issuerUrl).toBe(WORLD.issuerUrl);
  });

  it.each([
    ["an app id", { ...WORLD, appId: "3125" }],
    ["an RP id", { ...WORLD, rpId: "a561" }],
    ["an environment", { ...WORLD, environment: "sandbox" }],
    ["an https issuer", { ...WORLD, issuerUrl: "http://issuer-world.example.test/" }],
    ["no unknown field", { ...WORLD, signingKey: "0x01" }],
  ])("fails closed without %s", (_, worldId) => {
    expect(() => parseCredentialProofSettings({ ...settings, worldId }, { staging: true })).toThrow(
      /Invalid credential proof settings: worldId/,
    );
  });

  it("needs exactly one world-id provider without a test signer", () => {
    expect(() =>
      parseCredentialProofSettings(
        { ...settings, providerNames: { "84532": { "1": "Xochi test issuer" } } },
        { staging: true },
      ),
    ).toThrow(/worldId on 84532 needs one providerNames entry/);
  });

  it("refuses world-id without a test signer for any other catalog provider", () => {
    expect(() =>
      parseCredentialProofSettings({
        ...settings,
        providerNames: { "84532": { "1": { catalog: "zkpassport" } } },
      }),
    ).toThrow(/providerNames/);
  });

  it("refuses a config provider posing as World ID's", () => {
    expect(() =>
      parseCredentialProofSettings(
        { ...settings, providerNames: { "84532": { "2": { catalog: "world-id" } } } },
        { staging: true },
      ),
    ).toThrow(/providerNames\.84532\.2/);
  });

  it("refuses an outside id the allowlist does not hold", () => {
    expect(() =>
      parseCredentialProofSettings(
        { ...settings, providerNames: { "84532": { "5": { catalog: "world-id" } } } },
        { staging: true },
      ),
    ).toThrow(/providerNames\.84532\.5/);
  });

  it("refuses worldId beside chains", () => {
    expect(() =>
      parseCredentialProofSettings(
        {
          live: true,
          chains: [{ chainId: 84532, rpcUrl: LIVE.rpcUrl, issuerUrl: LIVE.issuerUrl }],
          worldId: WORLD,
        },
        { staging: true },
      ),
    ).toThrow(/worldId/);
  });
});
