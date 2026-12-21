// @vitest-environment jsdom

/**
 * Stealth identity v2 flows against a fake WebAuthn authenticator: create, unlock, recover,
 * and every refusal that must store nothing. The fake answers PRF as HMAC-SHA-256 of its own
 * per-credential secret over the eval input, which is what a real authenticator's PRF is.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STEALTH_IDENTITY_STORAGE_PREFIX,
  StealthIdentityFlowError,
  createStealthIdentity,
  loadStealthIdentityRecord,
  restoreStealthIdentity,
  recoverStealthIdentity,
  type StealthBackupHandoff,
  stealthSetupPath,
  unlockStealthIdentity,
  type CredentialsApi,
} from "./stealthIdentity.js";
import { STEALTH_IDENTITY_COPY } from "./stealthIdentityCopy.js";

const WALLET = "0x1111111111111111111111111111111111111111";
const OTHER_WALLET = "0x2222222222222222222222222222222222222222";

type Mode = "prf" | "prf-at-create" | "no-prf" | "unstable" | "cancel";

function fakeAuthenticator(mode: Mode = "prf") {
  const secrets = new Map<string, Uint8Array<ArrayBuffer>>();
  let calls = 0;
  const idOf = (buf: BufferSource) =>
    Array.from(new Uint8Array(buf as ArrayBuffer), (b) => b.toString(16).padStart(2, "0")).join("");
  const prf = async (secret: Uint8Array<ArrayBuffer>, input: BufferSource) => {
    calls++;
    const key = await crypto.subtle.importKey(
      "raw",
      secret,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const out = new Uint8Array(await crypto.subtle.sign("HMAC", key, input));
    if (mode === "unstable" && calls > 1) out[0]! ^= 1;
    return out.buffer;
  };
  const credentials: CredentialsApi = {
    async create(options) {
      if (mode === "cancel")
        throw Object.assign(new Error("dismissed"), { name: "NotAllowedError" });
      const rawId = crypto.getRandomValues(new Uint8Array(16));
      const secret = crypto.getRandomValues(new Uint8Array(32));
      secrets.set(idOf(rawId), secret);
      const input = options.publicKey!.extensions!.prf!.eval!.first;
      const first = mode === "prf-at-create" ? await prf(secret, input) : undefined;
      return {
        rawId: rawId.buffer,
        getClientExtensionResults: () => (first ? { prf: { results: { first } } } : {}),
      } as unknown as Credential;
    },
    async get(options) {
      const id = idOf(options.publicKey!.allowCredentials![0]!.id);
      const secret = secrets.get(id);
      if (!secret) throw Object.assign(new Error("unknown"), { name: "NotAllowedError" });
      const input = options.publicKey!.extensions!.prf!.eval!.first;
      const first = mode === "no-prf" ? undefined : await prf(secret, input);
      return {
        getClientExtensionResults: () => (first ? { prf: { results: { first } } } : {}),
      } as unknown as Credential;
    },
  };
  return { credentials, forget: () => secrets.clear() };
}

async function flowCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StealthIdentityFlowError);
    return (e as StealthIdentityFlowError).code;
  }
  throw new Error("expected a refusal");
}

const storedKeys = () =>
  Object.keys(localStorage).filter((k) => k.startsWith(STEALTH_IDENTITY_STORAGE_PREFIX));

const confirmBackupSaved = async () => true;

beforeEach(() => {
  const held = new Set<string>();
  vi.stubGlobal("navigator", {
    locks: {
      async request(name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) {
        if (held.has(name)) return callback(null);
        held.add(name);
        try {
          return await callback({ name, mode: "exclusive" });
        } finally {
          held.delete(name);
        }
      },
    },
  });
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("stealthSetupPath", () => {
  it.each([
    [false, false, false, "legacy-signature"],
    [false, true, true, "unlock-v2"],
    [true, true, false, "unlock-v2"],
    [true, true, true, "unlock-v2"],
    [true, false, true, "legacy-for-existing"],
    [true, false, false, "create-v2"],
  ] as const)("live %s, v2 %s, v1 %s -> %s", (v2Live, v2OnDevice, v1OnDevice, path) => {
    expect(stealthSetupPath({ v2Live, v2OnDevice, v1OnDevice })).toBe(path);
  });
});

describe("create, unlock, recover", () => {
  it.each(["prf", "prf-at-create"] as const)(
    "%s: create stores only the passkey record; unlock and the backup give the same keys",
    async (mode) => {
      const auth = fakeAuthenticator(mode);
      const handoff = vi.fn(async (_handoff: { backup: string; recoveryCode: string }) => {
        expect(storedKeys()).toEqual([]);
        return true;
      });
      const created = await createStealthIdentity(WALLET, {
        credentials: auth.credentials,
        confirmBackupSaved: handoff,
      });
      const { backup, recoveryCode } = handoff.mock.calls[0]![0];
      expect(storedKeys()).toEqual([`${STEALTH_IDENTITY_STORAGE_PREFIX}${WALLET}`]);
      const stored = JSON.stringify(localStorage);
      expect(stored).not.toContain(recoveryCode);
      expect(stored).not.toContain(recoveryCode.replace(/-/g, ""));
      expect(loadStealthIdentityRecord(WALLET)?.envelope.startsWith("xss1.")).toBe(true);

      const unlocked = await unlockStealthIdentity(WALLET, { credentials: auth.credentials });
      expect(unlocked.spendingPubKey).toBe(created.spendingPubKey);
      expect(unlocked.viewingPubKey).toBe(created.viewingPubKey);

      // A lost passkey: the backup and the recovery code still restore the identity.
      auth.forget();
      expect(await flowCode(unlockStealthIdentity(WALLET, { credentials: auth.credentials }))).toBe(
        "cancelled",
      );
      const restored = await restoreStealthIdentity(backup, recoveryCode);
      expect(restored.spendingPubKey).toBe(created.spendingPubKey);
    },
  );

  it("each wallet has its own identity; another wallet has none on this device", async () => {
    const auth = fakeAuthenticator();
    await createStealthIdentity(WALLET, { credentials: auth.credentials, confirmBackupSaved });
    expect(loadStealthIdentityRecord(OTHER_WALLET)).toBeNull();
    expect(
      await flowCode(unlockStealthIdentity(OTHER_WALLET, { credentials: auth.credentials })),
    ).toBe("no_identity");
  });

  it("a record sealed under another passkey refuses to unlock", async () => {
    const a = fakeAuthenticator();
    const b = fakeAuthenticator();
    await createStealthIdentity(WALLET, { credentials: a.credentials, confirmBackupSaved });
    await createStealthIdentity(OTHER_WALLET, { credentials: b.credentials, confirmBackupSaved });
    // Wallet one's record, but answered by wallet two's passkey.
    const swapped = { ...loadStealthIdentityRecord(WALLET)! };
    swapped.credentialId = loadStealthIdentityRecord(OTHER_WALLET)!.credentialId;
    localStorage.setItem(`${STEALTH_IDENTITY_STORAGE_PREFIX}${WALLET}`, JSON.stringify(swapped));
    expect(await flowCode(unlockStealthIdentity(WALLET, { credentials: b.credentials }))).toBe(
      "unlock_failed",
    );
  });
});

describe("rewrapping a recovered identity", () => {
  async function enrollForBackup() {
    const original = fakeAuthenticator();
    let handoff!: StealthBackupHandoff;
    const keys = await createStealthIdentity(WALLET, {
      credentials: original.credentials,
      confirmBackupSaved: async (created) => {
        handoff = created;
        return true;
      },
    });
    return { handoff, keys, original };
  }

  it("preserves the identity and original backup while replacing the lost passkey", async () => {
    const { handoff, keys, original } = await enrollForBackup();
    original.forget();
    const old = loadStealthIdentityRecord(WALLET);
    const replacement = fakeAuthenticator();
    let fresh!: StealthBackupHandoff;
    const confirmIdentity = vi.fn(async (meta: string) => {
      expect(meta).toContain(keys.spendingPubKey.slice(2));
      expect(loadStealthIdentityRecord(WALLET)).toEqual(old);
      return true;
    });
    const recovered = await recoverStealthIdentity(WALLET, handoff.backup, handoff.recoveryCode, {
      credentials: replacement.credentials,
      confirmIdentity,
      confirmBackupSaved: async (updated) => {
        fresh = updated;
        expect(loadStealthIdentityRecord(WALLET)).toEqual(old);
        return true;
      },
    });
    expect(confirmIdentity).toHaveBeenCalledOnce();
    expect(recovered.spendingPubKey).toBe(keys.spendingPubKey);
    expect(loadStealthIdentityRecord(WALLET)).toMatchObject({ recovered: true });
    expect(loadStealthIdentityRecord(WALLET)?.credentialId).not.toBe(old?.credentialId);
    expect((await unlockStealthIdentity(WALLET, replacement)).viewingPubKey).toBe(
      keys.viewingPubKey,
    );
    for (const backup of [handoff, fresh]) {
      expect((await restoreStealthIdentity(backup.backup, backup.recoveryCode)).viewingPubKey).toBe(
        keys.viewingPubKey,
      );
    }
    expect(JSON.stringify(localStorage)).not.toContain(fresh.recoveryCode);
  });

  it("preserves a different occupied identity and an interrupted restore", async () => {
    const { handoff } = await enrollForBackup();
    const replacement = fakeAuthenticator();
    await createStealthIdentity(OTHER_WALLET, {
      credentials: replacement.credentials,
      confirmBackupSaved,
    });
    const original = loadStealthIdentityRecord(WALLET);
    const other = loadStealthIdentityRecord(OTHER_WALLET);
    const confirmIdentity = vi.fn(async () => true);
    expect(
      await flowCode(
        recoverStealthIdentity(OTHER_WALLET, handoff.backup, handoff.recoveryCode, {
          credentials: replacement.credentials,
          confirmIdentity,
          confirmBackupSaved,
        }),
      ),
    ).toBe("recovery_mismatch");
    expect(confirmIdentity).not.toHaveBeenCalled();
    expect(loadStealthIdentityRecord(OTHER_WALLET)).toEqual(other);
    expect(
      await flowCode(
        recoverStealthIdentity(WALLET, handoff.backup, handoff.recoveryCode, {
          credentials: replacement.credentials,
          confirmIdentity,
          confirmBackupSaved: async () => false,
        }),
      ),
    ).toBe("backup_cancelled");
    expect(loadStealthIdentityRecord(WALLET)).toEqual(original);
  });
});

describe("enrollment commit", () => {
  it("protects the existing record and excludes concurrent attempts for the same wallet", async () => {
    const { credentials } = fakeAuthenticator();
    const reached = Promise.withResolvers<void>();
    const confirm = Promise.withResolvers<boolean>();
    const first = createStealthIdentity(WALLET, {
      credentials,
      confirmBackupSaved: async () => {
        reached.resolve();
        return confirm.promise;
      },
    });
    await reached.promise;
    expect(storedKeys()).toEqual([]);
    const competing = vi.fn(confirmBackupSaved);
    expect(
      await flowCode(
        createStealthIdentity(WALLET.toUpperCase(), {
          credentials,
          confirmBackupSaved: competing,
        }),
      ),
    ).toBe("enrollment_busy");
    confirm.resolve(true);
    await first;
    const record = loadStealthIdentityRecord(WALLET);
    expect(
      await flowCode(
        createStealthIdentity(WALLET, {
          credentials,
          confirmBackupSaved: competing,
        }),
      ),
    ).toBe("identity_exists");
    expect(competing).not.toHaveBeenCalled();
    expect(loadStealthIdentityRecord(WALLET)).toEqual(record);
  });

  it("drops the lock and stores nothing when wallet authority is revoked during handoff", async () => {
    const { credentials } = fakeAuthenticator();
    const controller = new AbortController();
    const handoff = Promise.withResolvers<void>();
    const created = createStealthIdentity(WALLET, {
      credentials,
      signal: controller.signal,
      confirmBackupSaved: () => {
        handoff.resolve();
        return new Promise(() => {});
      },
    });
    const refusal = flowCode(created);
    await handoff.promise;
    controller.abort();
    expect(await refusal).toBe("cancelled");
    expect(storedKeys()).toEqual([]);
    await expect(
      createStealthIdentity(WALLET, { credentials, confirmBackupSaved }),
    ).resolves.toBeDefined();
  });

  it("cannot overwrite an existing unreadable record", async () => {
    const { credentials } = fakeAuthenticator();
    const key = STEALTH_IDENTITY_STORAGE_PREFIX + WALLET;
    localStorage.setItem(key, "unreadable");
    expect(await flowCode(createStealthIdentity(WALLET, { credentials, confirmBackupSaved }))).toBe(
      "identity_exists",
    );
    expect(localStorage.getItem(key)).toBe("unreadable");
  });

  it("does not commit when the user declines the backup handoff", async () => {
    const { credentials } = fakeAuthenticator();
    expect(
      await flowCode(
        createStealthIdentity(WALLET, {
          credentials,
          confirmBackupSaved: async () => false,
        }),
      ),
    ).toBe("backup_cancelled");
    expect(storedKeys()).toEqual([]);
  });

  it("does not persist if authority changes during the final passkey check", async () => {
    const auth = fakeAuthenticator("prf-at-create");
    let authorized = true;
    const get = auth.credentials.get.bind(auth.credentials);
    auth.credentials.get = async (options) => {
      const credential = await get(options);
      if (confirmed) authorized = false;
      return credential;
    };
    let confirmed = false;
    expect(
      await flowCode(
        createStealthIdentity(WALLET, {
          credentials: auth.credentials,
          canCommit: () => authorized,
          confirmBackupSaved: async () => {
            confirmed = true;
            return true;
          },
        }),
      ),
    ).toBe("cancelled");
    expect(storedKeys()).toEqual([]);
  });
});

describe("refusals store nothing", () => {
  it.each([
    ["no-prf", "prf_unsupported"],
    ["unstable", "prf_unstable"],
    ["cancel", "cancelled"],
  ] as const)("%s refuses as %s", async (mode, code) => {
    const auth = fakeAuthenticator(mode);
    expect(
      await flowCode(
        createStealthIdentity(WALLET, { credentials: auth.credentials, confirmBackupSaved }),
      ),
    ).toBe(code);
    expect(storedKeys()).toEqual([]);
  });

  it("wipes the first PRF copy if the second ceremony fails", async () => {
    const first = new Uint8Array(32).fill(0xa6);
    let wipedCopy = false;
    const fill = Uint8Array.prototype.fill;
    const spy = vi.spyOn(Uint8Array.prototype, "fill").mockImplementation(function (
      this: Uint8Array,
      value: number,
      start?: number,
      end?: number,
    ) {
      if (value === 0 && this !== first && this.length === 32 && this.every((b) => b === 0xa6)) {
        wipedCopy = true;
      }
      return fill.call(this, value, start, end);
    });
    try {
      const credentials: CredentialsApi = {
        create: async () =>
          ({
            rawId: new Uint8Array([1]).buffer,
            getClientExtensionResults: () => ({ prf: { results: { first } } }),
          }) as unknown as Credential,
        get: async () => {
          throw new DOMException("cancelled", "NotAllowedError");
        },
      };
      expect(
        await flowCode(createStealthIdentity(WALLET, { credentials, confirmBackupSaved })),
      ).toBe("cancelled");
      expect(wipedCopy).toBe(true);
      expect(first.every((b) => b === 0xa6)).toBe(true);
      expect(storedKeys()).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses enrollment when the browser cannot lock storage across tabs", async () => {
    vi.stubGlobal("navigator", {});
    const { credentials } = fakeAuthenticator();
    expect(await flowCode(createStealthIdentity(WALLET, { credentials, confirmBackupSaved }))).toBe(
      "enrollment_unavailable",
    );
    expect(storedKeys()).toEqual([]);
  });

  it("no WebAuthn refuses as webauthn_unavailable", async () => {
    const credentials = undefined as unknown as CredentialsApi;
    const nav = globalThis.navigator as { credentials?: unknown };
    const saved = nav.credentials;
    Object.defineProperty(nav, "credentials", { value: undefined, configurable: true });
    try {
      expect(
        await flowCode(createStealthIdentity(WALLET, { credentials, confirmBackupSaved })),
      ).toBe("webauthn_unavailable");
    } finally {
      Object.defineProperty(nav, "credentials", { value: saved, configurable: true });
    }
  });

  it("a corrupt record reads as no identity", () => {
    localStorage.setItem(`${STEALTH_IDENTITY_STORAGE_PREFIX}${WALLET}`, '{"version":1}');
    expect(loadStealthIdentityRecord(WALLET)).toBeNull();
  });
});

describe("copy", () => {
  it("never points a Stealth user at Public", () => {
    for (const text of Object.values(STEALTH_IDENTITY_COPY)) expect(text).not.toMatch(/public/i);
  });
});
