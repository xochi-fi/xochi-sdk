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

// LEGACY: the "Sign in" challenges below are a pre-EIP-4361 server's answer,
// which the client signs as before until 2027-01-31.
const CONTEXT = { chainId: 8453, origin: "https://xochi.fi" };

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
        ? { message: "Sign in", nonce: "nonce" }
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
      expect(signedMessages).toEqual(["Sign in"]);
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

  it.each([null, "shared.wallet.jwt"])(
    "refuses abandoned authority before requesting a challenge or using shared token %s",
    async (token) => {
      if (token) {
        sessionStorage.setItem(
          STORAGE_KEYS.walletSession,
          JSON.stringify({ token, wallet: TEST_WALLET.toLowerCase() }),
        );
      }
      const api = stubApi(() => ({ message: "Sign in", nonce: "nonce" }));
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
        return isChallenge
          ? { message: "Sign in", nonce: "nonce" }
          : { token: "wallet.session.jwt", wallet: TEST_WALLET };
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
        stage === "challenge"
          ? { message: "Sign in", nonce: "nonce" }
          : { token: "wallet.session.jwt", wallet: TEST_WALLET },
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

  // LEGACY (remove on or after 2027-01-31): a pre-EIP-4361 server's message.
  it("signs a pre-EIP-4361 server's plain-text message as before", () => {
    const legacy = [
      "xochi.fi wants you to sign in with your Ethereum account:",
      expected.wallet,
      "",
      "Sign in to Xochi. This request will not trigger a transaction or cost gas.",
      "",
      "Nonce: 3b6a1c2e-0000-4000-8000-000000000000",
      "Issued At: 2026-12-13T00:00:00.000Z",
    ].join("\n");
    expect(() => checkSignInMessage(legacy, expected)).not.toThrow();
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
