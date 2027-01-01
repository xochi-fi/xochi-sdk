// @vitest-environment jsdom

import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect } from "wagmi/actions";
import { hexToBytes, type Hex } from "viem";
import { MAX_ANNOUNCEMENT_LIMIT } from "@xochi/client";
import {
  computeMetaAddressFromKeys,
  computeStealthAddress,
  deriveStealthScheme1Keys,
  type StealthKeys,
} from "@xochi/signer";
import * as stealth from "../lib/stealth.js";
import * as history from "../lib/stealthHistory.js";
import * as restealth from "../lib/restealth.js";
import { STORAGE_KEYS } from "../constants.js";
import { apiStub, makeTestConfig, TEST_ACCOUNT, type FetchStub } from "../pages/trade/harness.js";
import { useStealthScanner } from "./useStealthScanner.js";
import { useCapabilities } from "./useCapabilities.js";
import vectors from "../lib/reverse-stealth-vectors.json";

const payout = vi.hoisted(() => ({ eip7702: false }));
vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  return {
    ...actual,
    get STEALTH_EIP7702_PAYOUT() {
      return payout.eip7702;
    },
  };
});

interface ReverseVector {
  spending_priv: string;
  viewing_priv: string;
  spending_pub: string;
  viewing_pub: string;
}

const vector: ReverseVector = vectors[0];
const KEYS: StealthKeys = {
  spendingKey: hexToBytes(vector.spending_priv as Hex),
  viewingKey: hexToBytes(vector.viewing_priv as Hex),
  spendingPubKey: vector.spending_pub,
  viewingPubKey: vector.viewing_pub,
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

afterEach(() => {
  payout.eip7702 = false;
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useStealthScanner partial completion", () => {
  it("revokes the empty-inbox result when a later scan misses a trusted chain", async () => {
    vi.spyOn(stealth, "scanAnnouncements").mockResolvedValue([]);
    let failBase = false;
    let truncated = false;
    let malformed = false;
    let saturated = false;
    const requestedLimits: string[] = [];
    const requestedChains: number[] = [];
    const rest = apiStub({});
    const stub: FetchStub = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/stealth/announcements")) {
        const params = new URL(url).searchParams;
        const chainId = Number(params.get("chainId"));
        requestedLimits.push(params.get("limit") ?? "");
        requestedChains.push(chainId);
        if (chainId === 8453 && failBase) {
          return Promise.resolve(json({ error: "Base unavailable" }, 503));
        }
        const announcements = saturated
          ? Array.from({ length: MAX_ANNOUNCEMENT_LIMIT }, () => ({ blockNumber: 1 }))
          : malformed
            ? [{ blockNumber: 1 }]
            : [];
        return Promise.resolve(
          json({ success: true, announcements, count: announcements.length + (truncated ? 1 : 0) }),
        );
      }
      return rest(input, init);
    };
    vi.stubGlobal("fetch", stub);
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "wallet.session.jwt", wallet: TEST_ACCOUNT.toLowerCase() }),
    );

    const config = makeTestConfig();
    await connect(config, { connector: config.connectors[0] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    const { result } = renderHook(
      () => useStealthScanner({ keys: KEYS, limit: MAX_ANNOUNCEMENT_LIMIT + 1 }),
      { wrapper },
    );
    await waitFor(() => expect(config.state.status).toBe("connected"));

    await act(() => result.current.scan());
    expect(result.current.hasScanned).toBe(true);

    failBase = true;
    await act(() => result.current.scan());

    expect(new Set(requestedChains)).toEqual(new Set([1, 137, 4663, 8453, 42161]));
    expect(result.current.payments).toEqual([]);
    expect(result.current.error).toMatch(/Base unavailable/);
    expect(result.current.hasScanned).toBe(false);
    failBase = false;
    truncated = true;
    await act(() => result.current.scan());
    expect(result.current.hasScanned).toBe(false);
    expect(result.current.error).toMatch(/limited range/);

    truncated = false;
    await act(() => result.current.scan());
    expect(result.current.hasScanned).toBe(true);
    expect(result.current.error).toBeNull();
    malformed = true;
    await act(() => result.current.scan());
    expect(result.current.hasScanned).toBe(false);
    expect(result.current.error).toMatch(/malformed/);
    malformed = false;
    saturated = true;
    await act(() => result.current.scan());
    expect(result.current.hasScanned).toBe(false);
    expect(result.current.error).toMatch(/malformed|limited range/);
    expect(new Set(requestedLimits)).toEqual(new Set([String(MAX_ANNOUNCEMENT_LIMIT)]));
    queryClient.clear();
  });
});

describe("useStealthScanner untrusted advertised factory", () => {
  it("ignores the untrusted factory and still scans every trusted chain", async () => {
    const untrusted = "0x000000000000000000000000000000000000dEaD";
    const requestedChains: number[] = [];
    const rest = apiStub({
      "/api/capabilities": {
        body: {
          source: "live",
          capabilities: {
            cross_chain_only: true,
            chains: [
              {
                chain_id: 8453,
                chain_name: "Base",
                vm_type: "evm",
                stealth_factory_address: untrusted,
              },
              { chain_id: 1, chain_name: "Ethereum", vm_type: "evm" },
            ],
            tokens: [{ symbol: "USDC", roles: ["origin", "destination"] }],
            conversion_pairs: [],
            stealth_chains: [8453, 1],
          },
        },
      },
    });
    const stub: FetchStub = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/stealth/announcements")) {
        requestedChains.push(Number(new URL(url).searchParams.get("chainId")));
        return Promise.resolve(json({ success: true, announcements: [], count: 0 }));
      }
      return rest(input, init);
    };
    vi.stubGlobal("fetch", stub);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "wallet.session.jwt", wallet: TEST_ACCOUNT.toLowerCase() }),
    );

    const config = makeTestConfig();
    await connect(config, { connector: config.connectors[0] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    const { result } = renderHook(
      () => ({ scanner: useStealthScanner({ keys: KEYS }), caps: useCapabilities() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.caps.isLive).toBe(true));
    await waitFor(() => expect(config.state.status).toBe("connected"));

    await act(() => result.current.scanner.scan());

    expect(new Set(requestedChains)).toEqual(new Set([1, 137, 4663, 8453, 42161]));
    expect(result.current.scanner.error).toBeNull();
    expect(result.current.scanner.hasScanned).toBe(true);
    expect(logged).toHaveBeenCalledWith(
      "[useStealthScanner] Ignoring untrusted SimpleAccountFactory advertised",
      { advertised: untrusted, chainId: 8453 },
    );
    logged.mockRestore();
    queryClient.clear();
  });
});

describe("useStealthScanner EIP-7702 payouts", () => {
  // A standard `address(P')` payout is scanned on every trusted chain. It is claimed
  // through a 7702 delegate, so on 137 and 4663, which list none, it has no sponsored
  // claim (`hasStealthSponsorPath`).
  it("scans standard payouts on every trusted chain", async () => {
    payout.eip7702 = true;
    const scanned = vi.spyOn(stealth, "scanAnnouncements").mockResolvedValue([]);
    const rest = apiStub({});
    const stub: FetchStub = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/stealth/announcements")) {
        return Promise.resolve(json({ success: true, announcements: [], count: 0 }));
      }
      return rest(input, init);
    };
    vi.stubGlobal("fetch", stub);
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "wallet.session.jwt", wallet: TEST_ACCOUNT.toLowerCase() }),
    );
    const config = makeTestConfig();
    await connect(config, { connector: config.connectors[0] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    const { result } = renderHook(() => useStealthScanner({ keys: KEYS }), { wrapper });
    await waitFor(() => expect(config.state.status).toBe("connected"));

    await act(() => result.current.scan());

    const standardByChain = Object.fromEntries(
      scanned.mock.calls.map((call) => [call[5], call[6]?.standardPayouts]),
    );
    expect(standardByChain).toEqual({
      1: true,
      137: true,
      4663: true,
      8453: true,
      42161: true,
    });
    queryClient.clear();
  });
});

describe("historical identity scanning", () => {
  it("matches both identities, binds each claim to its owner and retains direct history after a refresh", async () => {
    const historicalKeys = deriveStealthScheme1Keys(new Uint8Array(32).fill(13));
    const token = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    const announcement = (keys: StealthKeys, marker: number, blockNumber: number) => {
      const entropy = hexToBytes(`0x${marker.toString(16).padStart(2, "0").repeat(32)}`);
      const payment = computeStealthAddress(computeMetaAddressFromKeys(keys, 1), entropy);
      return {
        schemeId: 1,
        stealthAddress: payment.stealthAddress,
        caller: TEST_ACCOUNT,
        ephemeralPubKey: payment.ephemeralPubKey,
        metadata: `0x${payment.viewTag.toString(16).padStart(2, "0")}a9059cbb${token.slice(2)}${"1".padStart(64, "0")}`,
        blockNumber,
        txHash: `0x${marker.toString(16).padStart(2, "0").repeat(32)}`,
        logIndex: 0,
      };
    };
    const recent = announcement(KEYS, 4, 101);
    const old = announcement(historicalKeys, 6, 12);
    const pending = { ...announcement(historicalKeys, 5, 102), pending: true };
    const past = vi.spyOn(history, "readStealthHistory").mockResolvedValue([old]);
    vi.spyOn(restealth, "scanRestealth").mockResolvedValue([]);
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/stealth/announcements?chainId=1&": {
          body: { success: true, announcements: [recent, pending], count: 2 },
        },
        "/api/stealth/announcements": { body: { success: true, announcements: [], count: 0 } },
      }),
    );
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "wallet.session.jwt", wallet: TEST_ACCOUNT.toLowerCase() }),
    );
    const config = makeTestConfig(1n);
    await connect(config, { connector: config.connectors[0] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    let historical: StealthKeys | null = historicalKeys;
    const { result } = renderHook(
      () =>
        useStealthScanner({
          keys: KEYS,
          historicalKeys,
          getHistoricalKeys: () => historical,
        }),
      { wrapper },
    );
    await waitFor(() => expect(config.state.status).toBe("connected"));
    await act(() => result.current.scan());
    expect(result.current.error).toBeNull();
    expect(result.current.hasScanned).toBe(true);
    expect(result.current.payments.map((payment) => payment.announcement.txHash)).toEqual([
      recent.txHash,
    ]);
    expect(result.current.arriving).toHaveLength(1);
    const arrival = result.current.arriving[0];
    await act(() => result.current.scanHistory({ chainId: 1, fromBlock: 10n, toBlock: 20n }));
    expect(result.current.arriving).toEqual([arrival]);
    expect(past).toHaveBeenCalledOnce();
    await act(() => result.current.scan());
    const headers = result.current.payments.map((payment) => [
      payment.announcement.txHash,
      result.current.getPaymentKeys(payment)?.spendingPubKey,
    ]);
    expect(headers).toEqual([
      [old.txHash, historicalKeys.spendingPubKey],
      [recent.txHash, KEYS.spendingPubKey],
    ]);
    const retained = result.current.payments[0]!;
    past.mockResolvedValueOnce([pending]);
    await act(() => result.current.scanHistory({ chainId: 1, fromBlock: 102n, toBlock: 102n }));
    expect(result.current.arriving).toHaveLength(0);
    expect(result.current.payments.some((p) => p.announcement.txHash === pending.txHash)).toBe(
      true,
    );
    historical = null;
    expect(result.current.getPaymentKeys(retained)).toBeNull();
    expect(retained.stealthPrivKey.every((byte) => byte === 0)).toBe(true);
    queryClient.clear();
  });
});

describe("held rows", () => {
  it("binds each held row to the identity that found it, until the keys lock", async () => {
    const passkey = deriveStealthScheme1Keys(new Uint8Array(32).fill(13));
    const row = {
      chainId: 1,
      address: "0x41e58ab515f12a484b8ceeb72abff056f61a8042",
      source: "0x2222222222222222222222222222222222222222",
      token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      amount: 5n,
    };
    vi.spyOn(restealth, "scanRestealth").mockImplementation(async (_sources, keys, _c, chainId) =>
      keys === passkey && chainId === 1 ? [row] : [],
    );
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/stealth/announcements": { body: { success: true, announcements: [], count: 0 } },
      }),
    );
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "wallet.session.jwt", wallet: TEST_ACCOUNT.toLowerCase() }),
    );
    const config = makeTestConfig(1n);
    await connect(config, { connector: config.connectors[0] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    let historical: StealthKeys | null = passkey;
    const { result } = renderHook(
      () =>
        useStealthScanner({
          keys: KEYS,
          historicalKeys: passkey,
          getHistoricalKeys: () => historical,
        }),
      { wrapper },
    );
    await waitFor(() => expect(config.state.status).toBe("connected"));
    await act(() => result.current.scan());
    expect(result.current.held).toEqual([row]);
    expect(result.current.getHeldKeys(result.current.held[0]!)).toBe(passkey);
    expect(result.current.getHeldKeys({ ...row })).toBeNull();
    historical = null;
    expect(result.current.getHeldKeys(result.current.held[0]!)).toBeNull();
    queryClient.clear();
  });
});
