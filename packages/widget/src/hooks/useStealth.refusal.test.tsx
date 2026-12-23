// @vitest-environment jsdom

/**
 * A wallet whose `personal_sign` answer is not a 65-byte signature cannot hold
 * stealth keys: the Safe Apps provider answers `0x`, which would derive the same
 * publicly computable keys for every such wallet. Setup must fail with the
 * signer's reason, derive nothing and cache nothing, and a meta-address an older
 * build cached from that answer must not be reused.
 */

import { StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect, getAccount, switchAccount, switchChain } from "wagmi/actions";
import { base, mainnet } from "wagmi/chains";
import { mock } from "wagmi/connectors";
import {
  COMPROMISED_STEALTH_SPENDING_PUB_KEYS,
  STEALTH_DERIVE_MESSAGE,
  STEALTH_SIGNER_UNSUPPORTED,
  computeMetaAddressFromKeys,
  deriveStealthKeys,
} from "@xochi/signer";
import { STORAGE_KEYS } from "../constants.js";
import {
  apiStub,
  makeTestConfig,
  signAsTestAccount,
  TEST_ACCOUNT,
  type FetchStub,
} from "../pages/trade/harness.js";
import { StealthProvider, useStealth } from "./useStealth.js";

const CACHE_KEY = `${STORAGE_KEYS.stealthPrefix}${TEST_ACCOUNT.toLowerCase()}:${mainnet.id}`;

/** The harness wallet, except that it signs the way a Safe on on-chain signing does. */
function safeWalletFetch(): FetchStub {
  const rest = apiStub({});
  return (input, init) => {
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (body && typeof body === "object" && "method" in body && body.method === "eth_sign") {
      const id = "id" in body ? body.id : 0;
      return Promise.resolve(
        new Response(JSON.stringify({ id, jsonrpc: "2.0", result: "0x" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return rest(input, init);
  };
}

async function renderStealth() {
  const config = makeTestConfig();
  await connect(config, { connector: config.connectors[0] });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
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
  return { ...hook, config, queryClient };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("stealth setup with a wallet that cannot hold stealth keys", () => {
  it("fails with the signer's reason and derives nothing", async () => {
    vi.stubGlobal("fetch", safeWalletFetch());
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await renderStealth();

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.initializeKeys();
    });

    expect(ok).toBe(false);
    expect(result.current.error).toBe(STEALTH_SIGNER_UNSUPPORTED);
    expect(result.current.metaAddress).toBeNull();
    expect(result.current.getKeys()).toBeNull();
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it("drops a cached meta-address whose spending key is compromised", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        spendingPubKey: COMPROMISED_STEALTH_SPENDING_PUB_KEYS[0],
        viewingPubKey: "0x02" + "11".repeat(32),
        chainId: mainnet.id,
      }),
    );
    const { result } = await renderStealth();

    await waitFor(() => expect(localStorage.getItem(CACHE_KEY)).toBeNull());
    expect(result.current.metaAddress).toBeNull();
    expect(result.current.isInitialized).toBe(false);
  });
});

describe("stealth setup lifetime", () => {
  it("requires explicit setup after effect replay and zeroes retained keys on unmount", async () => {
    const walletRequests: string[] = [];
    vi.stubGlobal("fetch", apiStub({}, { onWalletRpc: (method) => walletRequests.push(method) }));
    const { result, unmount } = await renderStealth();
    expect(walletRequests).not.toContain("eth_sign");

    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });
    const retainedKeys = result.current.getKeys()!;
    const initialize = result.current.initializeKeys;
    const getKeys = result.current.getKeys;
    expect(retainedKeys.spendingKey.some((byte) => byte !== 0)).toBe(true);

    unmount();
    expect(getKeys()).toBeNull();
    expect(retainedKeys.spendingKey.every((byte) => byte === 0)).toBe(true);
    expect(retainedKeys.viewingKey.every((byte) => byte === 0)).toBe(true);
    expect(await initialize()).toBe(false);
    expect(walletRequests.filter((method) => method === "eth_sign")).toHaveLength(1);
  });

  it("revokes initialized keys across a batched reconnect and permits explicit setup again", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const { result, config } = await renderStealth();
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });
    const retainedKeys = result.current.getKeys()!;
    const obsoleteInitialize = result.current.initializeKeys;
    const getKeys = result.current.getKeys;

    await act(async () => {
      config.setState((state) => ({ ...state, status: "reconnecting" }));
      config.setState((state) => ({ ...state, status: "connected" }));
      expect(getKeys()).toBeNull();
      expect(retainedKeys.spendingKey.every((byte) => byte === 0)).toBe(true);
      expect(retainedKeys.viewingKey.every((byte) => byte === 0)).toBe(true);
      expect(await obsoleteInitialize()).toBe(false);
    });
    expect(result.current.keysReady).toBe(false);
    expect(result.current.initializeKeys).not.toBe(obsoleteInitialize);

    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });
    expect(result.current.keysReady).toBe(true);
    expect(result.current.getKeys()).not.toBe(retainedKeys);
    expect(result.current.getKeys()!.spendingKey.some((byte) => byte !== 0)).toBe(true);
  });

  it("refuses a pending setup signature after its provider unmounts without caching keys", async () => {
    const reply = Promise.withResolvers<Response>();
    let requestId: unknown;
    const rest = apiStub({});
    const fetch: FetchStub = (input, init) => {
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      if (body && typeof body === "object" && "method" in body && body.method === "eth_sign") {
        requestId = "id" in body ? body.id : 0;
        return reply.promise;
      }
      return rest(input, init);
    };
    vi.stubGlobal("fetch", fetch);
    const { result, unmount } = await renderStealth();
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.initializeKeys();
    });
    await waitFor(() => expect(requestId).toBeDefined());
    const getKeys = result.current.getKeys;
    unmount();

    reply.resolve(
      new Response(
        JSON.stringify({
          id: requestId,
          jsonrpc: "2.0",
          result: signAsTestAccount(STEALTH_DERIVE_MESSAGE),
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    expect(await pending).toBe(false);
    expect(getKeys()).toBeNull();
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
  });
});

describe("unlocked key scope", () => {
  it("keeps the keys unlocked across a network switch on the same wallet", async () => {
    const walletRequests: string[] = [];
    vi.stubGlobal("fetch", apiStub({}, { onWalletRpc: (method) => walletRequests.push(method) }));
    const { result, config } = await renderStealth();
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });
    const unlocked = result.current.getKeys()!;

    await act(() => switchChain(config, { chainId: base.id }));

    expect(getAccount(config).chainId).toBe(base.id);
    expect(result.current.keysReady).toBe(true);
    expect(result.current.getKeys()).toBe(unlocked);
    expect(unlocked.spendingKey.some((byte) => byte !== 0)).toBe(true);
    expect(result.current.metaAddress).toEqual(computeMetaAddressFromKeys(unlocked, base.id));
    expect(walletRequests.filter((method) => method === "eth_sign")).toHaveLength(1);
  });

  it.each(["address", "connector"] as const)(
    "locks and zeroes the keys on a %s change",
    async (change) => {
      vi.stubGlobal("fetch", apiStub({}));
      const { result, config } = await renderStealth();
      await act(async () => {
        expect(await result.current.initializeKeys()).toBe(true);
      });
      const unlocked = result.current.getKeys()!;

      await act(async () => {
        if (change === "address") {
          config.setState((state) => {
            const connection = state.current && state.connections.get(state.current);
            if (!connection || !state.current) throw new Error("Harness wallet is not connected");
            return {
              ...state,
              connections: new Map(state.connections).set(state.current, {
                ...connection,
                accounts: ["0x2222222222222222222222222222222222222222"],
              }),
            };
          });
        } else {
          await connect(config, {
            connector: mock({ accounts: [TEST_ACCOUNT], features: { reconnect: true } }),
          });
        }
      });

      expect(result.current.getKeys()).toBeNull();
      expect(result.current.keysReady).toBe(false);
      expect(unlocked.spendingKey.every((byte) => byte === 0)).toBe(true);
      expect(unlocked.viewingKey.every((byte) => byte === 0)).toBe(true);
    },
  );
});

describe("stealth key signature", () => {
  /** The harness wallet, except that `eth_sign` is answered by `answer`. */
  const signingFetch = (
    answer: (id: unknown) => Promise<Response>,
    signRequests: unknown[] = [],
  ): FetchStub => {
    const rest = apiStub({});
    return (input, init) => {
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      if (body && typeof body === "object" && "method" in body && body.method === "eth_sign") {
        const id = "id" in body ? body.id : 0;
        signRequests.push(id);
        return answer(id);
      }
      return rest(input, init);
    };
  };
  const rpcResult = (id: unknown, result: string): Response =>
    new Response(JSON.stringify({ id, jsonrpc: "2.0", result }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  it("refuses a 65-byte signature that is not the connected address's", async () => {
    vi.stubGlobal(
      "fetch",
      signingFetch((id) => Promise.resolve(rpcResult(id, `0x${"ab".repeat(64)}1b`))),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await renderStealth();

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.initializeKeys();
    });

    expect(ok).toBe(false);
    expect(result.current.error).toMatch(/signature doesn't match its address/);
    expect(result.current.getKeys()).toBeNull();
    expect(result.current.keyStatus).toBe("none");
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it.each(["rejection", "timeout"])("waits for explicit retry after %s", async (outcome) => {
    const reply = Promise.withResolvers<Response>();
    const requests: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      signingFetch(
        (id) =>
          requests.length === 1
            ? reply.promise
            : Promise.resolve(rpcResult(id, signAsTestAccount(STEALTH_DERIVE_MESSAGE))),
        requests,
      ),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await renderStealth();
    const timers = vi.spyOn(globalThis, "setTimeout");
    let attempt!: Promise<boolean>;
    act(() => {
      attempt = result.current.initializeKeys();
    });
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(result.current.isLoading).toBe(true);
    await act(async () => {
      if (outcome === "timeout") {
        const timeout = timers.mock.calls.find(([, delay]) => delay === 90_000)?.[0];
        if (typeof timeout !== "function") throw new Error("Missing wallet prompt timeout");
        timeout();
      } else {
        reply.resolve(
          new Response(
            JSON.stringify({
              id: requests[0],
              jsonrpc: "2.0",
              error: { code: 4001, message: "Rejected" },
            }),
          ),
        );
      }
      expect(await attempt).toBe(false);
    });
    timers.mockRestore();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.getKeys()).toBeNull();
    expect(requests).toHaveLength(1);
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });
    expect(requests).toHaveLength(2);
    expect(result.current.keyStatus).toBe("unlocked");
  });

  it("joins a pending setup instead of prompting again", async () => {
    const reply = Promise.withResolvers<Response>();
    const signRequests: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      signingFetch(() => reply.promise, signRequests),
    );
    const { result } = await renderStealth();

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.initializeKeys();
      second = result.current.initializeKeys();
    });
    await waitFor(() => expect(signRequests).toHaveLength(1));
    await act(async () => {
      reply.resolve(rpcResult(signRequests[0], signAsTestAccount(STEALTH_DERIVE_MESSAGE)));
      expect(await Promise.all([first, second])).toEqual([true, true]);
    });
    expect(signRequests).toHaveLength(1);
    expect(result.current.keyStatus).toBe("unlocked");
  });

  it("keeps the key-seed signature out of the query cache", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const { result, queryClient } = await renderStealth();

    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });

    const signature = signAsTestAccount(STEALTH_DERIVE_MESSAGE);
    const cached = [
      ...queryClient.getMutationCache().getAll(),
      ...queryClient.getQueryCache().getAll(),
    ].map((entry) => JSON.stringify(entry.state.data ?? null));
    expect(cached.some((data) => data.includes(signature.slice(2)))).toBe(false);
  });

  it("reads locked, not new, after a network switch on a chain without a cached meta-address", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const { result, config } = await renderStealth();
    await act(async () => {
      expect(await result.current.initializeKeys()).toBe(true);
    });
    await waitFor(() => expect(localStorage.getItem(CACHE_KEY)).not.toBeNull());

    await act(async () => {
      config.setState((state) => ({ ...state, status: "reconnecting" }));
      config.setState((state) => ({ ...state, status: "connected" }));
    });
    await act(() => switchChain(config, { chainId: base.id }));

    expect(result.current.keysReady).toBe(false);
    expect(result.current.isInitialized).toBe(false);
    expect(result.current.keyStatus).toBe("locked");
  });
});

describe.each(["connector", "reconnect", "batched reconnect"] as const)(
  "stealth setup after same-wallet %s changes",
  (event) => {
    it.each(["obsolete first", "current first"] as const)(
      "releases revoked setup and preserves the current attempt when signatures finish %s",
      async (completionOrder) => {
        const replies = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
        const requestIds: unknown[] = [];
        const rest = apiStub({});
        const fetch: FetchStub = (input, init) => {
          const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
          if (body && typeof body === "object" && "method" in body && body.method === "eth_sign") {
            const reply = replies[requestIds.length];
            if (!reply) throw new Error("Unexpected extra wallet signature request");
            requestIds.push("id" in body ? body.id : 0);
            return reply.promise;
          }
          return rest(input, init);
        };
        vi.stubGlobal("fetch", fetch);
        const { result, config } = await renderStealth();
        const originalConnector = config.connectors[0];
        let replacementConnector = originalConnector;
        if (event === "connector") {
          await act(async () => {
            await connect(config, {
              connector: mock({ accounts: [TEST_ACCOUNT], features: { reconnect: true } }),
            });
            replacementConnector = getAccount(config).connector!;
            await switchAccount(config, { connector: originalConnector });
          });
        }

        const obsoleteReset = result.current.reset;
        let obsoleteAttempt!: Promise<boolean>;
        act(() => {
          obsoleteAttempt = result.current.initializeKeys();
        });
        await waitFor(() => expect(requestIds).toHaveLength(1));
        expect(result.current.isLoading).toBe(true);

        if (event === "connector") {
          await act(() => switchAccount(config, { connector: replacementConnector }));
        } else if (event === "batched reconnect") {
          act(() => {
            config.setState((state) => ({ ...state, status: "reconnecting" }));
            config.setState((state) => ({ ...state, status: "connected" }));
          });
        } else {
          act(() => config.setState((state) => ({ ...state, status: "reconnecting" })));
          expect(result.current.isLoading).toBe(false);
          act(() => config.setState((state) => ({ ...state, status: "connected" })));
        }
        expect(getAccount(config)).toMatchObject({ address: TEST_ACCOUNT, chainId: mainnet.id });
        expect(result.current.isLoading).toBe(false);
        expect(result.current.getKeys()).toBeNull();
        expect(result.current.metaAddress).toBeNull();
        expect(localStorage.getItem(CACHE_KEY)).toBeNull();

        let currentAttempt!: Promise<boolean>;
        act(() => {
          currentAttempt = result.current.initializeKeys();
        });
        await waitFor(() => expect(requestIds).toHaveLength(2));
        expect(result.current.isLoading).toBe(true);

        const respond = (index: number, signature: `0x${string}`) => {
          replies[index].resolve(
            new Response(
              JSON.stringify({ id: requestIds[index], jsonrpc: "2.0", result: signature }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
          );
        };
        const obsoleteSignature = signAsTestAccount(STEALTH_DERIVE_MESSAGE, {
          extraEntropy: new Uint8Array(32).fill(1),
        });
        const currentSignature = signAsTestAccount(STEALTH_DERIVE_MESSAGE, {
          extraEntropy: new Uint8Array(32).fill(2),
        });
        if (completionOrder === "obsolete first") {
          await act(async () => {
            respond(0, obsoleteSignature);
            expect(await obsoleteAttempt).toBe(false);
          });
          expect(result.current.isLoading).toBe(true);
          expect(result.current.getKeys()).toBeNull();
          expect(result.current.metaAddress).toBeNull();
          expect(localStorage.getItem(CACHE_KEY)).toBeNull();
          expect(result.current.error).toBeNull();
        }

        await act(async () => {
          respond(1, currentSignature);
          expect(await currentAttempt).toBe(true);
        });
        const currentKeys = deriveStealthKeys(currentSignature);
        const currentMetaAddress = computeMetaAddressFromKeys(currentKeys, mainnet.id);
        act(() => obsoleteReset());
        expect(result.current.keysReady).toBe(true);
        expect(result.current.getKeys()).toEqual(currentKeys);
        expect(result.current.metaAddress).toEqual(currentMetaAddress);
        expect(JSON.parse(localStorage.getItem(CACHE_KEY)!)).toEqual(currentMetaAddress);

        if (completionOrder === "current first") {
          await act(async () => {
            respond(0, obsoleteSignature);
            expect(await obsoleteAttempt).toBe(false);
          });
          expect(result.current.getKeys()).toEqual(currentKeys);
          expect(result.current.metaAddress).toEqual(currentMetaAddress);
          expect(JSON.parse(localStorage.getItem(CACHE_KEY)!)).toEqual(currentMetaAddress);
        }
        expect(result.current.isLoading).toBe(false);
        expect(result.current.error).toBeNull();
      },
    );
  },
);
