import { hashSignal } from "@worldcoin/idkit-core/hashing";
import { describe, expect, it } from "vitest";

import {
  CREDENTIAL_REFUSAL_CODES,
  IdkitResultSchema,
  WORLD_ID_REFUSAL_CODES,
  credentialRefusalBody,
  credentialRequestMessage,
  parseRetryAfter,
  readCredentialRefusal,
  walletSignalHash,
  worldIdCredentialRequestMessage,
} from "./request.js";

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

const read = (status: number, body: unknown, retryAfterHeader: string | null = null) =>
  readCredentialRefusal({ status, body, retryAfterHeader, nowMs: NOW });

describe("credential refusal body (version 1)", () => {
  it("round-trips every code, keeping `error` for older widgets", () => {
    for (const code of CREDENTIAL_REFUSAL_CODES) {
      const body = JSON.parse(JSON.stringify(credentialRefusalBody(code, "reason"))) as unknown;
      expect(body).toEqual({ version: 1, code, message: "reason", error: "reason" });
      expect(read(400, body)).toEqual({
        status: 400,
        code,
        rawCode: null,
        message: "reason",
        retryAfterSeconds: null,
      });
    }
  });

  it("takes the retry time from Retry-After, else from the body", () => {
    const body = credentialRefusalBody("RATE_LIMITED_IP", "rate limited", 120);
    expect(body.retryAfterSeconds).toBe(120);
    expect(read(429, body, "90").retryAfterSeconds).toBe(90);
    expect(read(429, body).retryAfterSeconds).toBe(120);
  });

  it("keeps a code it does not know verbatim, for support", () => {
    expect(read(429, { version: 1, code: "RATE_LIMITED_MOON", message: "m" })).toMatchObject({
      code: "UNKNOWN",
      rawCode: "RATE_LIMITED_MOON",
      message: "m",
    });
  });
});

describe("refusals from issuers older than version 1", () => {
  it("reads the known reason strings", () => {
    expect(read(403, { error: "request is stale or from the future" }).code).toBe(
      "REQUEST_EXPIRED",
    );
    expect(read(403, { error: "signature does not match the holder" }).code).toBe("BAD_SIGNATURE");
    expect(read(503, { error: "issuer is full" }).code).toBe("ISSUER_FULL");
    expect(read(503, { error: "issuer is busy" }).code).toBe("ISSUER_BUSY");
  });

  it("falls back to the status, with the header's retry time", () => {
    expect(read(429, { error: "rate limited" }, "30")).toEqual({
      status: 429,
      code: "RATE_LIMITED",
      rawCode: null,
      message: "rate limited",
      retryAfterSeconds: 30,
    });
    expect(read(502, null).code).toBe("UNAVAILABLE");
    expect(read(418, { error: "constructor" }).code).toBe("UNKNOWN");
    expect(read(418, "teapot")).toMatchObject({ code: "UNKNOWN", message: "" });
  });

  it("does not mistake a body with another version for version 1", () => {
    expect(read(409, { version: 2, code: "NONCE_REPLAYED", error: "x" }).code).toBe(
      "NONCE_REPLAYED",
    );
    expect(read(400, { version: 2, code: "NEW", error: "x" })).toMatchObject({
      code: "MALFORMED",
      rawCode: null,
    });
  });
});

describe("parseRetryAfter", () => {
  it("reads delta-seconds and HTTP dates, and nothing else", () => {
    expect(parseRetryAfter("42", NOW)).toBe(42);
    expect(parseRetryAfter(new Date(NOW + 61_000).toUTCString(), NOW)).toBe(61);
    expect(parseRetryAfter(new Date(NOW - 5_000).toUTCString(), NOW)).toBe(0);
    expect(parseRetryAfter(null, NOW)).toBeNull();
    expect(parseRetryAfter("soon", NOW)).toBeNull();
    expect(parseRetryAfter("-3", NOW)).toBeNull();
  });
});

describe("World ID wire format", () => {
  const unsigned = {
    issuer: "https://issuer-world-stg.xochi.fi",
    chainId: 84532,
    oracle: "0x8d4C0fE05503Fb2e693bC315fe617BB675A10557",
    holder: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    nonce: `0x${"11".repeat(32)}`,
    issuedAt: 1_800_000_000,
  } as const;

  it("signs its own first line, naming the World ID action and RP nonce", () => {
    const message = worldIdCredentialRequestMessage({
      ...unsigned,
      worldIdAction: "xochi-personhood-84532",
      worldIdNonce: `0x${"22".repeat(32)}`,
    });
    expect(message.split("\n")).toEqual([
      "Xochi World ID credential request",
      "Issuer: https://issuer-world-stg.xochi.fi",
      "Chain: 84532",
      "Oracle: 0x8d4C0fE05503Fb2e693bC315fe617BB675A10557",
      "Holder: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      "World ID action: xochi-personhood-84532",
      `World ID nonce: 0x${"22".repeat(32)}`,
      `Nonce: 0x${"11".repeat(32)}`,
      "Issued at: 1800000000",
    ]);
    // Never the plain 0x04 request's bytes.
    expect(message).not.toBe(credentialRequestMessage(unsigned));
  });

  it("reads every World ID refusal by name", () => {
    for (const code of WORLD_ID_REFUSAL_CODES) {
      expect(read(409, credentialRefusalBody(code, "reason")).code).toBe(code);
    }
  });

  it("takes only one Orb proof", () => {
    const orb = {
      identifier: "orb",
      signal_hash: `0x${"01".repeat(32)}`,
      proof: `0x${"02".repeat(256)}`,
      merkle_root: `0x${"03".repeat(32)}`,
      nullifier: `0x${"04".repeat(32)}`,
    };
    const result = {
      protocol_version: "3.0",
      nonce: `0x${"22".repeat(32)}`,
      action: "xochi-personhood-84532",
      environment: "staging",
      responses: [orb],
    };
    expect(IdkitResultSchema.safeParse(result).success).toBe(true);
    expect(
      IdkitResultSchema.safeParse({
        ...result,
        responses: [{ ...orb, identifier: "proof_of_human" }],
      }).success,
    ).toBe(false);
    expect(IdkitResultSchema.safeParse({ ...result, responses: [orb, orb] }).success).toBe(false);
    expect(IdkitResultSchema.safeParse({ ...result, protocol_version: "4.0" }).success).toBe(false);
  });
});

describe("walletSignalHash", () => {
  it("is IDKit's hashSignal of the wallet, whatever its letter case", () => {
    const holder = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    expect(walletSignalHash(holder)).toBe(hashSignal(holder.toLowerCase()));
    expect(BigInt(walletSignalHash(holder))).toBe(BigInt(hashSignal(holder)));
  });
});
