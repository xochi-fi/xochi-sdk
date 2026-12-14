// @vitest-environment jsdom

/**
 * `stealthIdentityV2Live` on: a wallet with nothing on this device is never asked to sign the
 * stealth message; `createIdentity` makes a passkey identity and later setups unlock it with the
 * passkey alone. A wallet this device already knows from v1 keeps the legacy signature, so its
 * existing payments stay claimable. With the flag off, nothing changes (the other useStealth
 * tests).
 */

import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect, disconnect } from "wagmi/actions";
import { mainnet } from "wagmi/chains";
import { STORAGE_KEYS } from "../constants.js";
import { apiStub, makeTestConfig, TEST_ACCOUNT } from "../pages/trade/harness.js";
import {
  STEALTH_IDENTITY_STORAGE_PREFIX,
  type CredentialsApi,
  type StealthBackupHandoff,
} from "../lib/stealthIdentity.js";
import { STEALTH_IDENTITY_COPY } from "../lib/stealthIdentityCopy.js";
import { StealthProvider, useStealth } from "./useStealth.js";

const flag = vi.hoisted(() => ({ live: true }));
vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  return {
    ...actual,
    get STEALTH_IDENTITY_V2_LIVE() {
      return flag.live;
    },
  };
});

vi.mock("../lib/stealthIdentityPlatform.js", () => ({
  browserStealthEnrollmentBlocker: () => null,
}));

const V1_CACHE_KEY = `${STORAGE_KEYS.stealthPrefix}${TEST_ACCOUNT.toLowerCase()}:${mainnet.id}`;
const RECORD_KEY = `${STEALTH_IDENTITY_STORAGE_PREFIX}${TEST_ACCOUNT.toLowerCase()}`;

/** A platform authenticator whose PRF is HMAC-SHA-256 under a per-credential secret. */
function installAuthenticator() {
  const secrets = new Map<string, Uint8Array<ArrayBuffer>>();
  const ceremonies: string[] = [];
  const hexId = (b: BufferSource) =>
    Array.from(new Uint8Array(b as ArrayBuffer), (x) => x.toString(16).padStart(2, "0")).join("");
  const prf = async (secret: Uint8Array<ArrayBuffer>, input: BufferSource) => {
    const key = await crypto.subtle.importKey(
      "raw",
      secret,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return crypto.subtle.sign("HMAC", key, input);
  };
  const credentials: CredentialsApi = {
    async create() {
      ceremonies.push("create");
      const rawId = crypto.getRandomValues(new Uint8Array(16));
      secrets.set(hexId(rawId), crypto.getRandomValues(new Uint8Array(32)));
      return {
        rawId: rawId.buffer,
        getClientExtensionResults: () => ({}),
      } as unknown as Credential;
    },
    async get(options) {
      ceremonies.push("get");
      const secret = secrets.get(hexId(options.publicKey!.allowCredentials![0]!.id))!;
      const first = await prf(secret, options.publicKey!.extensions!.prf!.eval!.first);
      return {
        getClientExtensionResults: () => ({ prf: { results: { first } } }),
      } as unknown as Credential;
    },
  };
  Object.defineProperty(navigator, "credentials", { value: credentials, configurable: true });
  return { ceremonies };
}

async function renderStealth() {
  const config = makeTestConfig();
  await connect(config, { connector: config.connectors[0] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <StrictMode>
          <StealthProvider>{children}</StealthProvider>
        </StrictMode>
      </QueryClientProvider>
    </WagmiProvider>
  );
  const hook = renderHook(() => useStealth(), { wrapper });
  await waitFor(() => expect(config.state.status).toBe("connected"));
  return { ...hook, config };
}

let walletRequests: string[];
beforeEach(() => {
  flag.live = true;
  walletRequests = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) =>
        callback({ name, mode: "exclusive" }),
    },
  });
  vi.stubGlobal("fetch", apiStub({}, { onWalletRpc: (method) => walletRequests.push(method) }));
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "locks");
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Stealth identity v2 (flag on)", () => {
  it("a wallet with nothing on this device is not asked to sign; setup must create an identity", async () => {
    installAuthenticator();
    const { result } = await renderStealth();
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.initializeKeys();
    });
    expect(ok).toBe(false);
    expect(result.current.identitySetupRequired).toBe(true);
    expect(result.current.error).toBe(STEALTH_IDENTITY_COPY.setupRequired);
    expect(walletRequests).not.toContain("eth_sign");
    expect(walletRequests).not.toContain("personal_sign");
  });

  it("createIdentity unlocks v2 keys and returns the recovery code once; a later setup uses the passkey only", async () => {
    const { ceremonies } = installAuthenticator();
    const { result } = await renderStealth();
    const confirmSaved = vi.fn(async ({ recoveryCode, backup }: StealthBackupHandoff) => {
      expect(recoveryCode).toMatch(/^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
      expect(backup).toContain("xochi.stealth.seed-backup.v1");
      expect(localStorage.getItem(RECORD_KEY)).toBeNull();
      expect(result.current.getKeys()).toBeNull();
      return true;
    });
    await act(async () => {
      expect(await result.current.createIdentity(confirmSaved)).toBe(true);
    });
    expect(confirmSaved).toHaveBeenCalledOnce();
    expect(result.current.identityVersion).toBe(2);
    expect(result.current.keysReady).toBe(true);
    expect(result.current.identitySetupRequired).toBe(false);
    expect(localStorage.getItem(RECORD_KEY)).not.toContain(
      confirmSaved.mock.calls[0]![0].recoveryCode,
    );
    const pub = result.current.getKeys()!.spendingPubKey;
    expect(result.current.metaAddress).toBeNull();

    // A new session: locked, then unlocked by the passkey with no wallet signature.
    cleanup();
    const again = (await renderStealth()).result;
    expect(again.current.keysReady).toBe(false);
    const before = ceremonies.length;
    await act(async () => {
      expect(await again.current.initializeKeys()).toBe(true);
    });
    expect(ceremonies.slice(before)).toEqual(["get"]);
    expect(again.current.identityVersion).toBe(2);
    expect(again.current.getKeys()!.spendingPubKey).toBe(pub);
    expect(walletRequests).not.toContain("eth_sign");
  });

  it("disconnect cancels the handoff so late confirmation cannot store an identity", async () => {
    installAuthenticator();
    const { result, config } = await renderStealth();
    const shown = Promise.withResolvers<void>();
    const confirm = Promise.withResolvers<boolean>();
    let enrolling!: Promise<boolean>;
    await act(async () => {
      enrolling = result.current.createIdentity(async () => {
        shown.resolve();
        return confirm.promise;
      });
      await shown.promise;
    });
    await act(async () => {
      await disconnect(config);
      confirm.resolve(true);
      expect(await enrolling).toBe(false);
    });
    expect(localStorage.getItem(RECORD_KEY)).toBeNull();
    expect(result.current.getKeys()).toBeNull();
  });

  it("a wallet this device knows from v1 keeps the legacy signature, for its existing payments", async () => {
    installAuthenticator();
    localStorage.setItem(
      V1_CACHE_KEY,
      JSON.stringify({
        spendingPubKey: "0x02" + "11".repeat(32),
        viewingPubKey: "0x02" + "22".repeat(32),
        chainId: mainnet.id,
      }),
    );
    const { result } = await renderStealth();
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });
    expect(walletRequests).toContain("eth_sign");
    expect(result.current.identityVersion).toBe(1);
    await act(async () => {
      expect(await result.current.createIdentity(async () => true)).toBe(false);
    });
    expect(localStorage.getItem(RECORD_KEY)).toBeNull();
  });

  it("finds historical keys explicitly on a fresh device without changing the receive identity", async () => {
    installAuthenticator();
    const { result, config } = await renderStealth();
    await act(async () => {
      expect(await result.current.unlockHistoricalIdentity()).toBe(true);
    });
    const historical = result.current.getHistoricalKeys()!;
    expect(historical.spendingKey.some(Boolean)).toBe(true);
    expect(result.current.getKeys()).toBeNull();
    expect(result.current.metaAddress).toBeNull();
    await act(async () => {
      expect(await result.current.createIdentity(async () => true)).toBe(true);
    });
    expect(result.current.getHistoricalKeys()).toBe(historical);
    expect(result.current.getKeys()?.spendingPubKey).not.toBe(historical.spendingPubKey);
    await act(async () => {
      await disconnect(config);
    });
    expect(result.current.getHistoricalKeys()).toBeNull();
    expect(historical.spendingKey.every((byte) => byte === 0)).toBe(true);
  });

  it("unlocks the existing v2 passkey on rollback without sharing its receive address", async () => {
    const { ceremonies } = installAuthenticator();
    const { result } = await renderStealth();
    await act(async () => {
      expect(await result.current.createIdentity(async () => true)).toBe(true);
    });
    const expected = result.current.getKeys()?.spendingPubKey;
    cleanup();
    flag.live = false;
    const rolledBack = (await renderStealth()).result;
    expect(rolledBack.current.keyStatus).toBe("locked");
    const before = ceremonies.length;
    await act(async () => {
      expect(await rolledBack.current.initializeKeys()).toBe(true);
    });
    expect(ceremonies.slice(before)).toEqual(["get"]);
    expect(rolledBack.current.getKeys()?.spendingPubKey).toBe(expected);
    expect(rolledBack.current.identityReadOnly).toBe(true);
    expect(rolledBack.current.encodedMetaAddress).toBeNull();
    expect(walletRequests).not.toContain("eth_sign");
  });

  it("keeps an unreadable record occupied without falling back to a wallet signature", async () => {
    flag.live = false;
    const { ceremonies } = installAuthenticator();
    localStorage.setItem(RECORD_KEY, "damaged");
    const { result } = await renderStealth();
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(false);
    });
    expect(result.current.hasV2Identity).toBe(true);
    expect(result.current.keyStatus).toBe("locked");
    expect(walletRequests).not.toContain("eth_sign");
    expect(ceremonies).toEqual([]);
    expect(localStorage.getItem(RECORD_KEY)).toBe("damaged");
  });

  it("requires deliberate historical unlock when device occupancy cannot be read", async () => {
    flag.live = false;
    installAuthenticator();
    const { result } = await renderStealth();
    const original = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
      if (key === RECORD_KEY) throw new DOMException("Storage denied", "SecurityError");
      return original.call(this, key);
    });
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(false);
    });
    expect(result.current.identityStorageUnknown).toBe(true);
    expect(walletRequests).not.toContain("eth_sign");
    await act(async () => {
      expect(await result.current.unlockHistoricalIdentity()).toBe(true);
    });
    expect(result.current.getHistoricalKeys()).not.toBeNull();
    expect(result.current.metaAddress).toBeNull();
  });

  it("does not adopt a legacy signature after a v2 record appeared during the wallet request", async () => {
    flag.live = false;
    vi.stubGlobal(
      "fetch",
      apiStub(
        {},
        {
          onWalletRpc(method) {
            if (method === "eth_sign" || method === "personal_sign")
              localStorage.setItem(RECORD_KEY, "new record");
          },
        },
      ),
    );
    const { result } = await renderStealth();
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(false);
    });
    expect(result.current.getKeys()).toBeNull();
    expect(result.current.getLegacyPublicationAddress()).toBeNull();
  });

  it("with the flag off, createIdentity does nothing and setup is today's signature", async () => {
    flag.live = false;
    const { ceremonies } = installAuthenticator();
    const { result } = await renderStealth();
    await act(async () => {
      expect(await result.current.createIdentity(async () => true)).toBe(false);
      expect(await result.current.initializeKeys()).toBe(true);
    });
    expect(ceremonies).toEqual([]);
    expect(walletRequests).toContain("eth_sign");
    expect(result.current.identityVersion).toBe(1);
  });
});
