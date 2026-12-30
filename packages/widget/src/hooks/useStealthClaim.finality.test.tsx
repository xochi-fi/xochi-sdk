// @vitest-environment jsdom

import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect } from "wagmi/actions";
import { STORAGE_KEYS } from "../constants.js";
import { clearWalletSession } from "../lib/walletSession.js";
import {
  computeMetaAddressFromKeys,
  computeStealthAddress,
  deriveStealthKeys,
  STEALTH_DERIVE_MESSAGE,
} from "@xochi/signer";
import {
  apiStub,
  harnessTokenBalance,
  makeTestConfig,
  signAsTestAccount,
  TEST_ACCOUNT,
} from "../pages/trade/harness.js";
import { actionableClaims, useStealthClaim } from "./useStealthClaim.js";
// Synthetic handler responses from xochi 2621ca39. The original recipient is unrelated to our keys.
import contract from "./stealth-api-contract.json";

const keys = deriveStealthKeys(signAsTestAccount(STEALTH_DERIVE_MESSAGE));
const identity = { getKeys: () => keys, getHistoricalKeys: () => null, hasV2Identity: false };
vi.mock("./useStealth.js", () => ({ useStealth: () => identity }));

type ResponseBody = (typeof contract)[keyof typeof contract];

// Keep the wire envelope, event identity and finality exactly as returned. Supply a
// locally matchable two-unit payout so an omitted flag cannot hide behind a non-match.
function addressedToUs(body: ResponseBody) {
  const row = body.announcements[0];
  const payment = computeStealthAddress(
    computeMetaAddressFromKeys(keys, row.chainId),
    `0x${"07".repeat(32)}`,
  );
  const token = "af88d065e77c8cc2239327c5edb3a432268e5831";
  return {
    ...body,
    announcements: [
      {
        ...row,
        stealthAddress: payment.stealthAddress,
        ephemeralPubKey: payment.ephemeralPubKey,
        viewTag: payment.viewTag,
        metadata: `0x${payment.viewTag.toString(16).padStart(2, "0")}a9059cbb${token}${"2".padStart(64, "0")}`,
      },
    ],
  };
}

async function renderScanner(v2: boolean) {
  identity.hasV2Identity = v2;
  const config = makeTestConfig(2n);
  vi.stubGlobal("fetch", apiStub({}));
  sessionStorage.setItem(
    STORAGE_KEYS.walletSession,
    JSON.stringify({ token: "test-session", wallet: TEST_ACCOUNT.toLowerCase() }),
  );
  await connect(config, { connector: config.connectors[0] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { result } = renderHook(() => useStealthClaim(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </WagmiProvider>
    ),
  });
  await waitFor(() => expect(config.state.status).toBe("connected"));
  return async (body: ResponseBody) => {
    const chain = body.announcements[0].chainId;
    const fetch = vi.fn(
      apiStub({
        [`/api/stealth/announcements?chainId=${chain}&`]: { body },
        "/api/stealth/announcements": { body: { success: true, announcements: [], count: 0 } },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await act(() => result.current.scan());
    expect(
      fetch.mock.calls.some(([url]) => {
        const params = new URL(String(url), "https://example.test").searchParams;
        return params.get("chainId") === String(chain) && params.get("includePending") === "1";
      }),
    ).toBe(true);
    return result.current;
  };
}

afterEach(() => {
  cleanup();
  clearWalletSession();
  harnessTokenBalance.override = undefined;
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe.each([
  { version: 1, v2: false },
  { version: 2, v2: true },
])("indexed finality v$version", ({ v2 }) => {
  it("reads the unchanged worker responses without granting an unrelated payment", async () => {
    const scan = await renderScanner(v2);
    for (const body of [
      contract.pending,
      contract.final,
      contract.legacyEthereum,
      contract.legacyBase,
      contract.withoutIncludePending,
    ]) {
      const claim = await scan(body);
      expect(claim.hasScanned).toBe(!v2 || "pending" in body.announcements[0]);
      expect(claim.payments).toEqual([]);
      expect(claim.arriving).toEqual([]);
    }
  });

  it("requires explicit finality and sufficient live funds on the same Arbitrum event", async () => {
    const scan = await renderScanner(v2);
    const pending = await scan(addressedToUs(contract.pending));
    const id = `42161:${contract.pending.announcements[0].txHash}:0`;
    expect(pending.arriving).toMatchObject([{ id, status: "waiting" }]);
    expect(pending.payments).toEqual([]);

    const final = addressedToUs(contract.final);
    harnessTokenBalance.override = 0n;
    const empty = await scan(final);
    expect(empty.arriving).toMatchObject([{ id, status: "confirmed" }]);
    expect(empty.payments).toEqual([]);

    harnessTokenBalance.override = 1n;
    const short = await scan(final);
    expect(short.payments).toHaveLength(1);
    expect(actionableClaims(short.payments, short)).toEqual([]);
    for (const action of ["claim", "send"] as const) {
      expect(short.arrivalFor?.(short.payments[0], action)).toMatchObject({
        id,
        status: "confirmed",
      });
    }

    harnessTokenBalance.override = 2n;
    const funded = await scan(final);
    expect(funded.hasScanned).toBe(true);
    expect(funded.payments).toHaveLength(1);
    expect(actionableClaims(funded.payments, funded)).toEqual(funded.payments);
    for (const action of ["claim", "send"] as const) {
      expect(funded.arrivalFor?.(funded.payments[0], action)).toMatchObject({
        id,
        status: "ready",
        amount: "2",
      });
    }
  });

  it("never promotes a pending event when the worker omits finality", async () => {
    const scan = await renderScanner(v2);
    const pending = await scan(addressedToUs(contract.pending));
    const omitted = await scan(addressedToUs(contract.withoutIncludePending));
    expect(omitted.arriving).toEqual([{ ...pending.arriving[0], status: v2 ? "failed" : "stale" }]);
    expect(omitted.payments).toEqual([]);
    expect(omitted.hasScanned).toBe(!v2);
    const repeated = await scan(addressedToUs(contract.withoutIncludePending));
    expect(repeated.payments).toEqual([]);
    const recovered = await scan(addressedToUs(contract.final));
    expect(recovered.arrivalFor?.(recovered.payments[0], "claim")).toMatchObject({
      id: pending.arriving[0].id,
      status: "ready",
    });
  });

  // With no pending observation, v1 still accepts older workers. V2 must reject
  // every unflagged indexed row, including a final-only response on Arbitrum.
  it.each([contract.legacyEthereum, contract.legacyBase, contract.withoutIncludePending])(
    "preserves the first-scan legacy policy on chain $announcements.0.chainId",
    async (body) => {
      const scan = await renderScanner(v2);
      const claim = await scan(addressedToUs(body));
      expect(claim.hasScanned).toBe(!v2);
      expect(claim.payments).toHaveLength(v2 ? 0 : 1);
      expect(actionableClaims(claim.payments, claim)).toHaveLength(v2 ? 0 : 1);
      if (!v2) expect(claim.arrivalFor?.(claim.payments[0], "claim")).toBeUndefined();
      expect(claim.arriving).toEqual([]);
    },
  );
});
