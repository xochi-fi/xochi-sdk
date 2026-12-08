/**
 * Configuration: the deployment always comes from `@xochi/sdk`'s published
 * address files (`PUBLISHED_DEPLOYMENTS`); a differing file needs the explicit
 * local-chain override; origins and the daemon URL are checked.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getDeployment } from "@xochi/sdk/deployments";
import { afterAll, describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "../src/config.ts";

const scratch = mkdtempSync(join(tmpdir(), "issuer-config-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const BASE = {
  ISSUER_PUBLIC_ORIGIN: "https://issuer-stg.xochi.fi",
  ISSUER_CORS_ORIGINS: "https://widget-stg.xochi.fi, https://app.xochi.fi",
  ISSUER_CHAIN_ID: "84532",
  ISSUER_RPC_URL: "https://sepolia.base.org",
  ISSUER_PROVIDER_ID: "1",
  ISSUER_SIGNER_DAEMON_URL: "http://127.0.0.1:8548/",
  ISSUER_SIGNER_ROOT_API_KEY_FILE: "/run/secrets/erc8262/signer-root-api-key",
  ISSUER_PUBLISHER_KEYSTORE: "/var/lib/erc8262/keystore/provider1-publisher",
  ISSUER_PUBLISHER_PASSWORD_FILE: "/run/secrets/erc8262/publisher-password",
  ISSUER_STATE_DIR: "/var/lib/erc8262/issuer",
};

/** Every ISSUER_WORLD_ID_* variable: a World ID instance (public staging values). */
const WORLD_VARS = {
  ISSUER_WORLD_ID_APP_ID: "app_3125140908951847c7425cb7635f092e",
  ISSUER_WORLD_ID_RP_ID: "rp_a561e2d5635bc8a5",
  ISSUER_WORLD_ID_ACTION: "xochi-personhood-84532",
  ISSUER_WORLD_ID_ENVIRONMENT: "staging",
  ISSUER_WORLD_ID_SIGNING_KEY_FILE: "/run/secrets/erc8262/world-id-signing-key",
};

describe("issuer config", () => {
  it("takes the deployment from @xochi/sdk's published address files", () => {
    const config = loadConfig(BASE);
    expect(config.deployment).toEqual(getDeployment(84532));
    expect(config.publicOrigin).toBe("https://issuer-stg.xochi.fi");
    expect(config.corsOrigins).toEqual(["https://widget-stg.xochi.fi", "https://app.xochi.fi"]);
    expect(config.daemonUrl).toBe("http://127.0.0.1:8548");
    expect(config.baseIssuanceFile).toBe("/var/lib/erc8262/issuer/issuance.json");
    expect(config.rateLimits).toMatchObject({
      windowSeconds: 3600,
      perIp: 20,
      perHolder: 6,
      global: 120,
    });
  });

  it("defaults to <state>/issuance.json, where missing means no operator holders", () => {
    expect(loadConfig(BASE).baseIssuanceRequired).toBe(false);
  });

  it("refuses a named operator issuance file that is missing (a broken mount)", () => {
    const missing = join(scratch, "not-mounted.json");
    expect(() => loadConfig({ ...BASE, ISSUER_BASE_ISSUANCE_FILE: missing })).toThrow(
      /ISSUER_BASE_ISSUANCE_FILE .*not-mounted\.json does not exist/,
    );
    writeFileSync(missing, JSON.stringify({ providerId: 1, credentials: [] }));
    const config = loadConfig({ ...BASE, ISSUER_BASE_ISSUANCE_FILE: missing });
    expect(config).toMatchObject({ baseIssuanceFile: missing, baseIssuanceRequired: true });
  });

  it("accepts a deployment file equal to the published one", () => {
    const file = join(scratch, "84532.json");
    writeFileSync(file, JSON.stringify(getDeployment(84532)));
    expect(loadConfig({ ...BASE, ISSUER_DEPLOYMENT_FILE: file }).deployment).toEqual(
      getDeployment(84532),
    );
  });

  it("refuses a deployment file that differs from the published one", () => {
    const published = getDeployment(84532);
    const file = join(scratch, "other.json");
    writeFileSync(
      file,
      JSON.stringify({
        ...published,
        contracts: {
          ...published.contracts,
          ERC8262Oracle: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
        },
      }),
    );
    expect(() => loadConfig({ ...BASE, ISSUER_DEPLOYMENT_FILE: file })).toThrow(ConfigError);
    // The local-chain override still needs a loopback RPC.
    expect(() =>
      loadConfig({
        ...BASE,
        ISSUER_DEPLOYMENT_FILE: file,
        ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: "1",
      }),
    ).toThrow(/must be loopback/);
    expect(
      loadConfig({
        ...BASE,
        ISSUER_DEPLOYMENT_FILE: file,
        ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: "1",
        ISSUER_RPC_URL: "http://127.0.0.1:8545",
      }).deployment.contracts.ERC8262Oracle,
    ).toBe("0x5FbDB2315678afecb367f032d93F642f64180aa3");
  });

  it("refuses an unpublished chain", () => {
    expect(() => loadConfig({ ...BASE, ISSUER_CHAIN_ID: "8453" })).toThrow();
  });

  it("pins a config provider from the deployment file, as before", () => {
    const config = loadConfig(BASE);
    expect(config.providerSource).toBe("deployment");
    expect(config.providerCheckIntervalSeconds).toBe(60);
  });

  it("refuses a config provider the deployment file does not register", () => {
    // Provider 3 is in providerConfig.providerIds but missing from this local file.
    const published = getDeployment(84532);
    const file = join(scratch, "two-providers.json");
    writeFileSync(
      file,
      JSON.stringify({ ...published, providers: published.providers.slice(0, 2) }),
    );
    expect(() =>
      loadConfig({
        ...BASE,
        ISSUER_PROVIDER_ID: "3",
        ISSUER_DEPLOYMENT_FILE: file,
        ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: "1",
        ISSUER_RPC_URL: "http://127.0.0.1:8545",
      }),
    ).toThrow(/provider 3 is not registered/);
  });

  it("pins a provider outside the config (World ID's 4) from the Oracle, with the published file", () => {
    // Provider 4 is on the v4 Oracle but never in deployments/*.json; the
    // published-deployment guard (Oracle, chain) still applies unchanged.
    const published = getDeployment(84532);
    expect(published.providerConfig.providerIds).not.toContain(4);
    const config = loadConfig({
      ...BASE,
      ...WORLD_VARS,
      ISSUER_PROVIDER_ID: "4",
      ISSUER_PROVIDER_CHECK_INTERVAL_SECONDS: "30",
    });
    expect(config).toMatchObject({
      providerId: 4,
      providerSource: "oracle",
      providerCheckIntervalSeconds: 30,
    });
    expect(config.deployment).toEqual(published);
    const file = join(scratch, "provider-4-listed.json");
    writeFileSync(
      file,
      JSON.stringify({
        ...published,
        contracts: {
          ...published.contracts,
          ERC8262Oracle: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
        },
      }),
    );
    expect(() =>
      loadConfig({
        ...BASE,
        ...WORLD_VARS,
        ISSUER_PROVIDER_ID: "4",
        ISSUER_DEPLOYMENT_FILE: file,
      }),
    ).toThrow(/differs from the deployment @xochi\/sdk publishes/);
  });

  it("refuses a provider outside the config on an instance that is not World ID's", () => {
    // A test issuer (no personhood check) may not take the Oracle-pinned path.
    expect(() => loadConfig({ ...BASE, ISSUER_PROVIDER_ID: "4" })).toThrow(
      /ISSUER_PROVIDER_ID 4 is outside the deployment config \(providers 1, 2, 3\); only a World ID instance/,
    );
    expect(() => loadConfig({ ...BASE, ISSUER_PROVIDER_ID: "5" })).toThrow(ConfigError);
    // A World ID instance on a config provider keeps the deployment path.
    expect(loadConfig({ ...BASE, ...WORLD_VARS }).providerSource).toBe("deployment");
  });

  it("refuses an origin with a path, plain http off loopback and a remote daemon", () => {
    expect(() =>
      loadConfig({ ...BASE, ISSUER_PUBLIC_ORIGIN: "https://issuer-stg.xochi.fi/" }),
    ).toThrow(/ISSUER_PUBLIC_ORIGIN/);
    expect(() =>
      loadConfig({ ...BASE, ISSUER_PUBLIC_ORIGIN: "http://issuer-stg.xochi.fi" }),
    ).toThrow(/https/);
    expect(() =>
      loadConfig({ ...BASE, ISSUER_SIGNER_DAEMON_URL: "http://erc8262-signer-84532:8548" }),
    ).toThrow(/ISSUER_SIGNER_DAEMON_URL/);
  });
});

describe("issuer config behind a proxy", () => {
  it("refuses a non-loopback bind without the client-address header", () => {
    expect(() => loadConfig({ ...BASE, ISSUER_HTTP_HOST: "0.0.0.0" })).toThrow(
      /ISSUER_CLIENT_IP_HEADER is required/,
    );
    expect(
      loadConfig({
        ...BASE,
        ISSUER_HTTP_HOST: "0.0.0.0",
        ISSUER_CLIENT_IP_HEADER: "cf-connecting-ip",
      }).clientIpHeader,
    ).toBe("cf-connecting-ip");
  });

  it("refuses trusted-proxy mode without the header, also on loopback", () => {
    expect(() => loadConfig({ ...BASE, ISSUER_TRUST_PROXY: "1" })).toThrow(
      /ISSUER_CLIENT_IP_HEADER is required/,
    );
  });

  it("defaults the credential lifetime to 72 h and caps it at 7 days", () => {
    const config = loadConfig(BASE);
    expect(config.credentialLifetimeSeconds).toBe(72 * 3_600);
    expect(config.proofGraceSeconds).toBe(7_200);
    expect(config.jurisdictionIds).toEqual([0, 1, 2, 3, 4]);
    expect(config.rateLimits).toMatchObject({ rejectsPerIp: 10, newHoldersPerIpPerDay: 3 });
    expect(() =>
      loadConfig({ ...BASE, ISSUER_CREDENTIAL_LIFETIME_SECONDS: String(30 * 86_400) }),
    ).toThrow(/ISSUER_CREDENTIAL_LIFETIME_SECONDS/);
    expect(() => loadConfig({ ...BASE, ISSUER_JURISDICTION_IDS: "0,9" })).toThrow(
      /ISSUER_JURISDICTION_IDS/,
    );
  });

  it("reads the compliance-signal providers in slot order, with their registered keys", () => {
    const config = loadConfig({
      ...BASE,
      ISSUER_SIGNAL_DAEMONS:
        "3=http://127.0.0.1:8550, 1=http://127.0.0.1:8548/,2=http://localhost:8549",
      ISSUER_SIGNAL_API_KEY_FILES: "1=/run/secrets/p1,2=/run/secrets/p2,3=/run/secrets/p3",
    });
    const registered = getDeployment(84532).providers;
    expect(config.signalProviders).toEqual(
      [1, 2, 3].map((providerId, slotIndex) => ({
        providerId,
        slotIndex,
        daemonUrl: `http://${providerId === 2 ? "localhost" : "127.0.0.1"}:${String(8547 + providerId)}`,
        apiKeyFile: `/run/secrets/p${String(providerId)}`,
        signerPubkeyHash: registered.find((entry) => entry.id === providerId)?.signerPubkeyHash,
      })),
    );
    expect(loadConfig(BASE).signalProviders).toEqual([]);
    expect(config.signalConfigWeights).toEqual([100, 0, 0, 0, 0, 0, 0, 0]);
    expect(
      loadConfig({ ...BASE, ISSUER_SIGNAL_CONFIG_WEIGHTS: "50,50,0,0,0,0,0,0" })
        .signalConfigWeights,
    ).toEqual([50, 50, 0, 0, 0, 0, 0, 0]);
    expect(() => loadConfig({ ...BASE, ISSUER_SIGNAL_CONFIG_WEIGHTS: "100" })).toThrow(
      /ISSUER_SIGNAL_CONFIG_WEIGHTS/,
    );
  });

  it.each([
    [
      "a provider without a key file",
      { ISSUER_SIGNAL_DAEMONS: "1=http://127.0.0.1:8548,2=http://127.0.0.1:8549" },
      { ISSUER_SIGNAL_API_KEY_FILES: "1=/p1" },
      /must name the same providers/,
    ],
    [
      "a provider not in the deployment",
      { ISSUER_SIGNAL_DAEMONS: "9=http://127.0.0.1:8548" },
      { ISSUER_SIGNAL_API_KEY_FILES: "9=/p9" },
      /provider 9 is not in the deployment/,
    ],
    [
      "a daemon off loopback",
      { ISSUER_SIGNAL_DAEMONS: "1=http://10.0.0.2:8548" },
      { ISSUER_SIGNAL_API_KEY_FILES: "1=/p1" },
      /loopback/,
    ],
    [
      "a provider twice",
      { ISSUER_SIGNAL_DAEMONS: "1=http://127.0.0.1:8548,1=http://127.0.0.1:8549" },
      { ISSUER_SIGNAL_API_KEY_FILES: "1=/p1" },
      /listed twice/,
    ],
    [
      "an entry without an id",
      { ISSUER_SIGNAL_DAEMONS: "http://127.0.0.1:8548" },
      { ISSUER_SIGNAL_API_KEY_FILES: "1=/p1" },
      /<providerId>=<value>/,
    ],
  ])("refuses %s", (_, daemons, keys, message) => {
    expect(() => loadConfig({ ...BASE, ...daemons, ...keys })).toThrow(ConfigError);
    expect(() => loadConfig({ ...BASE, ...daemons, ...keys })).toThrow(message);
  });
});
