/**
 * Peer's wallet-signed request auth, held to the documented contract
 * (docs.peer.xyz/developer/server-side-integration): seven LF-joined lines, no
 * trailing newline, the exact target and body bytes, a fresh signature per
 * request, no Authorization header, and only bounded error codes surfaced.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { recoverMessageAddress } from "viem";
import {
  PeerApiError,
  peerEnrollIdentity,
  peerSignIntentV3,
  peerWalletAudience,
  peerWalletFetch,
  peerWalletMessage,
  PEER_WALLET_EXPIRY_S,
} from "./walletAuth.js";

// A fixed test-only key: it signs nothing but these messages.
const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const NOW = Date.parse("2026-12-14T00:00:00.000Z");
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function signer() {
  const signMessage = vi.fn((message: string) => account.signMessage({ message }));
  return {
    signMessage,
    signer: {
      baseUrl: "https://api.zkp2p.xyz",
      audience: "peer-prod",
      address: account.address,
      signMessage,
      now: () => NOW,
    },
  };
}
function stubFetch(status: number, json: unknown) {
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify(json), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Peer wallet-signed requests", () => {
  it("builds the documented message byte for byte", () => {
    expect(
      peerWalletMessage({
        audience: "peer-prod",
        wallet: "0xABCDEF0000000000000000000000000000000001",
        method: "GET",
        target: "/v3/identity?platform=revolut&callerAddress=0xABC",
        bodySha256: EMPTY_SHA256,
        expires: "1797206640",
      }),
    ).toBe(
      [
        "Peer API request v1",
        "Audience: peer-prod",
        "Wallet: 0xabcdef0000000000000000000000000000000001",
        "Method: GET",
        "Target: /v3/identity?platform=revolut&callerAddress=0xABC",
        `Body SHA-256: ${EMPTY_SHA256}`,
        "Expires: 1797206640",
      ].join("\n"),
    );
  });

  it("knows only production's audience", () => {
    expect(peerWalletAudience("production")).toBe("peer-prod");
    expect(peerWalletAudience("staging")).toBeUndefined();
    expect(peerWalletAudience("preproduction")).toBeUndefined();
  });

  it("signs the exact body it sends, with the three headers and no Authorization", async () => {
    const fetch = stubFetch(200, { responseObject: { signedIntent: "0x01" } });
    const { signer: s, signMessage } = signer();
    const request = { b: 1, a: "x" } as never;
    await peerSignIntentV3(request, s);
    expect(signMessage).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.zkp2p.xyz/v3/sign");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(Object.keys(headers).sort()).toEqual([
      "Content-Type",
      "X-Peer-Wallet-Address",
      "X-Peer-Wallet-Expires",
      "X-Peer-Wallet-Signature",
    ]);
    expect(headers["Content-Type"]).toBe("application/json");
    const expires = String(Math.floor(NOW / 1000) + PEER_WALLET_EXPIRY_S);
    expect(headers["X-Peer-Wallet-Expires"]).toBe(expires);
    expect(Number(expires) - NOW / 1000).toBeLessThanOrEqual(300);
    const body = init.body as string;
    expect(body).toBe(JSON.stringify(request));
    const message = signMessage.mock.calls[0]![0];
    expect(message).toBe(
      peerWalletMessage({
        audience: "peer-prod",
        wallet: account.address,
        method: "POST",
        target: "/v3/sign",
        bodySha256: createHash("sha256").update(body).digest("hex"),
        expires,
      }),
    );
    await expect(
      recoverMessageAddress({
        message,
        signature: headers["X-Peer-Wallet-Signature"] as `0x${string}`,
      }),
    ).resolves.toBe(account.address);
  });

  it("hashes the empty string and sends no body or Content-Type for a GET", async () => {
    const fetch = stubFetch(200, { responseObject: { verified: false } });
    const { signer: s, signMessage } = signer();
    await peerWalletFetch({ ...s, method: "GET", target: "/v3/identity?platform=wise" });
    expect(signMessage.mock.calls[0]![0]).toContain(`Body SHA-256: ${EMPTY_SHA256}`);
    const init = fetch.mock.calls[0]![1];
    expect(init.body).toBeUndefined();
    expect(init.headers).not.toHaveProperty("Content-Type");
  });

  it("signs every request anew: one signature per call, never reused", async () => {
    stubFetch(200, { responseObject: { signedIntent: "0x01" } });
    const { signer: s, signMessage } = signer();
    await peerSignIntentV3({} as never, s);
    await peerSignIntentV3({} as never, s);
    expect(signMessage).toHaveBeenCalledTimes(2);
  });

  it("enrolls by submitting the attestation unchanged", async () => {
    const fetch = stubFetch(200, { success: true });
    const { signer: s, signMessage } = signer();
    const attestation = { platform: "wise", actionType: "register_wise", signature: "0x02" };
    await peerEnrollIdentity(attestation, s);
    expect(signMessage).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]![0]).toBe("https://api.zkp2p.xyz/v3/identity");
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
      identityAttestation: attestation,
    });
  });

  it("surfaces only Peer's status and bounded error code, never its message", async () => {
    stubFetch(403, {
      success: false,
      message: "Verify your payment account before creating an intent",
      errorCode: "intent_identity_required",
    });
    const error = await peerSignIntentV3({} as never, signer().signer).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PeerApiError);
    expect(error).toMatchObject({ status: 403, code: "intent_identity_required" });
    expect(String(error)).not.toContain("Verify your payment account");

    stubFetch(401, { errorCode: "Bad <script>" });
    await expect(peerSignIntentV3({} as never, signer().signer)).rejects.toMatchObject({
      status: 401,
      code: undefined,
    });
  });
});
