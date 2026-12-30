// @vitest-environment jsdom

/**
 * Item 416 stage 0, through the real hook: a claim pays a fresh private address by
 * default, claim-all gives every payment its own destination and its own request
 * (never Riddler's multi form), spaced out unless "Claim all now", and a payment
 * announced but not final yet is "arriving", never claimable.
 */

import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect } from "wagmi/actions";
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import {
  EIP7702_FACTORY_MARKER,
  ENTRYPOINT_V08_ADDRESS,
  STEALTH_DERIVE_MESSAGE,
  computeMetaAddressFromKeys,
  computeStealthAddress,
  computeUserOpHash,
  deriveStealthKeys,
  restealthDestination,
  type StealthAnnouncement,
  type UserOperationV08,
} from "@xochi/signer";
import { SIMPLE_7702_ACCOUNT } from "@xochi/client";
import { STORAGE_KEYS } from "../constants.js";
import { clearWalletSession } from "../lib/walletSession.js";
import { CLAIM_SPACING_MIN_MS } from "../lib/claimSpacing.js";
import {
  apiStub,
  makeTestConfig,
  signAsTestAccount,
  TEST_ACCOUNT,
  type FetchStub,
} from "../pages/trade/harness.js";
import { StealthProvider, useStealth } from "./useStealth.js";
import { CLAIM_TRY_TOMORROW, useStealthClaim } from "./useStealthClaim.js";

const TOKEN = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" as const;
const keys = deriveStealthKeys(signAsTestAccount(STEALTH_DERIVE_MESSAGE));
const meta = computeMetaAddressFromKeys(keys, 1);

function standardAnnouncement(seed: string, logIndex: number, pending = false) {
  const settlement = computeStealthAddress(meta, `0x${seed.repeat(32)}`);
  const announcement: StealthAnnouncement & { pending?: boolean } = {
    schemeId: 1,
    stealthAddress: settlement.stealthAddress,
    caller: TEST_ACCOUNT,
    ephemeralPubKey: settlement.ephemeralPubKey,
    metadata: `0x${settlement.viewTag.toString(16).padStart(2, "0")}a9059cbb${TOKEN.slice(2)}${"1".padStart(64, "0")}`,
    blockNumber: 10 + logIndex,
    txHash: `0x${String(logIndex + 21).repeat(32)}`,
    logIndex,
    ...(pending ? { pending: true } : {}),
  };
  return announcement;
}
const A = standardAnnouncement("07", 0);
const B = standardAnnouncement("08", 1);
const ARRIVING = standardAnnouncement("09", 2, true);

const abi = parseAbi([
  "function execute(address dest, uint256 value, bytes func)",
  "function transfer(address to, uint256 amount)",
]);

function preparedClaim(sender: Hex, recipient: Hex) {
  const userOperation: UserOperationV08 = {
    sender,
    nonce: "0x0",
    factory: EIP7702_FACTORY_MARKER,
    factoryData: "0x",
    eip7702Auth: { address: SIMPLE_7702_ACCOUNT, chainId: "0x1", nonce: "0x0" },
    callData: encodeFunctionData({
      abi,
      functionName: "execute",
      args: [
        TOKEN,
        0n,
        encodeFunctionData({ abi, functionName: "transfer", args: [recipient, 1n] }),
      ],
    }),
    callGasLimit: "0x30000",
    verificationGasLimit: "0x30000",
    preVerificationGas: "0x10000",
    maxFeePerGas: "0x77359400",
    maxPriorityFeePerGas: "0x3b9aca00",
    paymaster: "0x0000000000000039cd5e8ae05257ce51c473ddd1",
    paymasterVerificationGasLimit: "0xffff",
    paymasterPostOpGasLimit: "0x1",
    paymasterData: "0x01",
    signature: "0x",
  };
  return {
    userOperation,
    userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 1),
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    chainId: 1,
    stealthAddress: sender,
    counterfactualAddress: sender,
    payoutAmount: "1",
  };
}

interface PrepareBody {
  counterfactualAddress: Hex;
  recipientAddress: Hex;
  chainId: number;
}

function routes(prepared: PrepareBody[], submitted: unknown[]): FetchStub {
  return apiStub({
    // Mainnet carries the fixtures; every other scanned chain is empty.
    "/api/stealth/announcements?chainId=1&": {
      body: { success: true, announcements: [A, B, ARRIVING], count: 3 },
    },
    "/api/stealth/announcements": {
      body: { success: true, announcements: [], count: 0 },
    },
    "/api/stealth/claim/prepare": {
      answer: (request) => {
        const body = request as PrepareBody;
        prepared.push(body);
        return preparedClaim(body.counterfactualAddress, body.recipientAddress);
      },
    },
    "/api/stealth/claim/submit": {
      answer: (request) => {
        submitted.push(request);
        return { txHash: `0x${"34".repeat(32)}`, opHash: `0x${"56".repeat(32)}` };
      },
    },
  });
}

async function renderClaims(fetch: FetchStub) {
  vi.stubGlobal("fetch", fetch);
  sessionStorage.setItem(
    STORAGE_KEYS.walletSession,
    JSON.stringify({ token: `session-${TEST_ACCOUNT}`, wallet: TEST_ACCOUNT.toLowerCase() }),
  );
  const config = makeTestConfig(1n);
  await connect(config, { connector: config.connectors[0] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <StealthProvider>{children}</StealthProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
  const hook = renderHook(() => ({ claim: useStealthClaim(), stealth: useStealth() }), { wrapper });
  await waitFor(() => expect(config.state.status).toBe("connected"));
  await act(async () => {
    expect(await hook.result.current.stealth.initializeKeys()).toBe(true);
  });
  await act(() => hook.result.current.claim.scan());
  await waitFor(() => expect(hook.result.current.claim.payments).toHaveLength(2));
  return hook;
}

const privateOf = (announcement: StealthAnnouncement) =>
  restealthDestination(keys, announcement.stealthAddress).stealthAddress.toLowerCase();

afterEach(() => {
  cleanup();
  localStorage.clear();
  clearWalletSession();
  vi.unstubAllGlobals();
});

describe("unlinked claims (item 416)", () => {
  it("a private claim pays the payment's own restealth P'', and no wallet is recorded", async () => {
    const prepared: PrepareBody[] = [];
    const { result } = await renderClaims(routes(prepared, []));
    const payment = result.current.claim.payments.find(
      (p) => p.announcement.stealthAddress === A.stealthAddress,
    )!;
    await act(async () => {
      expect(await result.current.claim.claim(payment, "private")).toMatchObject({ success: true });
    });
    expect(prepared.map((p) => p.recipientAddress.toLowerCase())).toEqual([privateOf(A)]);
    expect(prepared[0].recipientAddress.toLowerCase()).not.toBe(TEST_ACCOUNT.toLowerCase());
    expect(result.current.claim.claimedTo.size).toBe(0);
  });

  // Stealth claims switched off is the deployment's answer for every payment:
  // claim all stops instead of spending a rate-limit token per row (item 533 review).
  it("claim-all stops at claim_unavailable", async () => {
    const prepared: unknown[] = [];
    const { result } = await renderClaims(routes([], []));
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/stealth/claim/prepare": {
          status: 503,
          answer: (request) => {
            prepared.push(request);
            return {
              success: false,
              error: "Stealth claims are not available",
              error_category: "claim_unavailable",
            };
          },
        },
      }),
    );
    let outcome!: { claimed: number; failed: number; pending: number };
    await act(async () => {
      outcome = await result.current.claim.claimAll("private", { now: true });
    });
    expect(outcome).toEqual({ claimed: 0, failed: 1, pending: 0 });
    expect(prepared).toHaveLength(1);
  });

  // Xochi's daily free-claim limit (3 a UTC day) is the user's, not a payment's:
  // claim all stops at the first refusal, says "Try tomorrow." and leaves every
  // row claimable, retrying nothing.
  const FREE_CLAIMS_EXHAUSTED_BODY = {
    success: false,
    error: "Free claims for today are used.",
    error_category: "free_claims_exhausted",
    retryAfter: 1_798_416_000,
  };
  const stillClaimable = (claim: ReturnType<typeof useStealthClaim>) => {
    expect(claim.payments).toHaveLength(2);
    for (const payment of claim.payments) {
      expect(claim.requiresClaimCli(payment)).toBe(false);
      expect(claim.isAlreadyClaimed(payment)).toBe(false);
      expect(claim.claimBlock(payment)).toBeNull();
      expect(claim.settledPayments.has(payment)).toBe(false);
    }
  };

  it("claim-all stops at the daily free-claim limit on prepare and leaves the rows claimable", async () => {
    const prepared: unknown[] = [];
    const submit = vi.fn();
    const { result } = await renderClaims(routes([], []));
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/stealth/claim/prepare": {
          status: 429,
          answer: (request) => {
            prepared.push(request);
            return FREE_CLAIMS_EXHAUSTED_BODY;
          },
        },
        "/api/stealth/claim/submit": { answer: () => submit() },
      }),
    );
    let outcome!: { claimed: number; failed: number; pending: number };
    await act(async () => {
      outcome = await result.current.claim.claimAll("private", { now: true });
    });
    expect(outcome).toEqual({ claimed: 0, failed: 1, pending: 0 });
    expect(prepared).toHaveLength(1);
    expect(submit).not.toHaveBeenCalled();
    expect(result.current.claim.error).toBe(CLAIM_TRY_TOMORROW);
    expect(result.current.claim.claimAllProgress).toBeNull();
    stillClaimable(result.current.claim);
  });

  it("claim-all stops at the daily free-claim limit on submit, without resubmitting", async () => {
    const prepared: PrepareBody[] = [];
    const submitted: unknown[] = [];
    const fallback = routes(prepared, []);
    const { result } = await renderClaims(fallback);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("/api/stealth/claim/submit")) return fallback(input, init);
      submitted.push(JSON.parse(String(init?.body)));
      return Promise.resolve(
        new Response(JSON.stringify(FREE_CLAIMS_EXHAUSTED_BODY), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "3600" },
        }),
      );
    });
    let outcome!: { claimed: number; failed: number; pending: number };
    await act(async () => {
      outcome = await result.current.claim.claimAll("private", { now: true });
    });
    expect(outcome).toEqual({ claimed: 0, failed: 1, pending: 0 });
    expect(prepared).toHaveLength(1);
    expect(submitted).toHaveLength(1);
    expect(result.current.claim.error).toBe(CLAIM_TRY_TOMORROW);
    stillClaimable(result.current.claim);
  });

  it("claim-all: one request per payment, each to its own destination, never the multi form, spaced", async () => {
    const prepared: PrepareBody[] = [];
    const submitted: unknown[] = [];
    const { result } = await renderClaims(routes(prepared, submitted));
    const gaps: number[] = [];
    await act(async () => {
      const outcome = await result.current.claim.claimAll("private", {
        spacing: {
          random: () => 0,
          sleep: (ms) => {
            gaps.push(ms);
            return Promise.resolve();
          },
        },
      });
      expect(outcome).toEqual({ claimed: 2, failed: 0, pending: 0 });
    });
    expect(gaps).toEqual([CLAIM_SPACING_MIN_MS]);
    expect(prepared).toHaveLength(2);
    for (const body of prepared) {
      // The single form only: no `counterfactualAddresses` / `signatures` / proofs.
      // `fullBalance`: the live balance covers the payment (item 533).
      expect(Object.keys(body).sort()).toEqual([
        "chainId",
        "counterfactualAddress",
        "fullBalance",
        "recipientAddress",
      ]);
    }
    const destinations = prepared.map((p) => p.recipientAddress.toLowerCase());
    expect(new Set(destinations).size).toBe(2);
    expect(destinations.sort()).toEqual([privateOf(A), privateOf(B)].sort());
    for (const body of submitted as Record<string, unknown>[]) {
      expect(Object.keys(body).sort()).toEqual(["authorization", "signature", "userOpHash"]);
    }
    expect(result.current.claim.claimAllProgress).toBeNull();
  });

  it("remembers only explicit bulk sponsor refusals and skips that source on retry", async () => {
    const prepared: string[] = [];
    const submit = vi.fn();
    const fallback = routes([], []);
    const { result } = await renderClaims((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/stealth/claim/submit")) submit();
      if (!url.includes("/api/stealth/claim/prepare")) return fallback(input, init);
      const account = (JSON.parse(String(init?.body)) as PrepareBody).counterfactualAddress;
      prepared.push(account);
      const refused = account.toLowerCase() === A.stealthAddress.toLowerCase();
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: refused ? "No sponsored settlement" : "Try again",
            error_category: refused ? "no_claimable_settlement" : "claim_service_unavailable",
          }),
          {
            status: refused ? 404 : 503,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    });
    const paymentFor = (address: string) =>
      result.current.claim.payments.find(
        (payment) => payment.announcement.stealthAddress.toLowerCase() === address.toLowerCase(),
      )!;
    const batch = async () => {
      await act(async () => {
        await result.current.claim.claimAll("private", { now: true });
      });
    };
    await batch();
    expect(result.current.claim.requiresClaimCli(paymentFor(A.stealthAddress))).toBe(true);
    expect(result.current.claim.requiresClaimCli(paymentFor(B.stealthAddress))).toBe(false);
    await act(() => result.current.claim.scan());
    await batch();
    expect(prepared.map((account) => account.toLowerCase())).toEqual(
      [A.stealthAddress, B.stealthAddress, B.stealthAddress].map((account) =>
        account.toLowerCase(),
      ),
    );
    expect(submit).not.toHaveBeenCalled();
  });

  it("Claim all now: no gaps", async () => {
    const prepared: PrepareBody[] = [];
    const { result } = await renderClaims(routes(prepared, []));
    const sleep = vi.fn(() => Promise.resolve());
    await act(async () => {
      await result.current.claim.claimAll("private", { now: true, spacing: { sleep } });
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(prepared).toHaveLength(2);
  });

  it("a payment announced and not final is arriving, not claimable", async () => {
    const { result } = await renderClaims(routes([], []));
    expect(result.current.claim.arriving).toEqual([
      {
        id: `1:${ARRIVING.txHash}:2`,
        chainId: 1,
        token: TOKEN,
        amount: "1",
        status: "waiting",
        checkedAt: expect.any(Number),
      },
    ]);
    expect(result.current.claim.payments.map((p) => p.announcement.stealthAddress)).not.toContain(
      ARRIVING.stealthAddress,
    );
  });

  it("requires a fresh match and balance after a missing or failed announcement check", async () => {
    const { result } = await renderClaims(routes([], []));
    const first = result.current.claim.arriving[0]!;
    const refresh = async (rows: StealthAnnouncement[], status = 200) => {
      vi.stubGlobal(
        "fetch",
        apiStub({
          "/api/stealth/announcements?chainId=1&": {
            status,
            body: { success: true, announcements: rows, count: rows.length },
          },
          "/api/stealth/announcements": { body: { success: true, announcements: [], count: 0 } },
        }),
      );
      await act(() => result.current.claim.scan());
    };
    await refresh([], 503);
    expect(result.current.claim.arriving).toEqual([{ ...first, status: "failed" }]);
    await refresh([]);
    expect(result.current.claim.arriving).toEqual([{ ...first, status: "stale" }]);
    const legacy = { ...ARRIVING, pending: undefined };
    await refresh([legacy]);
    expect(result.current.claim.arriving[0]?.status).toBe("stale");
    expect(result.current.claim.payments).toHaveLength(0);
    const final = { ...ARRIVING, pending: false };
    await refresh([{ ...final, stealthAddress: A.stealthAddress }]);
    expect(result.current.claim.arriving[0]?.status).toBe("confirmed");
    expect(result.current.claim.payments).toHaveLength(0);
    await refresh([final]);
    const matched = result.current.claim.payments[0]!;
    expect(result.current.claim.arriving).toHaveLength(0);
    for (const action of ["claim", "send"] as const) {
      expect(result.current.claim.arrivalFor?.(matched, action)).toMatchObject({
        id: first.id,
        status: "ready",
        amount: "1",
      });
    }
    const previousLookup = result.current.claim.arrivalFor;
    await refresh([ARRIVING]);
    expect(previousLookup?.(matched, "claim")).toBeUndefined();
    expect(result.current.claim.payments).toHaveLength(0);
    expect(result.current.claim.arriving[0]?.status).toBe("waiting");
    expect(matched.stealthPrivKey.every((byte) => byte === 0)).toBe(true);
  });

  it("lists funds at the user's own P'' as held", async () => {
    const { result } = await renderClaims(routes([], []));
    // The harness answers every balanceOf with 1, so both P'' read as funded.
    expect(result.current.claim.held.map((h) => h.address).sort()).toEqual(
      [privateOf(A), privateOf(B)].sort(),
    );
  });
});
