/**
 * PKCS#11 `DigestSigner` against a real SoftHSM token (no mocks).
 *
 * The signer-vector key (`TEST_PRIVATE_KEY`) is imported into the token as a
 * sensitive, non-extractable object, so the HSM's signatures can be held to
 * the same parity digests, public key and `signer_pubkey_hash` as the local
 * signer. SoftHSM signs with a random nonce, so roughly half of its raw
 * signatures are high-S: the adapter's normalization is exercised on every
 * run, and `validatedSignDigest` rejects anything it misses.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Barretenberg } from "@aztec-foundation/bb.js";
import { secp256k1 } from "@noble/curves/secp256k1";
import { recoverAddress } from "viem";
import { privateKeyToAddress } from "viem/accounts";

import {
  FileCredentialRootLedger,
  MemoryReplayDb,
  RawPrivateKeyLoader,
  bytesToHex,
  computeSignerPubkeyHash,
  loadLocalSigner,
  openPkcs11Signer,
  signCredentialRoot,
  signSignals,
  signSlotPayload,
  type DestroyableDigestSigner,
  type DigestSigner,
} from "../src/index.js";
import { validatedSignDigest } from "../src/keystore.js";
import { decodeEcPoint, normalizeEcdsaSignature } from "../src/pkcs11-signer.js";
import { MemoryAuditSink } from "../daemon/src/audit.js";
import type { DaemonConfig } from "../daemon/src/config.js";
import { openSigner } from "../daemon/src/custody.js";
import { signingPolicy } from "../daemon/src/handlers.js";
import { createDaemonServer } from "../daemon/src/server.js";
import {
  CREDENTIAL_ROOT_FIXTURE,
  PARITY,
  SIGNED_FIXTURE,
  SLOT_FIXTURE,
  TEST_PRIVATE_KEY,
} from "./helpers.js";
import {
  SOFTHSM_MODULE,
  SOFTHSM_REQUIRED,
  closeAllSessions,
  createSoftHsmToken,
  logOut,
  replaceKey,
  type SoftHsmToken,
} from "./softhsm.js";

const TEST_PUBLIC_KEY = secp256k1.getPublicKey(TEST_PRIVATE_KEY, false);
const TEST_ADDRESS = privateKeyToAddress(bytesToHex(TEST_PRIVATE_KEY));
/** A second valid scalar, for the mismatched key pair. */
const OTHER_PRIVATE_KEY = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);

/** The two Oracle deployments the provider signs for. */
const DEPLOYMENTS = [
  { name: "Base Sepolia", chainId: 84532n, oracle: "0x00000000000000000000000000000000000a4b05" },
  {
    name: "Ethereum Sepolia",
    chainId: 11155111n,
    oracle: "0x0000000000000000000000000000000000aa36a7",
  },
] as const;

describe("SoftHSM availability", () => {
  it("finds SoftHSM when CI requires it", () => {
    if (SOFTHSM_REQUIRED) expect(SOFTHSM_MODULE).toBeDefined();
  });
});

describe("normalizeEcdsaSignature / decodeEcPoint", () => {
  const digest = new Uint8Array(32).fill(9);

  it("flips a high-S signature to low-S and decodes DER", () => {
    const low = secp256k1.sign(digest, TEST_PRIVATE_KEY, { lowS: true });
    const high = new secp256k1.Signature(low.r, secp256k1.CURVE.n - low.s);
    expect(high.hasHighS()).toBe(true);
    expect(normalizeEcdsaSignature(high.toCompactRawBytes())).toEqual(low.toCompactRawBytes());
    expect(normalizeEcdsaSignature(high.toDERRawBytes())).toEqual(low.toCompactRawBytes());
    expect(() => normalizeEcdsaSignature(new Uint8Array(63))).toThrow(/undecodable/);
  });

  it("accepts DER-wrapped and raw points and refuses others", () => {
    const wrapped = new Uint8Array([0x04, 0x41, ...TEST_PUBLIC_KEY]);
    expect(decodeEcPoint(wrapped)).toEqual(decodeEcPoint(TEST_PUBLIC_KEY));
    expect(decodeEcPoint(TEST_PUBLIC_KEY).x).toEqual(TEST_PUBLIC_KEY.slice(1, 33));
    const offCurve = TEST_PUBLIC_KEY.slice();
    offCurve[64] ^= 1;
    expect(() => decodeEcPoint(offCurve)).toThrow(/not on secp256k1/);
    expect(() => decodeEcPoint(TEST_PUBLIC_KEY.slice(0, 33))).toThrow(/uncompressed/);
  });
});

describe.skipIf(SOFTHSM_MODULE === undefined)("PKCS#11 DigestSigner on SoftHSM", () => {
  let token: SoftHsmToken;
  let api: Barretenberg;
  let hsm: DestroyableDigestSigner;
  let local: DestroyableDigestSigner;

  const options = (overrides: Record<string, unknown> = {}) => ({
    modulePath: token.modulePath,
    tokenLabel: token.tokenLabel,
    pin: token.pin,
    label: "softhsm-test",
    ...overrides,
  });

  beforeAll(async () => {
    token = createSoftHsmToken(SOFTHSM_MODULE as string, [
      { kind: "generate", label: "generated", id: "01" },
      {
        kind: "import",
        label: "vector",
        id: "02",
        privateKey: TEST_PRIVATE_KEY,
        publicPoint: TEST_PUBLIC_KEY,
      },
      { kind: "generate", label: "extractable", id: "03", extractable: true },
      { kind: "generate", label: "p256", id: "04", curve: "p256" },
      {
        kind: "import",
        label: "mismatch",
        id: "05",
        privateKey: OTHER_PRIVATE_KEY,
        publicPoint: TEST_PUBLIC_KEY,
      },
      { kind: "generate", label: "ephemeral", id: "06" },
    ]);
    api = await Barretenberg.new();
    hsm = await openPkcs11Signer(options({ keyLabel: "vector", allowImportedKey: true }));
    local = await loadLocalSigner(new RawPrivateKeyLoader(TEST_PRIVATE_KEY, "local"));
  }, 60_000);

  afterAll(async () => {
    hsm?.destroy();
    local?.destroy();
    await api?.destroy();
    token?.cleanup();
  });

  it("exposes the token's public key", () => {
    expect(hsm.publicKeyX).toEqual(TEST_PUBLIC_KEY.slice(1, 33));
    expect(hsm.publicKeyY).toEqual(TEST_PUBLIC_KEY.slice(33, 65));
    expect(hsm.label).toBe("softhsm-test");
  });

  it("signs the 0x07 and 0x08 parity vectors", async () => {
    for (const [proofType, expected] of [
      [0x07, PARITY.signedPayloadHash],
      [0x08, PARITY.riskSignedPayloadHash],
    ] as const) {
      const signed = await signSignals(api, hsm, { ...SIGNED_FIXTURE, proofType });
      const reference = await signSignals(api, local, { ...SIGNED_FIXTURE, proofType });
      expect(bytesToHex(signed.payloadHash)).toBe(expected);
      expect(signed.signerPubkeyHash).toEqual(reference.signerPubkeyHash);
      expect(signed.pubkeyX).toEqual(reference.pubkeyX);
      expect(signed.pubkeyY).toEqual(reference.pubkeyY);
      const signature = secp256k1.Signature.fromCompact(signed.signature);
      expect(signature.hasHighS()).toBe(false);
      expect(secp256k1.verify(signed.signature, signed.payloadHash, TEST_PUBLIC_KEY)).toBe(true);
    }
  });

  it("signs the 0x09 slot parity vector", async () => {
    const signed = await signSlotPayload(api, hsm, SLOT_FIXTURE);
    expect(bytesToHex(signed.payloadHash)).toBe(PARITY.slotPayloadHash);
    expect(secp256k1.verify(signed.signature, signed.payloadHash, TEST_PUBLIC_KEY)).toBe(true);
  });

  it("signs the EIP-712 credential-root vector and recovers to the key's address", async () => {
    const signed = await signCredentialRoot(hsm, CREDENTIAL_ROOT_FIXTURE);
    expect(bytesToHex(signed.digest)).toBe(PARITY.credentialRootDigest);
    expect(signed.signer).toBe(TEST_ADDRESS.toLowerCase());
    expect(
      await recoverAddress({
        hash: bytesToHex(signed.digest),
        signature: bytesToHex(signed.signature),
      }),
    ).toBe(TEST_ADDRESS);
  });

  it.each(DEPLOYMENTS)("signs credential roots bound to $name", async (deployment) => {
    const signed = await signCredentialRoot(hsm, {
      ...CREDENTIAL_ROOT_FIXTURE,
      chainId: deployment.chainId,
      oracleAddress: deployment.oracle,
    });
    expect(bytesToHex(signed.digest)).not.toBe(PARITY.credentialRootDigest);
    expect(
      await recoverAddress({
        hash: bytesToHex(signed.digest),
        signature: bytesToHex(signed.signature),
      }),
    ).toBe(TEST_ADDRESS);
  });

  it("always returns validated low-S signatures under concurrency", async () => {
    const digests = Array.from({ length: 32 }, (_, i) => new Uint8Array(32).fill(i + 1));
    const results = await Promise.all(digests.map((digest) => validatedSignDigest(hsm, digest)));
    for (const result of results) {
      expect(secp256k1.Signature.fromCompact(result.signature).hasHighS()).toBe(false);
    }
  });

  it("opens a device-generated key with default options, by label or id", async () => {
    const byLabel = await openPkcs11Signer(options({ keyLabel: "generated" }));
    const byId = await openPkcs11Signer(options({ keyId: "0x01" }));
    try {
      expect(byId.publicKeyX).toEqual(byLabel.publicKeyX);
      const signed = await signSignals(api, byLabel, { ...SIGNED_FIXTURE, proofType: 0x07 });
      expect(signed.signerPubkeyHash).toEqual(
        await computeSignerPubkeyHash(api, byLabel.publicKeyX, byLabel.publicKeyY),
      );
    } finally {
      byLabel.destroy();
      byId.destroy();
    }
    // The shared signer is unaffected by the other sessions closing.
    await expect(validatedSignDigest(hsm, new Uint8Array(32).fill(1))).resolves.toBeDefined();
  });

  it("refuses an imported key unless allowImportedKey is set", async () => {
    await expect(openPkcs11Signer(options({ keyLabel: "vector" }))).rejects.toThrow(
      /not generated on the device/,
    );
  });

  it("refuses extractable, non-secp256k1 and mismatched keys", async () => {
    await expect(openPkcs11Signer(options({ keyLabel: "extractable" }))).rejects.toThrow(
      /extractable or not sensitive/,
    );
    await expect(openPkcs11Signer(options({ keyLabel: "p256" }))).rejects.toThrow(
      /not a secp256k1 key/,
    );
    await expect(
      openPkcs11Signer(options({ keyLabel: "mismatch", allowImportedKey: true })),
    ).rejects.toThrow(/failed its signing self-test/);
  });

  it("refuses a wrong PIN, an unknown token or key, and options without a key", async () => {
    // With no other signer open, the token itself checks the PIN.
    hsm.destroy();
    try {
      await expect(
        openPkcs11Signer(options({ keyLabel: "generated", pin: "000000" })),
      ).rejects.toThrow(/CKR_PIN_INCORRECT/);
    } finally {
      hsm = await openPkcs11Signer(options({ keyLabel: "vector", allowImportedKey: true }));
    }
    await expect(
      openPkcs11Signer(options({ keyLabel: "generated", tokenLabel: "no-such-token" })),
    ).rejects.toThrow(/exactly one PKCS#11 token/);
    await expect(openPkcs11Signer(options({ keyLabel: "missing" }))).rejects.toThrow(
      /exactly one EC private key/,
    );
    let message = "";
    try {
      await openPkcs11Signer(options());
    } catch (err) {
      message = String(err);
    }
    expect(message).toMatch(/keyLabel or keyId is required/);
    expect(message).not.toContain(token.pin);
  });

  it("refuses to sign after destroy, and destroy is idempotent", async () => {
    const signer = await openPkcs11Signer(options({ keyLabel: "generated" }));
    signer.destroy();
    signer.destroy();
    await expect(signer.signDigest(new Uint8Array(32))).rejects.toThrow(/was destroyed/);
  });

  /** A daemon on 127.0.0.1 around `signer`, for /healthz and /sign-credential-root. */
  async function daemonAround(
    signer: DigestSigner,
  ): Promise<{ url: string; close: () => Promise<void> }> {
    const now = 1_790_000_000;
    const config: DaemonConfig = {
      host: "127.0.0.1",
      port: 0,
      signer: {
        kind: "pkcs11",
        modulePath: token.modulePath,
        tokenLabel: token.tokenLabel,
        pinFile: "/unused",
        keyLabel: signer.label,
        keyId: undefined,
        allowImportedKey: false,
      },
      apiKey: "signals-key",
      credentialRootApiKey: "credential-root-key",
      tlsCertPath: undefined,
      tlsKeyPath: undefined,
      clientCaPath: undefined,
      signalsClientCns: undefined,
      credentialRootClientCns: undefined,
      auditLogPath: undefined,
      providerLabel: signer.label,
      chainId: 84532n,
      oracleAddress: DEPLOYMENTS[0].oracle,
      providerId: 1n,
      maxTimestampAgeSeconds: 300,
      maxTimestampSkewSeconds: 30,
      credentialRootMaxValiditySeconds: 3600,
      credentialRootLedgerDir: undefined,
      allowInsecureBind: false,
    };
    const server = createDaemonServer(
      {
        api,
        signer,
        replayDb: new MemoryReplayDb({ now: () => now }),
        audit: new MemoryAuditSink(),
        credentialRootLedger: await FileCredentialRootLedger.open(
          mkdtempSync(join(tmpdir(), "xochi-hsm-health-")),
        ),
      },
      config,
      signingPolicy(config, () => now),
    );
    const { host, port } = await server.listen();
    return { url: `http://${host}:${String(port)}`, close: () => server.close() };
  }

  async function postRoot(url: string, notAfterOffset: number): Promise<Response> {
    const now = 1_790_000_000;
    return fetch(`${url}/sign-credential-root`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer credential-root-key" },
      body: JSON.stringify({
        chainId: "84532",
        oracleAddress: DEPLOYMENTS[0].oracle,
        providerId: "1",
        root: `0x${"6b".repeat(32)}`,
        cid: "ipfs://Qm-health",
        notBefore: String(now - 60),
        notAfter: String(now + notAfterOffset),
      }),
    });
  }

  it("reopens and re-logs in after the token closes its session", async () => {
    const signer = await openPkcs11Signer(
      options({ keyLabel: "generated", label: "recovering", reopenMinIntervalMs: 0 }),
    );
    const daemon = await daemonAround(signer);
    const digest = new Uint8Array(32).fill(0x2a);
    try {
      expect((await fetch(`${daemon.url}/healthz`)).status).toBe(200);

      // Lost under a request: the sign reopens the session and succeeds.
      closeAllSessions(token);
      expect((await postRoot(daemon.url, 600)).status).toBe(200);

      // Lost while idle: /healthz notices, reopens, and stays healthy.
      closeAllSessions(token);
      expect((await fetch(`${daemon.url}/healthz`)).status).toBe(200);
      const signed = await validatedSignDigest(signer, digest);
      expect(signed.publicKeyX).toEqual(signer.publicKeyX);

      // Logged out with the session still open: /healthz sees a public session
      // and reopens; a sign hits CKR_USER_NOT_LOGGED_IN and reopens.
      logOut(token);
      expect((await fetch(`${daemon.url}/healthz`)).status).toBe(200);
      logOut(token);
      expect((await postRoot(daemon.url, 700)).status).toBe(200);
      await validatedSignDigest(signer, digest);

      // The shared signer, whose session died too, recovers on its next sign.
      await expect(validatedSignDigest(hsm, digest)).resolves.toMatchObject({
        publicKeyX: hsm.publicKeyX,
      });
    } finally {
      await daemon.close();
      signer.destroy();
    }
  });

  it("reports unhealthy while the key is unreachable and refuses a replaced key", async () => {
    const signer = await openPkcs11Signer(
      options({ keyLabel: "ephemeral", label: "ephemeral", reopenMinIntervalMs: 0 }),
    );
    const daemon = await daemonAround(signer);
    const digest = new Uint8Array(32).fill(0x3b);
    try {
      expect((await fetch(`${daemon.url}/healthz`)).status).toBe(200);

      replaceKey(token, "ephemeral", false);
      const down = await fetch(`${daemon.url}/healthz`);
      expect(down.status).toBe(503);
      expect(await down.json()).toEqual({
        error: "signer unavailable",
        code: "SIGNER_UNAVAILABLE",
      });
      await expect(signer.signDigest(digest)).rejects.toThrow(/could not reopen it/);
      const refused = await postRoot(daemon.url, 600);
      expect(refused.status).toBe(500);
      expect(await refused.json()).toMatchObject({ code: "SIGN_FAILED" });

      // A new key under the same label is a different key pair: never adopted.
      replaceKey(token, "ephemeral", true);
      expect((await fetch(`${daemon.url}/healthz`)).status).toBe(503);
      await expect(signer.signDigest(digest)).rejects.toThrow(/different key pair/);
    } finally {
      await daemon.close();
      signer.destroy();
    }
  });

  it("throttles reopen attempts", async () => {
    const signer = await openPkcs11Signer(options({ keyLabel: "generated", label: "throttled" }));
    try {
      closeAllSessions(token);
      await expect(signer.checkHealth()).resolves.toBeUndefined();
      closeAllSessions(token);
      // The first reopen was just now; the default 1 s throttle refuses another.
      await expect(signer.signDigest(new Uint8Array(32).fill(1))).rejects.toThrow(
        /session is lost/,
      );
      await new Promise((resolve) => setTimeout(resolve, 1_050));
      await expect(validatedSignDigest(signer, new Uint8Array(32).fill(1))).resolves.toBeDefined();
    } finally {
      signer.destroy();
    }
  });

  it("checks a second signer's PIN against the login this process already holds", async () => {
    // `hsm` keeps this process logged in to the token.
    await validatedSignDigest(hsm, new Uint8Array(32).fill(5));
    let message = "";
    try {
      await openPkcs11Signer(options({ keyLabel: "generated", pin: "000000" }));
    } catch (err) {
      message = String(err);
    }
    expect(message).toMatch(/does not match the PIN this process logged in with/);
    expect(message).not.toContain("000000");
    expect(message).not.toContain(token.pin);

    const second = await openPkcs11Signer(options({ keyLabel: "generated" }));
    try {
      await expect(validatedSignDigest(second, new Uint8Array(32).fill(6))).resolves.toBeDefined();
    } finally {
      second.destroy();
    }
  });

  describe.each(DEPLOYMENTS)("reference daemon on $name", (deployment) => {
    it("signs through the HSM and refuses a replay across restarts", async () => {
      const directory = mkdtempSync(join(tmpdir(), "xochi-hsm-daemon-"));
      const pinFile = join(directory, "pin");
      writeFileSync(pinFile, `${token.pin}\n`, { mode: 0o600 });
      const ledgerDir = join(directory, "ledger");
      const now = 1_790_000_000;
      const config: DaemonConfig = {
        host: "127.0.0.1",
        port: 0,
        signer: {
          kind: "pkcs11",
          modulePath: token.modulePath,
          tokenLabel: token.tokenLabel,
          pinFile,
          keyLabel: "generated",
          keyId: undefined,
          allowImportedKey: false,
        },
        apiKey: "signals-key",
        credentialRootApiKey: "credential-root-key",
        tlsCertPath: undefined,
        tlsKeyPath: undefined,
        clientCaPath: undefined,
        signalsClientCns: undefined,
        credentialRootClientCns: undefined,
        auditLogPath: undefined,
        providerLabel: "hsm-daemon",
        chainId: deployment.chainId,
        oracleAddress: deployment.oracle,
        providerId: 1n,
        maxTimestampAgeSeconds: 300,
        maxTimestampSkewSeconds: 30,
        credentialRootMaxValiditySeconds: 3600,
        credentialRootLedgerDir: ledgerDir,
        allowInsecureBind: false,
      };
      const body = {
        chainId: deployment.chainId.toString(),
        oracleAddress: deployment.oracle,
        providerId: "1",
        root: `0x${"5a".repeat(32)}`,
        cid: "ipfs://Qm-hsm",
        notBefore: String(now - 60),
        notAfter: String(now + 1800),
      };

      const run = async (): Promise<Response> => {
        const signer = await openSigner(config);
        const server = createDaemonServer(
          {
            api,
            signer,
            replayDb: new MemoryReplayDb({ now: () => now }),
            audit: new MemoryAuditSink(),
            credentialRootLedger: await FileCredentialRootLedger.open(ledgerDir),
          },
          config,
          signingPolicy(config, () => now),
        );
        try {
          const { host, port } = await server.listen();
          return await fetch(`http://${host}:${String(port)}/sign-credential-root`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer credential-root-key",
            },
            body: JSON.stringify(body),
          });
        } finally {
          await server.close();
          signer.destroy();
        }
      };

      try {
        const first = await run();
        expect(first.status).toBe(200);
        const signed = (await first.json()) as {
          signature: `0x${string}`;
          digest: `0x${string}`;
          signer: string;
        };
        const generated = await openPkcs11Signer(options({ keyLabel: "generated" }));
        try {
          const publicKey = new Uint8Array([
            0x04,
            ...generated.publicKeyX,
            ...generated.publicKeyY,
          ]);
          expect(
            secp256k1.verify(signed.signature.slice(2, 130), signed.digest.slice(2), publicKey),
          ).toBe(true);
        } finally {
          generated.destroy();
        }
        expect(signed.signer).toBe(
          (
            await recoverAddress({ hash: signed.digest, signature: signed.signature })
          ).toLowerCase(),
        );

        const replay = await run();
        expect(replay.status).toBe(409);
        expect(await replay.json()).toMatchObject({ code: "REPLAY_REFUSED" });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  });
});
