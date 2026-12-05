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

  it("refuses an unpublished chain and an unknown provider", () => {
    expect(() => loadConfig({ ...BASE, ISSUER_CHAIN_ID: "8453" })).toThrow();
    expect(() => loadConfig({ ...BASE, ISSUER_PROVIDER_ID: "99" })).toThrow(/provider 99/);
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
});
