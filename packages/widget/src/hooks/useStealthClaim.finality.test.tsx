// @vitest-environment jsdom

import { concat, sha256, stringToBytes } from "viem";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect } from "wagmi/actions";
import { STORAGE_KEYS } from "../constants.js";
import {
  announcementMarkId,
  markStealthSettled,
  readStealthSettled,
  resetStealthSettledMemory,
} from "../lib/stealthSettled.js";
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
// Synthetic handler responses from xochi-fi/xochi#1166. The original recipient is unrelated to our keys.
import contract from "./stealth-api-contract.json";

const keys = deriveStealthKeys(signAsTestAccount(STEALTH_DERIVE_MESSAGE));
const identity = { getKeys: () => keys, getHistoricalKeys: () => null, hasV2Identity: false };
vi.mock("./useStealth.js", () => ({ useStealth: () => identity }));

type ResponseBody = (typeof contract)[keyof typeof contract];

// Keep the wire envelope, event identity and finality exactly as returned. Supply a
// locally matchable two-unit payout so an omitted flag cannot hide behind a non-match.
function addressedToUs(body: ResponseBody, seed = "07") {
  const row = body.announcements[0];
  const payment = computeStealthAddress(
    computeMetaAddressFromKeys(keys, row.chainId),
    `0x${seed.repeat(32)}`,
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
  return async (
    body: ResponseBody,
    { failFirstBalance, onIndex }: { failFirstBalance?: boolean; onIndex?: () => void } = {},
  ) => {
    if (failFirstBalance) {
      // Only Arbitrum has rows. The first call reads the first payout's balance.
      const rpc = config.getClient({ chainId: 42161 });
      vi.spyOn(rpc, "request").mockResolvedValueOnce("0x");
    }
    const chain = body.announcements[0].chainId;
    const fetch = vi.fn(
      apiStub({
        [`/api/stealth/announcements?chainId=${chain}&`]: {
          answer: () => {
            onIndex?.();
            return body;
          },
        },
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe.each([
  { version: 1, v2: false },
  { version: 2, v2: true },
])("indexed finality v$version", ({ v2 }) => {
  it("only rechecks an old eip7702 mark on an eligible row, retrying unreadable funds", async () => {
    const scan = await renderScanner(v2);
    const final = addressedToUs(contract.final);
    const row = final.announcements[0];
    const legacy = sha256(
      concat([
        stringToBytes("xochi-stealth-settled:v1"),
        keys.viewingKey,
        stringToBytes(`${row.chainId}:${row.txHash.toLowerCase()}:${row.logIndex}:eip7702`),
      ]),
    );
    markStealthSettled(legacy);
    resetStealthSettledMemory();
    const waiting = await scan(addressedToUs(contract.pending));
    expect(waiting.payments).toEqual([]);
    expect([...readStealthSettled()]).toEqual([legacy]);
    const unread = await scan(final, { failFirstBalance: true });
    expect(actionableClaims(unread.payments, unread)).toEqual([]);
    expect([...readStealthSettled()]).toEqual([legacy]);
    resetStealthSettledMemory();
    const funded = await scan(final);
    expect(actionableClaims(funded.payments, funded)).toHaveLength(1);
    expect(readStealthSettled().size).toBe(0);
  });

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

  it("keeps a funded match usable on a full page and revokes it when missing or ambiguous", async () => {
    const scan = await renderScanner(v2);
    const pending = addressedToUs(contract.pending);
    await scan(pending);
    const final = addressedToUs(contract.final);
    const row = final.announcements[0];
    const other = Array.from({ length: 499 }, (_, i) => ({ ...row, schemeId: 2, logIndex: i + 1 }));
    const full = await scan({ ...final, count: 500, announcements: [row, ...other] });
    expect(full.hasScanned).toBe(false);
    expect(full.scanError).toMatch(/limited range/);
    expect(full.arrivalFor?.(full.payments[0], "claim")?.status).toBe("ready");
    const missing = await scan({ ...final, count: 500, announcements: other });
    expect(missing.payments).toEqual([]);
    expect(full.payments[0].stealthPrivKey.every((byte) => byte === 0)).toBe(true);
    expect(full.arrivalFor?.(full.payments[0], "claim")).toBeUndefined();
    expect(missing.arriving[0]?.status).toBe("failed");
    const wrongChain = await scan({
      ...final,
      count: 2,
      announcements: [other[0], { ...row, chainId: 8453 }],
    });
    expect(wrongChain.payments).toEqual([]);
    expect(wrongChain.arriving[0]?.status).toBe("failed");
    const duplicate = await scan({
      ...final,
      count: 2,
      announcements: [row, pending.announcements[0]],
    });
    expect(duplicate.payments).toEqual([]);
    expect(duplicate.arriving[0]?.status).toBe("failed");
    const recovered = await scan(final);
    expect(recovered.arrivalFor?.(recovered.payments[0], "claim")?.status).toBe("ready");
    const ambiguous = await scan(addressedToUs(contract.withoutIncludePending));
    expect(ambiguous.payments).toEqual([]);
    const again = await scan(addressedToUs(contract.withoutIncludePending));
    expect(again.payments).toEqual([]);
  });

  it.each(["zero balance", "final claim mark", "final claim mark outside the page"])(
    "keeps a verified payment cleared on full pages after a %s",
    async (evidence) => {
      const scan = await renderScanner(v2);
      await scan(addressedToUs(contract.pending));
      const final = addressedToUs(contract.final);
      const funded = await scan(final);
      expect(funded.arrivalFor?.(funded.payments[0], "claim")?.status).toBe("ready");
      const row = final.announcements[0];
      const other = Array.from({ length: 499 }, (_, i) => ({
        ...row,
        schemeId: 2,
        logIndex: i + 1,
      }));
      const full = { ...final, count: 500, announcements: [row, ...other] };
      if (evidence === "zero balance") harnessTokenBalance.override = 0n;
      // Finality can arrive while a request for the announcement page is in flight.
      const markFinal = () =>
        markStealthSettled(announcementMarkId(keys.viewingKey, row.chainId, row, "eip7702"));
      const cleared = await scan(
        evidence === "final claim mark outside the page" ? { ...full, announcements: other } : full,
        { onIndex: evidence === "zero balance" ? undefined : markFinal },
      );
      expect(cleared.hasScanned).toBe(false);
      expect(cleared.payments).toHaveLength(0);
      expect(cleared.arriving).toEqual([]);
      const later = await scan({ ...full, announcements: other });
      expect(later.arriving).toEqual([]);
    },
  );

  it("keeps a retry after missing or unreadable evidence until a verified zero", async () => {
    const scan = await renderScanner(v2);
    await scan(addressedToUs(contract.pending));
    const final = addressedToUs(contract.final);
    await scan(final);
    const other = { ...final.announcements[0], schemeId: 2, logIndex: 1 };
    markStealthSettled(announcementMarkId(keys.viewingKey, other.chainId, other, "eip7702"));
    const missing = await scan({ ...final, announcements: [other], count: 2 });
    expect(missing.arriving[0]?.status).toBe("failed");
    const unread = await scan(final, { failFirstBalance: true });
    expect(unread.arrivalFor?.(unread.payments[0], "claim")?.status).toBe("failed");
    expect(actionableClaims(unread.payments, unread)).toEqual([]);
    harnessTokenBalance.override = 0n;
    const empty = await scan({ ...final, count: 2 });
    expect(empty.payments).toEqual([]);
    expect(empty.arriving).toEqual([]);
  });

  it("isolates an unreadable balance and retries it without hiding the other claim", async () => {
    const scan = await renderScanner(v2);
    const pair = (body: ResponseBody) => ({
      ...body,
      count: 2,
      announcements: [
        addressedToUs(body).announcements[0],
        { ...addressedToUs(body, "08").announcements[0], logIndex: 1 },
      ],
    });
    const waiting = await scan(pair(contract.pending));
    expect(waiting.arriving).toHaveLength(2);
    const final = pair(contract.final);
    const partial = await scan(final, { failFirstBalance: true });
    expect(partial.scanError).toMatch(/balances/);
    const [unread, funded] = partial.payments;
    expect(unread.announcement.logIndex).toBe(0);
    expect(unread.amount).toBeUndefined();
    expect(funded.announcement.logIndex).toBe(1);
    expect(actionableClaims(partial.payments, partial)).toEqual([funded]);
    expect(partial.arrivalFor?.(unread, "claim")).toMatchObject({
      status: "failed",
      checkedAt: waiting.arriving[0].checkedAt,
    });
    expect(partial.arrivalFor?.(funded, "claim")?.status).toBe("ready");
    const retried = await scan(pair(contract.final));
    expect(retried.hasScanned).toBe(true);
    expect(retried.payments.map((p) => retried.arrivalFor?.(p, "claim")?.status)).toEqual([
      "ready",
      "ready",
    ]);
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
