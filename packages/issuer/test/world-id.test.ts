/**
 * The World ID instance's parts, without a chain:
 *
 * - RP signatures and signal hashes equal World's own (`@worldcoin/idkit-core`
 *   4.6.0, a dev dependency: the side of the equality this repo cannot edit);
 * - the verify client against a local fake World (`world-fake.ts`, a real
 *   HTTP server): verified, refused, a bad RP signature, another environment,
 *   an outage, a hang;
 * - the least-linking nullifier store: no wallet and no nullifier in the file
 *   once committed, the crash window resolved at startup, another action
 *   refused;
 * - the configuration: all World ID variables or none, World path only.
 */

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hashSignal } from "@worldcoin/idkit-core/hashing";
import { computeRpSignatureMessage, signRequest } from "@worldcoin/idkit-core/signing";
import { bytesToHex, recoverMessageAddress, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { privateKeyToAddress } from "viem/accounts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ConfigError, checkWorldIdEnvironment, loadConfig } from "../src/config.ts";
import { IssuerStore, StateError } from "../src/store.ts";
import { NullifierStore, parseNullifier } from "../src/world-id/nullifiers.ts";
import {
  IdkitResultSchema,
  WORLD_ORB_CREDENTIAL_ATTRIBUTE,
  issuerRefusalBody,
  worldIdCredentialRequestMessage,
} from "../src/world-id/request.ts";
import {
  RpNonceBook,
  RpSigner,
  loadRpSigner,
  rpSignatureMessage,
  walletSignalHash,
} from "../src/world-id/rp.ts";
import {
  WorldIdBusy,
  WorldIdRejected,
  WorldIdUnavailable,
  WorldIdVerifier,
  worldVerifyBody,
} from "../src/world-id/verify.ts";
import { FakeWorld } from "./world-fake.ts";
import { credentialRequestMessage } from "../../widget/src/credential/request.ts";

const SIGNING_KEY = `0x${"5a".repeat(32)}` as Hex;
const OTHER_KEY = `0x${"6b".repeat(32)}` as Hex;
const APP_ID = "app_staging_xochi";
const RP_ID = "rp_0123456789abcdef";
const ACTION = "xochi-personhood-84532";
const HOLDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Address;
const OTHER_HOLDER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Address;
/** holders.json of a fresh instance, and of one with a World ID holder. */
const FRESH = { worldIdHolders: 0, published: false };
const SOME_HOLDERS = { worldIdHolders: 1, published: true };
const IDENTITY = {
  providerId: 4,
  chainId: 84532,
  oracle: "0xC07a6Cb873135474674c3eFb4769573583558386",
} as const;

describe("World ID RP signatures and signal hashes match World's", () => {
  it("builds the RP signature message World's computeRpSignatureMessage builds", () => {
    for (const [nonce, created, expires, action] of [
      [`0x${"00".repeat(31)}01`, 1, 301, ACTION],
      [`0x00${"ff".repeat(31)}`, 1_788_000_000, 1_788_000_300, "a"],
      [`0x${"12".repeat(32)}`, 2 ** 40, 2 ** 40 + 5, "xochi-personhood-11155111-v2"],
    ] as const) {
      const ours = rpSignatureMessage(nonce as Hex, created, expires, action);
      const worlds = computeRpSignatureMessage(
        Uint8Array.from(Buffer.from(nonce.slice(2), "hex")),
        created,
        expires,
        action,
      );
      expect(bytesToHex(ours)).toBe(bytesToHex(worlds));
      expect(ours.length).toBe(81);
    }
  });

  it("signs contexts World's check accepts, as World's signRequest does", async () => {
    const signer = new RpSigner(SIGNING_KEY, RP_ID);
    expect(signer.address).toBe(privateKeyToAddress(SIGNING_KEY));
    const now = Math.floor(Date.now() / 1_000);
    const context = await signer.sign(ACTION, new RpNonceBook(), now);
    expect(context).toMatchObject({ rp_id: RP_ID, created_at: now, expires_at: now + 300 });
    expect(context.nonce).toMatch(/^0x00[0-9a-f]{62}$/);
    const recovered = await recoverMessageAddress({
      message: {
        raw: computeRpSignatureMessage(
          Uint8Array.from(Buffer.from(context.nonce.slice(2), "hex")),
          context.created_at,
          context.expires_at,
          ACTION,
        ),
      },
      signature: context.signature,
    });
    expect(recovered).toBe(signer.address);
    // World's own signer, read back through this repo's message: the same scheme.
    const worlds = signRequest({ signingKeyHex: SIGNING_KEY.slice(2), action: ACTION });
    expect(
      await recoverMessageAddress({
        message: {
          raw: rpSignatureMessage(worlds.nonce as Hex, worlds.createdAt, worlds.expiresAt, ACTION),
        },
        signature: worlds.sig as Hex,
      }),
    ).toBe(signer.address);
    expect(worlds.sig.slice(-2)).toMatch(/^(1b|1c)$/);
    expect(context.signature.slice(-2)).toMatch(/^(1b|1c)$/);
  });

  it("refuses a signing key whose address is not the configured signer address", () => {
    const key = generatePrivateKey();
    const address = privateKeyToAddress(key);
    expect(loadRpSigner(key, RP_ID, address).address).toBe(address);
    expect(loadRpSigner(key.slice(2), RP_ID, undefined).address).toBe(address);
    // The portal shows a checksummed address; any case of it matches.
    expect(loadRpSigner(key, RP_ID, address.toLowerCase() as Address).address).toBe(address);
    expect(() => loadRpSigner(generatePrivateKey(), RP_ID, address)).toThrow(
      /not ISSUER_WORLD_ID_SIGNER_ADDRESS/,
    );
  });

  it("refuses a signing key that is not 32 bytes of hex", () => {
    expect(() => new RpSigner("0x1234", RP_ID)).toThrow(/32 bytes/);
    expect(() => new RpSigner(`0x${"zz".repeat(32)}`, RP_ID)).toThrow(/32 bytes/);
  });

  it("hashes the wallet signal as World's hashSignal does, whatever its case", () => {
    // World's documented hash of the empty signal.
    expect(hashSignal("")).toBe(
      "0x00c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a4",
    );
    for (const holder of [HOLDER, OTHER_HOLDER]) {
      expect(walletSignalHash(holder)).toBe(hashSignal(holder));
      expect(walletSignalHash(holder)).toBe(hashSignal(holder.toLowerCase()));
    }
    expect(walletSignalHash(HOLDER)).not.toBe(walletSignalHash(OTHER_HOLDER));
  });
});

describe("stateless RP nonces", () => {
  it("expire 300 s after they were issued, and are spent once", () => {
    const book = new RpNonceBook();
    const t = 1_788_000_000;
    const { nonce, createdAt, expiresAt } = book.issue(t);
    expect({ createdAt, expiresAt }).toEqual({ createdAt: t, expiresAt: t + 300 });
    // A field element, like IDKit's own nonces.
    expect(nonce).toMatch(/^0x00[0-9a-f]{62}$/);
    expect(book.check(nonce, t + 10)).toBe("ok");
    expect(book.spend(nonce, t + 10)).toBe("ok");
    expect(book.spend(nonce, t + 11)).toBe("spent");
    expect(book.check(nonce, t + 300)).toBe("spent");
    expect(book.check(nonce, t + 301)).toBe("expired");
  });

  it("refund a spent nonce once, never twice", () => {
    const book = new RpNonceBook();
    const t = 1_788_000_000;
    const { nonce } = book.issue(t);
    expect(book.spend(nonce, t)).toBe("ok");
    expect(book.refund(nonce)).toBe(true);
    expect(book.spend(nonce, t + 1)).toBe("ok");
    expect(book.refund(nonce)).toBe(false);
    expect(book.spend(nonce, t + 2)).toBe("spent");
    // A nonce never spent has nothing to refund.
    expect(book.refund(book.issue(t).nonce)).toBe(false);
  });

  it("forget spent nonces by a monotonic clock: a wall clock stepped back reopens nothing", () => {
    let mono = 0;
    const book = new RpNonceBook(undefined, undefined, () => mono);
    const t = 1_788_000_000;
    const { nonce } = book.issue(t);
    expect(book.spend(nonce, t + 10)).toBe("ok");
    // The wall clock jumps ahead and prunes nothing: only monotonic time does.
    book.spend(book.issue(t + 400).nonce, t + 400);
    expect(book.spentCount).toBe(2);
    // Stepped back inside the nonce's lifetime: still spent, never reopened.
    expect(book.check(nonce, t + 20)).toBe("spent");
    expect(book.spend(nonce, t + 20)).toBe("spent");
    // Only once its whole lifetime (plus skew) has passed by the monotonic clock is it forgotten.
    mono = (300 + 60) * 1_000 + 1;
    book.spend(book.issue(t + 30).nonce, t + 30);
    expect(book.spentCount).toBe(1);
  });

  it("recover from a forward wall-clock step at once, without a restart", () => {
    const book = new RpNonceBook(undefined, undefined, () => 0);
    const t = 1_788_000_000;
    // The clock steps a day ahead: a context issued then, and spent.
    const ahead = book.issue(t + 86_400);
    expect(book.spend(ahead.nonce, t + 86_400)).toBe("ok");
    // Back to the right time: new contexts work immediately (no floor holds them expired).
    const fresh = book.issue(t);
    expect(book.check(fresh.nonce, t)).toBe("ok");
    expect(book.spend(fresh.nonce, t + 5)).toBe("ok");
    // The context issued while the clock was ahead reads as dated in the future: refused.
    expect(book.check(book.issue(t + 86_400).nonce, t)).toBe("unknown");
  });

  it("are unknown when made by another book (another process), changed, or dated ahead", () => {
    const book = new RpNonceBook();
    const t = 1_788_000_000;
    const { nonce } = book.issue(t);
    expect(new RpNonceBook().check(nonce, t)).toBe("unknown");
    const flipped = `${nonce.slice(0, -1)}${nonce.endsWith("0") ? "1" : "0"}` as Hex;
    expect(book.check(flipped, t)).toBe("unknown");
    expect(book.check(`0x${"00".repeat(32)}`, t)).toBe("unknown");
    expect(book.check(book.issue(t + 120).nonce, t)).toBe("unknown");
    expect(book.check(book.issue(t + 30).nonce, t)).toBe("ok");
  });

  it("sign contexts whose times are the nonce's", async () => {
    const book = new RpNonceBook();
    const context = await new RpSigner(SIGNING_KEY, RP_ID).sign(ACTION, book, 1_788_000_000);
    expect(context).toMatchObject({ created_at: 1_788_000_000, expires_at: 1_788_000_300 });
    expect(book.check(context.nonce, 1_788_000_100)).toBe("ok");
  });
});

describe("World ID wire format", () => {
  it("marks World ID credentials with their own private attribute", () => {
    expect(WORLD_ORB_CREDENTIAL_ATTRIBUTE).toBe(
      BigInt(`0x${Buffer.from("XOCHI_WORLD_ORB").toString("hex")}`).toString(),
    );
  });

  it("signs a message that never passes as a plain credential request", () => {
    const fields = {
      issuer: "https://issuer-world-stg.xochi.fi",
      chainId: 84532,
      oracle: IDENTITY.oracle,
      holder: HOLDER,
      nonce: `0x${"ab".repeat(32)}` as Hex,
      issuedAt: 1_788_000_000,
    };
    const world = worldIdCredentialRequestMessage({
      ...fields,
      worldIdAction: ACTION,
      worldIdNonce: `0x${"cd".repeat(32)}`,
    });
    expect(world.split("\n")[0]).toBe("Xochi World ID credential request");
    expect(world).not.toBe(credentialRequestMessage(fields));
    expect(world).toContain(`World ID nonce: 0x${"cd".repeat(32)}`);
  });

  it("reads only an orbLegacy result with one response", () => {
    const result = {
      protocol_version: "3.0",
      nonce: `0x${"00".repeat(32)}`,
      action: ACTION,
      environment: "staging",
      responses: [
        {
          identifier: "orb",
          signal_hash: hashSignal(HOLDER),
          proof: "0x1234",
          merkle_root: "0x01",
          nullifier: "0x02",
        },
      ],
      extra: "forwarded unchanged",
    };
    expect(IdkitResultSchema.safeParse(result).success).toBe(true);
    for (const bad of [
      { ...result, protocol_version: "4.0" },
      { ...result, responses: [] },
      { ...result, responses: [...result.responses, ...result.responses] },
      { ...result, responses: [{ ...result.responses[0], identifier: "document" }] },
      { ...result, action: undefined },
    ]) {
      expect(IdkitResultSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("answers World ID refusals in the version-1 body", () => {
    expect(issuerRefusalBody("WORLD_ID_UNAVAILABLE", "World ID is unavailable", 30)).toEqual({
      version: 1,
      code: "WORLD_ID_UNAVAILABLE",
      message: "World ID is unavailable",
      retryAfterSeconds: 30,
      error: "World ID is unavailable",
    });
  });
});

describe("World verify API client (fake World over HTTP)", () => {
  const world = new FakeWorld(APP_ID, "staging");
  const signer = new RpSigner(SIGNING_KEY, RP_ID);
  let verifier: WorldIdVerifier;

  beforeAll(async () => {
    await world.start();
    world.registerRp(RP_ID, signer.address);
    verifier = new WorldIdVerifier({
      baseUrl: world.url,
      rpId: RP_ID,
      action: ACTION,
      environment: "staging",
      timeoutMs: 500,
    });
  });
  afterAll(() => world.stop());
  afterEach(() => {
    world.mode = "ok";
  });

  /** As the issuer does: parse the holder's result, then verify the rebuilt body. */
  const verifyRaw = (result: unknown) => verifier.verify(IdkitResultSchema.parse(result));

  const proveFor = async (signal: string, key = SIGNING_KEY) =>
    world.prove({
      action: ACTION,
      rpContext: await new RpSigner(key, RP_ID).sign(
        ACTION,
        new RpNonceBook(),
        Math.floor(Date.now() / 1_000),
      ),
      signal,
      human: "alice",
      acceptBadRpSignature: key !== SIGNING_KEY,
    });

  it("verifies a result World minted, sending only the fields the issuer checked", async () => {
    const result = await proveFor(HOLDER);
    // Fields the holder added are not forwarded (the fake refuses any extra field).
    const padded = {
      ...result,
      extra: "not forwarded",
      responses: [{ ...result.responses[0], also: "not forwarded" }],
    };
    await expect(verifyRaw(padded)).resolves.toBeUndefined();
    const call = world.verifyCalls.at(-1);
    expect(call?.rpId).toBe(RP_ID);
    expect(call?.body).toEqual(result);
    expect(call?.body).toEqual(worldVerifyBody(IdkitResultSchema.parse(padded)));
    expect(JSON.stringify(call?.body)).not.toContain("not forwarded");
  });

  it("reads World's per-result code: a repeat human is already used, not a bad proof", async () => {
    world.mode = "replayed";
    const refused = await verifyRaw(await proveFor(HOLDER)).catch((error: unknown) => error);
    world.mode = "ok";
    expect(refused).toBeInstanceOf(WorldIdRejected);
    expect(refused).toMatchObject({
      worldCode: "all_verifications_failed",
      resultCodes: ["max_verifications_reached"],
      alreadyUsed: true,
    });
    expect(
      new WorldIdRejected("all_verifications_failed", ["verification_error"]).alreadyUsed,
    ).toBe(false);
    expect(new WorldIdRejected("invalid_proof").alreadyUsed).toBe(false);
  });

  it("refuses a verified answer for another nullifier", async () => {
    world.mode = "other-nullifier";
    await expect(verifyRaw(await proveFor(HOLDER))).rejects.toMatchObject({
      worldCode: "nullifier_mismatch",
    });
  });

  it("is refused for a changed result, a bad RP signature or another environment", async () => {
    const result = await proveFor(HOLDER);
    const changed = structuredClone(result);
    (changed.responses[0] as { signal_hash: string }).signal_hash = hashSignal(OTHER_HOLDER);
    await expect(verifyRaw(changed)).rejects.toMatchObject({
      name: "WorldIdRejected",
      worldCode: "invalid_proof",
    });
    await expect(proveFor(HOLDER, OTHER_KEY).then((r) => verifyRaw(r))).rejects.toThrow(
      WorldIdRejected,
    );
    expect(
      await proveFor(HOLDER, OTHER_KEY).then((r) =>
        verifyRaw(r).catch((error: WorldIdRejected) => error.worldCode),
      ),
    ).toBe("invalid_rp_signature");
    world.mode = "other-environment";
    await expect(verifyRaw(await proveFor(HOLDER))).rejects.toMatchObject({
      worldCode: "environment_mismatch",
    });
  });

  it("reads World's documented answer: nullifier in hex or decimal, top level or in results", async () => {
    for (const mode of ["decimal-nullifier", "results-nullifier-only"] as const) {
      world.mode = mode;
      await expect(verifyRaw(await proveFor(HOLDER))).resolves.toBeUndefined();
    }
  });

  it("calls World's 429 an outage, not a refusal", async () => {
    world.mode = "rate-limited";
    await expect(verifyRaw(await proveFor(HOLDER))).rejects.toThrow(WorldIdUnavailable);
  });

  it("caps World calls in flight", async () => {
    const capped = new WorldIdVerifier({
      baseUrl: world.url,
      rpId: RP_ID,
      action: ACTION,
      environment: "staging",
      maxConcurrent: 2,
    });
    world.delayMs = 400;
    try {
      const results = await Promise.all([proveFor(HOLDER), proveFor(HOLDER), proveFor(HOLDER)]);
      const calls = world.verifyCalls.length;
      const first = capped.verify(IdkitResultSchema.parse(results[0]));
      const second = capped.verify(IdkitResultSchema.parse(results[1]));
      expect(capped.callsInFlight).toBe(2);
      await expect(capped.verify(IdkitResultSchema.parse(results[2]))).rejects.toThrow(WorldIdBusy);
      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
      expect(world.verifyCalls.length).toBe(calls + 2);
      expect(capped.callsInFlight).toBe(0);
      await expect(capped.verify(IdkitResultSchema.parse(results[2]))).resolves.toBeUndefined();
    } finally {
      world.delayMs = 0;
    }
  });

  it("opens a breaker after repeated outages, and closes it once World answers", async () => {
    let clock = 1_000_000;
    const guarded = new WorldIdVerifier({
      baseUrl: world.url,
      rpId: RP_ID,
      action: ACTION,
      environment: "staging",
      breakerThreshold: 3,
      breakerCooloffMs: 30_000,
      now: () => clock,
    });
    const result = IdkitResultSchema.parse(await proveFor(HOLDER));
    world.mode = "down";
    for (let i = 0; i < 3; i += 1) {
      await expect(guarded.verify(result)).rejects.toMatchObject({ shortCircuited: false });
    }
    expect(guarded.breakerOpen).toBe(true);
    const calls = world.verifyCalls.length;
    await expect(guarded.verify(result)).rejects.toMatchObject({
      name: "WorldIdUnavailable",
      shortCircuited: true,
    });
    expect(world.verifyCalls.length).toBe(calls);
    // After the cool-off one call goes through; still down, the breaker opens again.
    clock += 30_001;
    await expect(guarded.verify(result)).rejects.toMatchObject({ shortCircuited: false });
    expect(guarded.breakerOpen).toBe(true);
    clock += 30_001;
    world.mode = "ok";
    await expect(guarded.verify(result)).resolves.toBeUndefined();
    expect(guarded.breakerOpen).toBe(false);
    expect(world.verifyCalls.length).toBe(calls + 2);
  });

  it("calls an outage, a hang or a closed port unavailable, not invalid", async () => {
    world.mode = "down";
    await expect(verifyRaw(await proveFor(HOLDER))).rejects.toThrow(WorldIdUnavailable);
    expect(await verifier.reachability()).toBe("ok"); // GET still answers (405)
    world.mode = "hang";
    await expect(verifyRaw(await proveFor(HOLDER))).rejects.toThrow(WorldIdUnavailable);
    const closed = new WorldIdVerifier({
      baseUrl: "http://127.0.0.1:9",
      rpId: RP_ID,
      action: ACTION,
      environment: "staging",
    });
    await expect(closed.verify(IdkitResultSchema.parse(await proveFor(HOLDER)))).rejects.toThrow(
      WorldIdUnavailable,
    );
    expect(await closed.reachability()).toBe("unreachable");
  });
});

describe("least-linking nullifier store", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "issuer-nullifiers-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const nullifier = parseNullifier(`0x${"2b".repeat(31)}`);
  const fileText = () => readFileSync(join(directory, "nullifiers.json"), "utf8");

  it("keeps only HMACs: no wallet once committed, never the nullifier", async () => {
    const store = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    const ref = store.ref(nullifier);
    expect(store.isTaken(ref)).toBe(false);
    store.reserve(ref, HOLDER);
    expect(store.isTaken(ref)).toBe(true);
    expect(fileText().toLowerCase()).toContain(HOLDER.slice(2).toLowerCase());
    store.commit(ref);
    const text = fileText().toLowerCase();
    expect(text).not.toContain(HOLDER.slice(2).toLowerCase());
    expect(text).not.toContain("2b".repeat(31));
    expect(text).not.toContain(nullifier.toString());
    expect(JSON.parse(text)).toMatchObject({ used: [ref], pending: [] });

    const reopened = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    expect(reopened.isTaken(reopened.ref(nullifier))).toBe(true);
    expect(reopened.size).toBe(1);
  });

  it("frees a reservation whose issuing failed", async () => {
    const store = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    const ref = store.ref(nullifier);
    store.reserve(ref, HOLDER);
    expect(() => store.reserve(ref, OTHER_HOLDER)).toThrow(/taken/);
    store.release(ref);
    expect(store.isTaken(ref)).toBe(false);
    expect(fileText().toLowerCase()).not.toContain(HOLDER.slice(2).toLowerCase());
  });

  it("resolves a crash's reservations at startup: kept if committed, freed if not", async () => {
    const store = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    const committed = store.ref(nullifier);
    const lost = store.ref(nullifier + 1n);
    store.reserve(committed, HOLDER);
    store.reserve(lost, OTHER_HOLDER);
    // The process dies here; holders.json lists HOLDER only (its publication committed).
    const restarted = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    expect(restarted.pendingCount).toBe(2);
    expect(
      await restarted.recover(
        (holder) => holder === HOLDER,
        async () => "absent" as const,
      ),
    ).toEqual({
      kept: 1,
      freed: 1,
      held: 0,
      adopted: [],
    });
    expect(restarted.isTaken(committed)).toBe(true);
    expect(restarted.isTaken(lost)).toBe(false);
    const text = fileText().toLowerCase();
    expect(text).not.toContain(HOLDER.slice(2).toLowerCase());
    expect(text).not.toContain(OTHER_HOLDER.slice(2).toLowerCase());
  });

  it("refuses a file for another action or deployment, and nullifiers outside the field", async () => {
    await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    await expect(NullifierStore.open(directory, IDENTITY, `${ACTION}-v2`, FRESH)).rejects.toThrow(
      StateError,
    );
    await expect(
      NullifierStore.open(directory, { ...IDENTITY, chainId: 11155111 }, ACTION, FRESH),
    ).rejects.toThrow(StateError);
    expect(() =>
      parseNullifier("0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001"),
    ).toThrow(RangeError);
  });

  it("refuses nullifiers.json without its key, and a missing file once World ID holders exist", async () => {
    const store = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    store.reserve(store.ref(nullifier), HOLDER);
    store.commit(store.ref(nullifier));
    rmSync(join(directory, "nullifier-key"));
    await expect(NullifierStore.open(directory, IDENTITY, ACTION, SOME_HOLDERS)).rejects.toThrow(
      /without .*nullifier-key/,
    );
    await expect(NullifierStore.open(directory, IDENTITY, ACTION, FRESH)).rejects.toThrow(
      StateError,
    );
    rmSync(join(directory, "nullifiers.json"));
    await expect(NullifierStore.open(directory, IDENTITY, ACTION, SOME_HOLDERS)).rejects.toThrow(
      /missing while holders.json has World ID holders/,
    );
    // Nothing on disk and no World ID holders: a fresh store, key and file together.
    const fresh = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    expect(fresh.size).toBe(0);
    expect(readFileSync(join(directory, "nullifier-key"), "utf8")).toMatch(/^[0-9a-f]{64}\n$/);
  });

  it("refuses a partial restore: fewer nullifiers than holders, another key, a key alone", async () => {
    const store = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    const ref = store.ref(nullifier);
    store.reserve(ref, HOLDER);
    store.commit(ref);
    // One nullifier, two World ID holders: nullifiers.json is older than holders.json.
    await expect(
      NullifierStore.open(directory, IDENTITY, ACTION, { worldIdHolders: 2, published: true }),
    ).rejects.toThrow(/fewer nullifiers than holders.json has World ID holders/);
    await expect(
      NullifierStore.open(directory, IDENTITY, ACTION, { worldIdHolders: 1, published: true }),
    ).resolves.toBeDefined();
    // A key from elsewhere (another instance, another backup): the check value differs.
    const keyPath = join(directory, "nullifier-key");
    const key = readFileSync(keyPath);
    writeFileSync(keyPath, `${"ab".repeat(32)}\n`);
    await expect(NullifierStore.open(directory, IDENTITY, ACTION, SOME_HOLDERS)).rejects.toThrow(
      /not the key .* was written with/,
    );
    writeFileSync(keyPath, key);
    // A key without nullifiers.json once the instance has published.
    rmSync(join(directory, "nullifiers.json"));
    await expect(
      NullifierStore.open(directory, IDENTITY, ACTION, { worldIdHolders: 0, published: true }),
    ).rejects.toThrow(/missing while holders.json has World ID holders or publications/);
  });

  it("holds a reservation whose publish may land, and recovery reads the chain", async () => {
    const store = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    const refs = [0n, 1n, 2n, 3n].map((offset) => store.ref(nullifier + offset));
    const roots = ["aa", "bb", "cc", "dd"].map((byte) => `0x${byte.repeat(32)}` as Hex);
    const holders = [HOLDER, OTHER_HOLDER, IDENTITY.oracle as Address, HOLDER];
    refs.forEach((ref, index) => {
      store.reserve(ref, holders[index] as Address);
      store.hold(ref, roots[index] as Hex, 1_788_000_000 + index);
    });
    const seen: [Hex, number][] = [];
    const restarted = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    const outcome = await restarted.recover(
      () => false,
      async (root, notAfter) => {
        seen.push([root, notAfter]);
        if (root === roots[0]) return "published";
        if (root === roots[1]) return "absent"; // past its notAfter
        if (root === roots[2]) throw new Error("RPC down");
        return "unknown"; // absent, but not yet past notAfter (or a lagging node)
      },
    );
    expect(outcome).toEqual({ kept: 1, freed: 1, held: 2, adopted: [HOLDER] });
    // Each lookup gets the notAfter stored with the hold.
    expect(seen).toEqual(roots.map((root, index) => [root, 1_788_000_000 + index]));
    expect(restarted.isTaken(refs[0] as string)).toBe(true);
    expect(restarted.isTaken(refs[1] as string)).toBe(false);
    expect(restarted.isTaken(refs[2] as string)).toBe(true);
    expect(restarted.isTaken(refs[3] as string)).toBe(true);
    expect(restarted.heldCount).toBe(2);
  });

  it("reuses a key whose fresh nullifiers.json never landed", async () => {
    const first = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    const ref = first.ref(nullifier);
    rmSync(join(directory, "nullifiers.json"));
    const again = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
    expect(again.ref(nullifier)).toBe(ref);
  });

  it("writes used refs sorted: issuance order does not show", async () => {
    const other = mkdtempSync(join(tmpdir(), "issuer-nullifiers-"));
    try {
      const a = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
      // The same key in the other directory, as if it were a copy of this instance.
      writeFileSync(join(other, "nullifier-key"), readFileSync(join(directory, "nullifier-key")));
      const b = await NullifierStore.open(other, IDENTITY, ACTION, FRESH);
      const refs = [nullifier, nullifier + 1n, nullifier + 2n].map((value) => a.ref(value));
      for (const ref of refs) {
        a.reserve(ref, HOLDER);
        a.commit(ref);
      }
      for (const ref of [...refs].reverse()) {
        b.reserve(ref, OTHER_HOLDER);
        b.commit(ref);
      }
      const read = (dir: string) => readFileSync(join(dir, "nullifiers.json"), "utf8");
      expect(read(directory)).toBe(read(other));
      expect(JSON.parse(read(directory)).used).toEqual([...refs].sort());
      // Recovery writes sorted too.
      const late = a.ref(nullifier - 1n);
      a.reserve(late, HOLDER);
      const restarted = await NullifierStore.open(directory, IDENTITY, ACTION, SOME_HOLDERS);
      await restarted.recover(
        () => true,
        async () => "absent" as const,
      );
      expect(JSON.parse(read(directory)).used).toEqual([...refs, late].sort());
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("settles a reservation by holders.json: kept once the wallet was recorded", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "issuer-world-settle-"));
    try {
      const holders = await IssuerStore.open(
        stateDir,
        join(stateDir, "issuance.json"),
        IDENTITY,
        false,
        ACTION,
      );
      const store = await NullifierStore.open(holders.directory, IDENTITY, ACTION, FRESH);
      const recorded = store.ref(nullifier);
      const lost = store.ref(nullifier + 1n);
      store.reserve(recorded, HOLDER);
      store.reserve(lost, OTHER_HOLDER);
      // HOLDER's publication committed (holders.json), then a later step failed.
      holders.commitPublication({
        holders: [],
        epoch: 1n,
        issuance: { providerId: 4, credentials: [] },
        publication: {
          epoch: "1",
          root: `0x${"01".repeat(32)}`,
          cid: "cid",
          tx: `0x${"02".repeat(32)}`,
          notBefore: 0,
          notAfter: 1,
          publishedAt: 0,
          credentials: 1,
        },
        worldIdHolder: HOLDER,
      });
      const isHolder = (holder: Address) => holders.isWorldIdHolder(holder);
      store.settle(recorded, HOLDER, isHolder);
      store.settle(lost, OTHER_HOLDER, isHolder);
      expect(store.isTaken(recorded)).toBe(true);
      expect(store.isTaken(lost)).toBe(false);
      expect(store.pendingCount).toBe(0);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("keys the HMAC per instance: the same nullifier has another ref elsewhere", async () => {
    const other = mkdtempSync(join(tmpdir(), "issuer-nullifiers-"));
    try {
      const a = await NullifierStore.open(directory, IDENTITY, ACTION, FRESH);
      const b = await NullifierStore.open(other, IDENTITY, ACTION, FRESH);
      expect(a.ref(nullifier)).not.toBe(b.ref(nullifier));
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("World ID holders in holders.json", () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "issuer-world-state-"));
  });
  afterEach(() => rmSync(stateDir, { recursive: true, force: true }));

  it("records World ID holders with the publication, and keeps them", async () => {
    const base = join(stateDir, "issuance.json");
    const store = await IssuerStore.open(stateDir, base, IDENTITY, false, ACTION);
    expect(store.isWorldIdHolder(HOLDER)).toBe(false);
    store.commitPublication({
      holders: [],
      epoch: 1n,
      issuance: { providerId: 4, credentials: [] },
      publication: {
        epoch: "1",
        root: `0x${"01".repeat(32)}`,
        cid: "cid",
        tx: `0x${"02".repeat(32)}`,
        notBefore: 0,
        notAfter: 1,
        publishedAt: 0,
        credentials: 1,
      },
      worldIdHolder: HOLDER,
    });
    const reopened = await IssuerStore.open(stateDir, base, IDENTITY, false, ACTION);
    expect(reopened.isWorldIdHolder(HOLDER)).toBe(true);
    expect(reopened.isWorldIdHolder(OTHER_HOLDER)).toBe(false);
  });

  it("keeps memory as it was when holders.json cannot be written", async () => {
    const base = join(stateDir, "issuance.json");
    const store = await IssuerStore.open(stateDir, base, IDENTITY, false, ACTION);
    const directory = join(stateDir, "issuer");
    chmodSync(directory, 0o500);
    try {
      expect(() =>
        store.commitPublication({
          holders: [],
          epoch: 1n,
          issuance: { providerId: 4, credentials: [] },
          publication: {
            epoch: "1",
            root: `0x${"01".repeat(32)}`,
            cid: "cid",
            tx: `0x${"02".repeat(32)}`,
            notBefore: 0,
            notAfter: 1,
            publishedAt: 0,
            credentials: 1,
          },
          worldIdHolder: HOLDER,
        }),
      ).toThrow();
    } finally {
      chmodSync(directory, 0o700);
    }
    expect(store.isWorldIdHolder(HOLDER)).toBe(false);
    expect(store.lastEpoch).toBe(0n);
  });

  it("refuses a test issuer's state for a World ID instance, and another action's", async () => {
    const base = join(stateDir, "issuance.json");
    await IssuerStore.open(stateDir, base, IDENTITY);
    await expect(IssuerStore.open(stateDir, base, IDENTITY, false, ACTION)).rejects.toThrow(
      /belongs to a test issuer/,
    );
    rmSync(join(stateDir, "issuer"), { recursive: true });
    await IssuerStore.open(stateDir, base, IDENTITY, false, ACTION);
    await expect(IssuerStore.open(stateDir, base, IDENTITY)).rejects.toThrow(
      /World ID instance for action/,
    );
    await expect(IssuerStore.open(stateDir, base, IDENTITY, false, `${ACTION}-v2`)).rejects.toThrow(
      StateError,
    );
  });
});

describe("World ID configuration", () => {
  const BASE = {
    ISSUER_PUBLIC_ORIGIN: "https://issuer-world-stg.xochi.fi",
    ISSUER_CHAIN_ID: "84532",
    ISSUER_RPC_URL: "https://sepolia.base.org",
    ISSUER_PROVIDER_ID: "1",
    ISSUER_SIGNER_DAEMON_URL: "http://127.0.0.1:8548",
    ISSUER_SIGNER_ROOT_API_KEY_FILE: "/run/secrets/root",
    ISSUER_PUBLISHER_KEYSTORE: "/var/lib/keystore",
    ISSUER_PUBLISHER_PASSWORD_FILE: "/run/secrets/password",
    ISSUER_STATE_DIR: "/var/lib/issuer-world",
  };
  const WORLD = {
    ISSUER_WORLD_ID_APP_ID: APP_ID,
    ISSUER_WORLD_ID_RP_ID: RP_ID,
    ISSUER_WORLD_ID_ACTION: ACTION,
    ISSUER_WORLD_ID_ENVIRONMENT: "staging",
    ISSUER_WORLD_ID_SIGNING_KEY_FILE: "/run/secrets/world-id-signing-key",
  };

  it("is a World ID instance with every variable, the test issuer with none", () => {
    expect(loadConfig(BASE).worldId).toBeUndefined();
    expect(loadConfig({ ...BASE, ...WORLD }).worldId).toEqual({
      appId: APP_ID,
      rpId: RP_ID,
      action: ACTION,
      environment: "staging",
      signingKeyFile: "/run/secrets/world-id-signing-key",
      signerAddress: undefined,
      verifyUrl: "https://developer.world.org",
      recoveryIntervalSeconds: 60,
    });
    const signer = "0x7f6fe8c15c0545a9bc750a5e96d63a8d828443d9";
    expect(
      loadConfig({ ...BASE, ...WORLD, ISSUER_WORLD_ID_SIGNER_ADDRESS: signer }).worldId
        ?.signerAddress,
    ).toBe("0x7F6Fe8C15c0545a9bc750A5e96d63A8d828443d9");
    expect(() => loadConfig({ ...BASE, ISSUER_WORLD_ID_SIGNER_ADDRESS: signer })).toThrow(
      /World ID instance only/,
    );
    expect(() =>
      loadConfig({ ...BASE, ...WORLD, ISSUER_WORLD_ID_SIGNER_ADDRESS: "0x1234" }),
    ).toThrow(ConfigError);
  });

  it("refuses some World ID variables without the others", () => {
    const { ISSUER_WORLD_ID_SIGNING_KEY_FILE: _, ...partial } = WORLD;
    expect(() => loadConfig({ ...BASE, ...partial })).toThrow(
      /missing ISSUER_WORLD_ID_SIGNING_KEY_FILE/,
    );
  });

  it("serves the World ID path only: no compliance signals beside it", () => {
    expect(() =>
      loadConfig({
        ...BASE,
        ...WORLD,
        ISSUER_SIGNAL_DAEMONS: "1=http://127.0.0.1:8548",
        ISSUER_SIGNAL_API_KEY_FILES: "1=/run/secrets/signals",
      }),
    ).toThrow(ConfigError);
  });

  it("asks only World's own verify API, a loopback fake only on a local chain", () => {
    const local = {
      ISSUER_RPC_URL: "http://127.0.0.1:8545",
      ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: "1",
    };
    for (const url of ["https://evil.example", "https://developer.world.org.evil.example"]) {
      expect(() => loadConfig({ ...BASE, ...WORLD, ISSUER_WORLD_ID_VERIFY_URL: url })).toThrow(
        /ISSUER_WORLD_ID_VERIFY_URL must be https:\/\/developer\.world\.org/,
      );
      expect(() =>
        loadConfig({ ...BASE, ...WORLD, ...local, ISSUER_WORLD_ID_VERIFY_URL: url }),
      ).toThrow(ConfigError);
    }
    const fake = { ISSUER_WORLD_ID_VERIFY_URL: "http://127.0.0.1:9999" };
    expect(() => loadConfig({ ...BASE, ...WORLD, ...fake })).toThrow(ConfigError);
    expect(() =>
      loadConfig({ ...BASE, ...WORLD, ...fake, ISSUER_RPC_URL: "http://127.0.0.1:8545" }),
    ).toThrow(ConfigError);
    expect(loadConfig({ ...BASE, ...WORLD, ...local, ...fake }).worldId?.verifyUrl).toBe(
      "http://127.0.0.1:9999",
    );
  });

  it("keeps staging off mainnets and pins the signer address in production", () => {
    expect(() => checkWorldIdEnvironment("staging", 84532, undefined)).not.toThrow();
    expect(() => checkWorldIdEnvironment("staging", 11155111, undefined)).not.toThrow();
    for (const mainnet of [1, 8453, 10]) {
      expect(() => checkWorldIdEnvironment("staging", mainnet, undefined)).toThrow(/a mainnet/);
    }
    expect(() =>
      loadConfig({ ...BASE, ...WORLD, ISSUER_WORLD_ID_ENVIRONMENT: "production" }),
    ).toThrow(/production requires ISSUER_WORLD_ID_SIGNER_ADDRESS/);
    expect(
      loadConfig({
        ...BASE,
        ...WORLD,
        ISSUER_WORLD_ID_ENVIRONMENT: "production",
        ISSUER_WORLD_ID_SIGNER_ADDRESS: privateKeyToAddress(SIGNING_KEY),
      }).worldId?.environment,
    ).toBe("production");
  });

  it("checks the portal values, the environment and the verify URL", () => {
    for (const bad of [
      { ISSUER_WORLD_ID_APP_ID: "xochi" },
      { ISSUER_WORLD_ID_RP_ID: "app_123" },
      { ISSUER_WORLD_ID_ACTION: "has spaces" },
      { ISSUER_WORLD_ID_ENVIRONMENT: "sandbox" },
      { ISSUER_WORLD_ID_VERIFY_URL: "http://developer.world.org" },
    ]) {
      expect(() => loadConfig({ ...BASE, ...WORLD, ...bad })).toThrow(ConfigError);
    }
  });
});
