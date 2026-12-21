// Stealth seed store (`stealth-seed-store.ts`): round trip, wrong key, tamper, version, recovery
// codes and backup documents. The envelope layout is rebuilt here by hand (HKDF + WebCrypto) for
// the one refusal a tag cannot catch: a correctly sealed secret under another identity's label.

import { describe, it, expect } from "vitest";
import { base64urlnopad } from "@scure/base";
import { expand, extract } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

import {
  exportStealthSeedBackup,
  generateStealthRecoveryCode,
  openStealthSeed,
  parseStealthRecoveryCode,
  parseStealthSeedBackup,
  parseStealthSeedEnvelope,
  restoreStealthSeed,
  sealStealthSeed,
  stealthIdentityId,
  stealthSeedPrfInputBytes,
  StealthSeedStoreError,
  STEALTH_SEED_BACKUP_FORMAT,
  STEALTH_SEED_ENVELOPE_BYTES,
  STEALTH_SEED_ENVELOPE_PREFIX,
  type StealthSeedUnwrap,
} from "@xochi/signer";

const MASTER = hexToBytes("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
const OTHER = hexToBytes("ff".repeat(32));
const PRF = new Uint8Array(32).fill(7);
const PRF_WRONG = new Uint8Array(32).fill(8);
const passkey = (prf: Uint8Array = PRF): StealthSeedUnwrap => ({ kind: "passkey", prf });

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StealthSeedStoreError);
    return (e as StealthSeedStoreError).code;
  }
  throw new Error("expected a refusal");
}

function syncRefusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(StealthSeedStoreError);
    return (e as StealthSeedStoreError).code;
  }
  throw new Error("expected a refusal");
}

const rawOf = (envelope: string) =>
  base64urlnopad.decode(envelope.slice(STEALTH_SEED_ENVELOPE_PREFIX.length));
const textOf = (raw: Uint8Array) => STEALTH_SEED_ENVELOPE_PREFIX + base64urlnopad.encode(raw);

describe("PRF input", () => {
  it("is SHA-256 of the store's own label, distinct from the passkey recipient's", () => {
    expect(bytesToHex(stealthSeedPrfInputBytes())).toBe(
      bytesToHex(sha256(utf8ToBytes("xochi.stealth.seed-store.v1/prf/wrap"))),
    );
    expect(bytesToHex(stealthSeedPrfInputBytes())).not.toBe(
      "76b121dc2850fb29af74dcd8357c9c9fd4992d2990cdcd3144c704220b83fda4",
    );
  });
});

describe("round trip", () => {
  it("passkey: seal then open returns the master secret; the header names the identity", async () => {
    const envelope = await sealStealthSeed(MASTER, passkey());
    expect(envelope.startsWith(STEALTH_SEED_ENVELOPE_PREFIX)).toBe(true);
    expect(rawOf(envelope).length).toBe(STEALTH_SEED_ENVELOPE_BYTES);
    expect(parseStealthSeedEnvelope(envelope)).toEqual({
      version: 1,
      kind: "passkey",
      identityId: stealthIdentityId(MASTER),
    });
    expect(bytesToHex(await openStealthSeed(envelope, passkey()))).toBe(bytesToHex(MASTER));
  });

  it("recovery code: seal then open, with the code retyped loosely", async () => {
    const code = generateStealthRecoveryCode();
    const envelope = await sealStealthSeed(MASTER, { kind: "recovery-code", code });
    const retyped = code.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l");
    const opened = await openStealthSeed(envelope, { kind: "recovery-code", code: retyped });
    expect(bytesToHex(opened)).toBe(bytesToHex(MASTER));
  });

  it("fresh salt and IV per seal; the caller's secret is not written", async () => {
    const prf = PRF.slice();
    const a = await sealStealthSeed(MASTER, passkey(prf));
    const b = await sealStealthSeed(MASTER, passkey(prf));
    expect(a).not.toBe(b);
    expect(prf).toEqual(PRF);
    expect(MASTER[31]).toBe(0x1f);
  });
});

describe("wrong key", () => {
  it("another passkey PRF output refuses as unwrap_failed", async () => {
    const envelope = await sealStealthSeed(MASTER, passkey());
    expect(await refusal(openStealthSeed(envelope, passkey(PRF_WRONG)))).toBe("unwrap_failed");
  });

  it("another recovery code refuses as unwrap_failed", async () => {
    const envelope = await sealStealthSeed(MASTER, {
      kind: "recovery-code",
      code: generateStealthRecoveryCode(),
    });
    const other = { kind: "recovery-code", code: generateStealthRecoveryCode() } as const;
    expect(await refusal(openStealthSeed(envelope, other))).toBe("unwrap_failed");
  });

  it("the other kind refuses as wrong_kind, even with the same 32 bytes", async () => {
    const envelope = await sealStealthSeed(MASTER, passkey());
    const code = generateStealthRecoveryCode();
    expect(await refusal(openStealthSeed(envelope, { kind: "recovery-code", code }))).toBe(
      "wrong_kind",
    );
  });
});

describe("tamper", () => {
  // Every byte past the version and kind: identity id, salt, iv, ciphertext and tag.
  it("flipping any byte from offset 2 on refuses as unwrap_failed", async () => {
    const envelope = await sealStealthSeed(MASTER, passkey());
    const raw = rawOf(envelope);
    for (const offset of [2, 17, 18, 49, 50, 61, 62, 93, 94, 109]) {
      const altered = raw.slice();
      altered[offset]! ^= 0x01;
      expect(await refusal(openStealthSeed(textOf(altered), passkey())), `offset ${offset}`).toBe(
        "unwrap_failed",
      );
    }
  });

  it("an altered kind byte refuses (wrong_kind or malformed), an altered version as unsupported", async () => {
    const raw = rawOf(await sealStealthSeed(MASTER, passkey()));
    const kind2 = raw.slice();
    kind2[1] = 2;
    expect(await refusal(openStealthSeed(textOf(kind2), passkey()))).toBe("wrong_kind");
    const kind9 = raw.slice();
    kind9[1] = 9;
    expect(await refusal(openStealthSeed(textOf(kind9), passkey()))).toBe("envelope_malformed");
    const version2 = raw.slice();
    version2[0] = 2;
    expect(await refusal(openStealthSeed(textOf(version2), passkey()))).toBe("unsupported_version");
  });

  it("a truncated, extended or non-envelope text refuses as envelope_malformed", async () => {
    const envelope = await sealStealthSeed(MASTER, passkey());
    const raw = rawOf(envelope);
    expect(await refusal(openStealthSeed(textOf(raw.slice(0, 109)), passkey()))).toBe(
      "envelope_malformed",
    );
    expect(await refusal(openStealthSeed(textOf(new Uint8Array([...raw, 0])), passkey()))).toBe(
      "envelope_malformed",
    );
    expect(await refusal(openStealthSeed(envelope.slice(5), passkey()))).toBe("envelope_malformed");
    expect(await refusal(openStealthSeed("xss2." + envelope.slice(5), passkey()))).toBe(
      "unsupported_version",
    );
    expect(await refusal(openStealthSeed(envelope + "!", passkey()))).toBe("envelope_malformed");
  });

  it("a secret sealed under another identity's label refuses as identity_mismatch", async () => {
    // Built by hand: identity id of OTHER in the header, MASTER as the plaintext, valid tag.
    const raw = new Uint8Array(STEALTH_SEED_ENVELOPE_BYTES);
    raw[0] = 1;
    raw[1] = 1;
    raw.set(hexToBytes(stealthIdentityId(OTHER).slice(2)), 2);
    raw.set(new Uint8Array(32).fill(3), 18);
    raw.set(new Uint8Array(12).fill(4), 50);
    const keyBytes = expand(
      sha256,
      extract(sha256, PRF, raw.slice(18, 50)),
      utf8ToBytes("xochi.stealth.seed-store.v1/passkey-wrap"),
      32,
    );
    const key = await crypto.subtle.importKey("raw", new Uint8Array(keyBytes), "AES-GCM", false, [
      "encrypt",
    ]);
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: raw.slice(50, 62), additionalData: raw.slice(0, 62) },
      key,
      new Uint8Array(MASTER),
    );
    raw.set(new Uint8Array(sealed), 62);
    // The hand-built layout is the module's: the same bytes with the right id open.
    const honest = raw.slice();
    honest.set(hexToBytes(stealthIdentityId(MASTER).slice(2)), 2);
    const honestSealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: honest.slice(50, 62), additionalData: honest.slice(0, 62) },
      key,
      new Uint8Array(MASTER),
    );
    honest.set(new Uint8Array(honestSealed), 62);
    expect(bytesToHex(await openStealthSeed(textOf(honest), passkey()))).toBe(bytesToHex(MASTER));
    expect(await refusal(openStealthSeed(textOf(raw), passkey()))).toBe("identity_mismatch");
  });
});

describe("input refusals", () => {
  it("refuses a master secret that is not 32 bytes", async () => {
    expect(await refusal(sealStealthSeed(new Uint8Array(31), passkey()))).toBe(
      "master_secret_invalid",
    );
  });

  it("refuses a PRF output that is not 32 bytes or not a buffer", async () => {
    expect(await refusal(sealStealthSeed(MASTER, passkey(new Uint8Array(16))))).toBe(
      "prf_output_invalid",
    );
    const notBuffer = { kind: "passkey", prf: [1, 2, 3] } as unknown as StealthSeedUnwrap;
    expect(await refusal(sealStealthSeed(MASTER, notBuffer))).toBe("prf_output_invalid");
  });

  it("refuses an unknown unwrap kind", async () => {
    const bad = { kind: "password", code: "x" } as unknown as StealthSeedUnwrap;
    expect(await refusal(sealStealthSeed(MASTER, bad))).toBe("wrong_kind");
  });
});

describe("recovery codes", () => {
  it("are 56 Crockford base32 characters in 14 groups of four, and fresh each time", () => {
    const a = generateStealthRecoveryCode();
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){13}$/);
    expect(generateStealthRecoveryCode()).not.toBe(a);
    expect(parseStealthRecoveryCode(a).length).toBe(32);
  });

  it("a one-character typo fails the checksum; wrong lengths and characters refuse", () => {
    const code = generateStealthRecoveryCode();
    const typo = (code[0] === "A" ? "B" : "A") + code.slice(1);
    expect(syncRefusal(() => parseStealthRecoveryCode(typo))).toBe("recovery_code_invalid");
    expect(syncRefusal(() => parseStealthRecoveryCode(code.slice(0, -1)))).toBe(
      "recovery_code_invalid",
    );
    expect(syncRefusal(() => parseStealthRecoveryCode(code + "0"))).toBe("recovery_code_invalid");
    expect(syncRefusal(() => parseStealthRecoveryCode(code.replace(/.$/, "U")))).toBe(
      "recovery_code_invalid",
    );
  });

  it("refusals never echo the code", () => {
    const code = generateStealthRecoveryCode();
    const typo = (code[0] === "A" ? "B" : "A") + code.slice(1);
    try {
      parseStealthRecoveryCode(typo);
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(code.slice(5, 14));
    }
  });
});

describe("backup documents and recovery", () => {
  it("exports both envelopes; restores with either the passkey or the recovery code", async () => {
    const code = generateStealthRecoveryCode();
    const text = exportStealthSeedBackup([
      await sealStealthSeed(MASTER, passkey()),
      await sealStealthSeed(MASTER, { kind: "recovery-code", code }),
    ]);
    const doc = parseStealthSeedBackup(text);
    expect(doc.format).toBe(STEALTH_SEED_BACKUP_FORMAT);
    expect(doc.identityId).toBe(stealthIdentityId(MASTER));
    expect(bytesToHex(await restoreStealthSeed(text, passkey()))).toBe(bytesToHex(MASTER));
    const viaCode = await restoreStealthSeed(text, { kind: "recovery-code", code });
    expect(bytesToHex(viaCode)).toBe(bytesToHex(MASTER));
  });

  it("a lost passkey: a recovery-code-only backup still restores", async () => {
    const code = generateStealthRecoveryCode();
    const text = exportStealthSeedBackup([
      await sealStealthSeed(MASTER, { kind: "recovery-code", code }),
    ]);
    expect(await refusal(restoreStealthSeed(text, passkey()))).toBe("wrong_kind");
    const opened = await restoreStealthSeed(text, { kind: "recovery-code", code });
    expect(bytesToHex(opened)).toBe(bytesToHex(MASTER));
  });

  it("refuses mixed identities, duplicate kinds, empty lists and unknown formats", async () => {
    const a = await sealStealthSeed(MASTER, passkey());
    const b = await sealStealthSeed(OTHER, {
      kind: "recovery-code",
      code: generateStealthRecoveryCode(),
    });
    expect(syncRefusal(() => exportStealthSeedBackup([a, b]))).toBe("backup_malformed");
    expect(syncRefusal(() => exportStealthSeedBackup([a, a]))).toBe("backup_malformed");
    expect(syncRefusal(() => exportStealthSeedBackup([]))).toBe("backup_malformed");
    const doc = JSON.parse(exportStealthSeedBackup([a]));
    expect(
      syncRefusal(() => parseStealthSeedBackup(JSON.stringify({ ...doc, format: "v0" }))),
    ).toBe("unsupported_version");
    expect(
      syncRefusal(() =>
        parseStealthSeedBackup(JSON.stringify({ ...doc, identityId: stealthIdentityId(OTHER) })),
      ),
    ).toBe("backup_malformed");
    expect(syncRefusal(() => parseStealthSeedBackup(JSON.stringify({ ...doc, extra: 1 })))).toBe(
      "backup_malformed",
    );
    expect(syncRefusal(() => parseStealthSeedBackup("not json"))).toBe("backup_malformed");
  });
});
