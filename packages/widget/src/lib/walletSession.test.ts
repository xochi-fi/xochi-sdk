// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "../constants.js";
import { stubApi, TEST_WALLET } from "../test/intentHarness.js";
import { privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import {
  checkSignInMessage,
  clearWalletSession,
  ensureWalletSession,
  getWalletSessionAddress,
  getWalletToken,
  subscribeWalletSession,
} from "./walletSession.js";

// Use the checked-out implementation so the synthetic digest stub also applies
// when the production workspace import is resolved from built declarations.
vi.mock("@xochi/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@xochi/client")>()),
  ...(await import("../../../client/src/transport/relayProof.js")),
}));

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    sha256: (value: Uint8Array | `0x${string}`, output?: "bytes" | "hex") =>
      typeof value !== "string" &&
      /^\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}:00000000$/.test(new TextDecoder().decode(value))
        ? new Uint8Array(32)
        : actual.sha256(value, output),
  };
});

const CONTEXT = { chainId: 8453, origin: "https://xochi.fi" };

/** The EIP-4361 challenge a current Worker issues for TEST_WALLET on CONTEXT. */
const CHALLENGE = {
  message: createSiweMessage({
    address: TEST_WALLET,
    chainId: CONTEXT.chainId,
    domain: "xochi.fi",
    uri: CONTEXT.origin,
    version: "1",
    nonce: "walletnonce1",
    issuedAt: new Date(),
    expirationTime: new Date(Date.now() + 5 * 60 * 1000),
  }),
  nonce: "walletnonce1",
};

beforeEach(() => {
  clearWalletSession();
});

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("wallet session authority", () => {
  it("notifies synchronously after sign-in and logout without changing the stored format", async () => {
    const snapshots: (string | null)[] = [];
    const unsubscribe = subscribeWalletSession(() => {
      snapshots.push(getWalletToken());
    });
    stubApi((call) =>
      call.url.endsWith("/challenge")
        ? CHALLENGE
        : { token: "wallet.session.jwt", wallet: TEST_WALLET },
    );
    const signedMessages: string[] = [];
    try {
      const token = await ensureWalletSession(
        TEST_WALLET,
        async ({ message }) => {
          signedMessages.push(message);
          return "0xsignature";
        },
        () => true,
        CONTEXT,
      );
      expect(token).toBe("wallet.session.jwt");
      expect(signedMessages).toEqual([CHALLENGE.message]);
      expect(getWalletSessionAddress()).toBe(TEST_WALLET.toLowerCase());
      expect(JSON.parse(sessionStorage.getItem(STORAGE_KEYS.walletSession)!)).toEqual({
        token: "wallet.session.jwt",
        wallet: TEST_WALLET.toLowerCase(),
      });
      expect(snapshots).toEqual(["wallet.session.jwt"]);

      clearWalletSession();
      expect(snapshots).toEqual(["wallet.session.jwt", null]);
      expect(getWalletToken()).toBeNull();
    } finally {
      unsubscribe();
    }
    clearWalletSession();
    expect(snapshots).toHaveLength(2);
  });

  it("refuses a verification response naming a different wallet before storing its token", async () => {
    stubApi((call) =>
      call.url.endsWith("/challenge")
        ? CHALLENGE
        : { token: "wrong.wallet.jwt", wallet: `0x${"b".repeat(40)}` },
    );
    await expect(
      ensureWalletSession(
        TEST_WALLET,
        () => Promise.resolve("0xsignature"),
        () => true,
        CONTEXT,
      ),
    ).rejects.toThrow("Wallet verification answered for a different wallet");
    expect(getWalletToken()).toBeNull();
    expect(getWalletSessionAddress()).toBeNull();
  });

  it.each([null, "shared.wallet.jwt"])(
    "refuses abandoned authority before requesting a challenge or using shared token %s",
    async (token) => {
      if (token) {
        sessionStorage.setItem(
          STORAGE_KEYS.walletSession,
          JSON.stringify({ token, wallet: TEST_WALLET.toLowerCase() }),
        );
      }
      const api = stubApi(() => CHALLENGE);
      const signedMessages: string[] = [];
      await expect(
        ensureWalletSession(
          TEST_WALLET,
          async ({ message }) => {
            signedMessages.push(message);
            return "0xsignature";
          },
          () => false,
          CONTEXT,
        ),
      ).rejects.toThrow("Wallet session changed during sign-in");
      expect(api.calls).toEqual([]);
      expect(signedMessages).toEqual([]);
      expect(getWalletToken()).toBe(token);
    },
  );

  it.each(["challenge", "signature", "verification"] as const)(
    "does not resurrect a session cleared while awaiting %s",
    async (stage) => {
      const entered = Promise.withResolvers<void>();
      const response = Promise.withResolvers<unknown>();
      const signature = Promise.withResolvers<string>();
      let signed = 0;
      const api = stubApi((call) => {
        const isChallenge = call.url.endsWith("/challenge");
        if ((isChallenge && stage === "challenge") || (!isChallenge && stage === "verification")) {
          entered.resolve();
          return response.promise;
        }
        return isChallenge ? CHALLENGE : { token: "wallet.session.jwt", wallet: TEST_WALLET };
      });
      const signIn = ensureWalletSession(
        TEST_WALLET,
        async () => {
          signed += 1;
          if (stage === "signature") {
            entered.resolve();
            return signature.promise;
          }
          return "0xsignature";
        },
        () => true,
        CONTEXT,
      );
      const rejected = expect(signIn).rejects.toThrow("Wallet session changed during sign-in");
      await entered.promise;
      clearWalletSession();
      response.resolve(
        stage === "challenge" ? CHALLENGE : { token: "wallet.session.jwt", wallet: TEST_WALLET },
      );
      signature.resolve("0xsignature");
      await rejected;

      expect(getWalletToken()).toBeNull();
      expect(getWalletSessionAddress()).toBeNull();
      expect(signed).toBe(stage === "challenge" ? 0 : 1);
      expect(api.calls.filter((call) => call.url.endsWith("/verify"))).toHaveLength(
        stage === "verification" ? 1 : 0,
      );
    },
  );
});

// EIP-4361: the client signs only the sign-in it asked for. Real keys, real
// messages built by viem, no stubs.
describe("EIP-4361 sign-in message check", () => {
  const signer = privateKeyToAccount(`0x${"1".repeat(64)}`);
  const NONCE = "abcdef0123456789";
  const expected = {
    wallet: signer.address.toLowerCase(),
    nonce: NONCE,
    chainId: 8453,
    origin: "https://xochi.fi",
  };
  const siwe = (overrides: Partial<Parameters<typeof createSiweMessage>[0]> = {}) =>
    createSiweMessage({
      address: signer.address,
      chainId: 8453,
      domain: "xochi.fi",
      uri: "https://xochi.fi",
      version: "1",
      nonce: NONCE,
      issuedAt: new Date(),
      expirationTime: new Date(Date.now() + 5 * 60 * 1000),
      ...overrides,
    });

  it("accepts the sign-in it asked for", () => {
    expect(() => checkSignInMessage(siwe(), expected)).not.toThrow();
  });

  it("accepts an http origin with its scheme stated", () => {
    const local = siwe({ scheme: "http", domain: "localhost:5173", uri: "http://localhost:5173" });
    expect(() =>
      checkSignInMessage(local, { ...expected, origin: "http://localhost:5173" }),
    ).not.toThrow();
  });

  it.each([
    ["another domain", { domain: "staging.xochi.fi" }],
    ["another URI", { uri: "https://staging.xochi.fi" }],
    ["another chain", { chainId: 1 }],
    ["another wallet", { address: privateKeyToAccount(`0x${"2".repeat(64)}`).address }],
    ["another nonce", { nonce: "zzzzzzzz0123456789" }],
    ["an expired message", { expirationTime: new Date(Date.now() - 1_000) }],
  ])("refuses %s", (_label, overrides) => {
    expect(() => checkSignInMessage(siwe(overrides), expected)).toThrow(
      "Sign-in message does not match this site",
    );
  });

  it("refuses a message for xochi.fi when the wallet is on a staging page", () => {
    expect(() =>
      checkSignInMessage(siwe(), { ...expected, origin: "https://staging.xochi.fi" }),
    ).toThrow("Sign-in message does not match this site");
  });

  // LEGACY: a pre-EIP-4361 server's message, pinned to its exact layout.
  const legacy = (overrides: { wallet?: string; nonce?: string; first?: string } = {}) =>
    [
      overrides.first ?? "xochi.fi wants you to sign in with your Ethereum account:",
      overrides.wallet ?? expected.wallet,
      "",
      "Sign in to Xochi. This request will not trigger a transaction or cost gas.",
      "",
      `Nonce: ${overrides.nonce ?? NONCE}`,
      "Issued At: 2026-12-13T00:00:00.000Z",
    ].join("\n");

  it("signs a pre-EIP-4361 server's plain-text message as before", () => {
    expect(() => checkSignInMessage(legacy(), expected)).not.toThrow();
  });

  it.each([
    ["a Version other than 1", () => siwe().replace("\nVersion: 1\n", "\nVersion: 2\n")],
    ["no Expiration Time", () => siwe({ expirationTime: undefined })],
  ])("refuses an EIP-4361 message with %s", (_label, message) => {
    expect(() => checkSignInMessage(message(), expected)).toThrow(
      "Sign-in message does not match this site",
    );
  });

  it.each([
    ["any other text", "Sign in"],
    ["another wallet", legacy({ wallet: "0x2222222222222222222222222222222222222222" })],
    ["another nonce", legacy({ nonce: "3b6a1c2e-0000-4000-8000-000000000000" })],
    [
      "another domain line",
      legacy({ first: "evil.example wants you to sign in with your Ethereum account:" }),
    ],
  ])("refuses a plain-text message with %s", (_label, message) => {
    expect(() => checkSignInMessage(message, expected)).toThrow(
      "Sign-in message does not match this site",
    );
  });

  // LEGACY tripwire: the legacy layout is signed only until the hard removal
  // date. After 2027-01-31 this fails while the branch still exists.
  it("legacy sign-in removal deadline", () => {
    const accepted = (() => {
      try {
        checkSignInMessage(legacy(), expected);
        return true;
      } catch {
        return false;
      }
    })();
    expect(
      accepted ? Date.now() : 0,
      "Remove the legacy branch of checkSignInMessage (2027-01-31)",
    ).toBeLessThan(Date.parse("2027-02-01T00:00:00Z"));
  });

  it("asks for the wallet's chain and origin, and never signs a mismatched message", async () => {
    const api = stubApi((call) =>
      call.url.endsWith("/challenge")
        ? { message: siwe({ domain: "evil.example", uri: "https://evil.example" }), nonce: NONCE }
        : { token: "wallet.session.jwt", wallet: signer.address },
    );
    const signed: string[] = [];
    await expect(
      ensureWalletSession(
        signer.address,
        async ({ message }) => {
          signed.push(message);
          return signer.signMessage({ message });
        },
        () => true,
        { chainId: 8453, origin: "https://xochi.fi" },
      ),
    ).rejects.toThrow("Sign-in message does not match this site");
    expect(api.calls.map((call) => call.body)).toEqual([
      { wallet: expected.wallet, chain_id: 8453, origin: "https://xochi.fi" },
    ]);
    expect(signed).toEqual([]);
    expect(getWalletToken()).toBeNull();
  });
});

it("solves a relayed SIWE challenge before signing and reuses the proof for verify", async () => {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const challenge = `${expires}.${"a".repeat(32)}.${"b".repeat(64)}`;
  const requests: (string | null)[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const proof = new Headers(init?.headers).get("X-Xochi-Relay-Proof");
    requests.push(proof);
    const response = proof
      ? Response.json(
          url.endsWith("/challenge") ? CHALLENGE : { wallet: TEST_WALLET, token: "proof.jwt" },
        )
      : Response.json({ relay_proof: { challenge, expires, difficulty: 19 } }, { status: 428 });
    Object.defineProperty(response, "url", { value: url });
    return Promise.resolve(response);
  });
  const answer = `${challenge}:00000000`;
  const token = await ensureWalletSession(
    TEST_WALLET,
    ({ message }) => {
      expect(requests).toEqual([null, answer]);
      expect(message).toBe(CHALLENGE.message);
      return Promise.resolve("0xsignature");
    },
    () => true,
    CONTEXT,
  );
  expect(requests).toEqual([null, answer, answer]);
  expect(token).toBe("proof.jwt");
});
