// @vitest-environment jsdom

import { StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider, type Config } from "wagmi";
import { connect, disconnect, switchChain } from "wagmi/actions";
import { base } from "wagmi/chains";
import {
  bytesToHex,
  encodeFunctionData,
  getAddress,
  parseAbi,
  recoverAddress,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAddress } from "viem/accounts";
import {
  computeMetaAddressFromKeys,
  computeStealthAddress,
  computeUserOpHash,
  deriveStealthKeys,
  deriveStealthOwner,
  signUserOpHash,
  STEALTH_DERIVE_MESSAGE,
  ENTRYPOINT_V08_ADDRESS,
  type StealthAnnouncement,
  type UserOperationV08,
} from "@xochi/signer";
import { SIMPLE_ACCOUNT_FACTORY, trustedStealthChains } from "@xochi/client";
import { STORAGE_KEYS } from "../constants.js";
import { hasStealthClaim } from "../lib/stealthClaimMarks.js";
import { readStealthSettled, SETTLED_CONFIRMATIONS } from "../lib/stealthSettled.js";
import { clearWalletSession } from "../lib/walletSession.js";
import {
  apiStub,
  harnessChain,
  harnessReceipts,
  harnessTokenBalance,
  makeTestConfig,
  signAsTestAccount,
  TEST_ACCOUNT,
  TEST_ACCOUNT_B as WALLET_B,
  type FetchStub,
} from "../pages/trade/harness.js";
import { StealthProvider, useStealth } from "./useStealth.js";
import { useStealthClaim, type ClaimResult } from "./useStealthClaim.js";

vi.mock("@xochi/signer", { spy: true });

const TOKEN = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" as const;
// The existing harness's factory eth_call returns the zero address, and its
// token balance is configurable. Only that existing RPC boundary is simulated;
// discovery, owner derivation, verification, hashing and signing remain real.
function payoutFor(account: string, ephemeralSeed: Hex, txHash: Hex) {
  const accountKeys = deriveStealthKeys(signAsTestAccount(STEALTH_DERIVE_MESSAGE, { account }));
  const settlement = computeStealthAddress(
    computeMetaAddressFromKeys(accountKeys, 1),
    ephemeralSeed,
  );
  const announcement: StealthAnnouncement = {
    schemeId: 1,
    stealthAddress: zeroAddress,
    caller: TEST_ACCOUNT,
    ephemeralPubKey: settlement.ephemeralPubKey,
    metadata: `0x${settlement.viewTag.toString(16).padStart(2, "0")}${TOKEN.slice(2)}a9059cbb${"1".padStart(64, "0")}${SIMPLE_ACCOUNT_FACTORY.slice(2)}${"0".repeat(64)}`,
    blockNumber: 10,
    txHash,
    logIndex: 0,
  };
  const { stealthPrivKey } = deriveStealthOwner(
    announcement,
    accountKeys.spendingKey,
    accountKeys.viewingKey,
  );
  return { announcement, owner: privateKeyToAddress(bytesToHex(stealthPrivKey)) };
}
const { announcement, owner } = payoutFor(
  TEST_ACCOUNT,
  `0x${"01".repeat(32)}`,
  `0x${"12".repeat(32)}`,
);
const payoutB = payoutFor(WALLET_B, `0x${"02".repeat(32)}`, `0x${"13".repeat(32)}`);
const abi = parseAbi([
  "function execute(address dest, uint256 value, bytes func)",
  "function transfer(address to, uint256 amount)",
  "function createAccount(address owner, uint256 salt)",
]);

function preparedClaim(recipient: Hex, amount = 1n, chainId = 1) {
  const payoutOwner = recipient.toLowerCase() === WALLET_B.toLowerCase() ? payoutB.owner : owner;
  const userOperation: UserOperationV08 = {
    sender: zeroAddress,
    nonce: "0x0",
    factory: SIMPLE_ACCOUNT_FACTORY,
    factoryData: encodeFunctionData({
      abi,
      functionName: "createAccount",
      args: [payoutOwner, 0n],
    }),
    callData: encodeFunctionData({
      abi,
      functionName: "execute",
      args: [
        TOKEN,
        0n,
        encodeFunctionData({ abi, functionName: "transfer", args: [recipient, amount] }),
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
    paymasterData: "0x01000000678122b100000000000000000000aaaaabbbbccccc",
    signature: "0x",
  };
  return {
    userOperation,
    userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, chainId),
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    chainId,
    stealthAddress: payoutOwner,
    counterfactualAddress: zeroAddress,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function setSession(wallet: string): void {
  sessionStorage.setItem(
    STORAGE_KEYS.walletSession,
    JSON.stringify({ token: `session-${wallet}`, wallet: wallet.toLowerCase() }),
  );
}

function switchWallet(config: Config): void {
  setSession(WALLET_B);
  config.setState((state) => {
    const connection = state.current && state.connections.get(state.current);
    if (!connection || !state.current) throw new Error("Harness wallet is not connected");
    return {
      ...state,
      connections: new Map(state.connections).set(state.current, {
        ...connection,
        accounts: [WALLET_B],
      }),
    };
  });
}

async function renderClaims(fetch: FetchStub, { unlock = true }: { unlock?: boolean } = {}) {
  vi.stubGlobal("fetch", fetch);
  setSession(TEST_ACCOUNT);
  const config = makeTestConfig(1n);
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
  const hook = renderHook(() => ({ claim: useStealthClaim(), stealth: useStealth() }), { wrapper });
  await waitFor(() => expect(config.state.status).toBe("connected"));
  if (unlock) {
    await act(async () => {
      expect(await hook.result.current.stealth.initializeKeys()).toBe(true);
    });
  }
  return { ...hook, config };
}

function claimRoutes(submitted: unknown[] = [], prepared: unknown[] = []) {
  return apiStub({
    "/api/stealth/announcements": {
      body: {
        success: true,
        announcements: [announcement, payoutB.announcement],
        count: 2,
      },
    },
    "/api/stealth/claim/prepare": {
      answer: (request) => {
        prepared.push(request);
        if (
          !request ||
          typeof request !== "object" ||
          !("recipientAddress" in request) ||
          typeof request.recipientAddress !== "string"
        ) {
          throw new Error("Harness prepare requires a recipient");
        }
        const chainId =
          "chainId" in request && typeof request.chainId === "number" ? request.chainId : 1;
        return preparedClaim(request.recipientAddress as Hex, 1n, chainId);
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

afterEach(() => {
  cleanup();
  harnessReceipts.clear();
  harnessChain.head = 1n;
  harnessTokenBalance.override = undefined;
  localStorage.clear();
  clearWalletSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("plain claim pre-checks and permanent refusals (item 533)", () => {
  /** Announcements and a prepare that counts its calls and answers `prepare`. */
  function routes(
    announcements: StealthAnnouncement[],
    prepareRequests: unknown[],
    prepare?: { status: number; body: unknown },
  ) {
    return apiStub({
      "/api/stealth/announcements": {
        body: { success: true, announcements, count: announcements.length },
      },
      "/api/stealth/claim/prepare": {
        ...(prepare ? { status: prepare.status } : {}),
        answer: (request) => {
          prepareRequests.push(request);
          if (prepare) return prepare.body;
          return preparedClaim(TEST_ACCOUNT, 1n, 1);
        },
      },
      "/api/stealth/claim/submit": {
        answer: () => ({ txHash: `0x${"34".repeat(32)}`, opHash: `0x${"56".repeat(32)}` }),
      },
    });
  }

  it("refuses before prepare when the live balance no longer covers the announced amount", async () => {
    const prepareRequests: unknown[] = [];
    const { result } = await renderClaims(routes([announcement], prepareRequests));
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    expect(payment).toBeDefined();

    harnessTokenBalance.override = 0n;
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({
      success: false,
      error: "The live balance cannot cover the verified payout.",
    });
    expect(prepareRequests).toEqual([]);

    // Back to the announced amount: the same row claims.
    harnessTokenBalance.override = undefined;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: true });
    expect(prepareRequests).toHaveLength(1);
  });

  it("refuses before prepare when two payments share the account", async () => {
    const second = payoutFor(TEST_ACCOUNT, `0x${"03".repeat(32)}`, `0x${"14".repeat(32)}`);
    const prepareRequests: unknown[] = [];
    const { result } = await renderClaims(
      routes([announcement, second.announcement], prepareRequests),
    );
    await act(() => result.current.claim.scan());
    const onMainnet = result.current.claim.payments.filter((row) => row.chainId === 1);
    expect(onMainnet).toHaveLength(2);

    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(onMainnet[0], TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({
      success: false,
      error: "The service cannot distinguish payments at this Stealth account.",
    });
    expect(prepareRequests).toEqual([]);
  });

  it.each([
    { category: "no_claimable_settlement", status: 404, block: "record_missing" },
    { category: "claim_unsupported", status: 422, block: "cant_claim" },
    { category: "claim_record_invalid", status: 409, block: "cant_claim" },
    { category: "not_claimable", status: 409, block: "cant_claim" },
  ])(
    "keeps $category as the row's reason, off the banner, and never prepares it again",
    async ({ category, status, block }) => {
      const prepareRequests: unknown[] = [];
      const { result } = await renderClaims(
        routes([announcement], prepareRequests, {
          status,
          body: { success: false, error: "Server prose.", error_category: category },
        }),
      );
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
      expect(result.current.claim.claimBlock(payment)).toBeNull();

      let outcome!: ClaimResult;
      await act(async () => {
        outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
      });
      expect(outcome).toMatchObject({ success: false, errorCategory: "claim_cli_required" });
      expect(result.current.claim.error).toBeNull();
      expect(result.current.claim.claimBlock(payment)).toBe(block);
      expect(result.current.claim.requiresClaimCli(payment)).toBe(true);

      // A rescan keeps it for the source; claim-all skips it (the same
      // announcement on other chains is another source, and is tried).
      await act(() => result.current.claim.scan());
      const again = result.current.claim.payments.find((row) => row.chainId === 1)!;
      expect(result.current.claim.claimBlock(again)).toBe(block);
      await act(async () => {
        await result.current.claim.claimAll("private", { now: true });
      });
      const onMainnet = prepareRequests.filter(
        (request) =>
          typeof request === "object" &&
          request !== null &&
          "chainId" in request &&
          request.chainId === 1,
      );
      expect(onMainnet).toHaveLength(1);
    },
  );

  it("keeps a retryable refusal on the banner and claimable", async () => {
    const prepareRequests: unknown[] = [];
    const { result } = await renderClaims(
      routes([announcement], prepareRequests, {
        status: 503,
        body: {
          success: false,
          error: "Claims are temporarily unavailable. Please try again shortly.",
          error_category: "claim_service_unavailable",
        },
      }),
    );
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    await act(async () => {
      await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(result.current.claim.claimBlock(payment)).toBeNull();
    expect(result.current.claim.requiresClaimCli(payment)).toBe(false);
    expect(result.current.claim.error).toBe(
      "Claims are temporarily unavailable. Please try again shortly.",
    );
  });
});

describe("stealth claim authority", () => {
  // Riddler refuses the server-signed /xochi/claim off 8453 and 1 (410
  // server_sign_chain_refused). A claim on any other chain, Arbitrum One first,
  // must be prepared, signed here and submitted, and reach no other claim path.
  it("claims an Arbitrum One payment through prepare and submit only", async () => {
    const urls: string[] = [];
    const prepared: unknown[] = [];
    const submitted: unknown[] = [];
    const rest = claimRoutes(submitted, prepared);
    const fetch: FetchStub = (input, init) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return rest(input, init);
    };
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 42161)!;
    expect(payment).toBeDefined();
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: true });
    expect(prepared).toEqual([expect.objectContaining({ chainId: 42161 })]);
    expect(submitted).toHaveLength(1);
    const claimPaths = urls
      .map((url) => new URL(url, "https://widget.test").pathname)
      .filter((path) => /\/claim(?:\/|$)/.test(path));
    expect(claimPaths).toEqual(["/api/stealth/claim/prepare", "/api/stealth/claim/submit"]);
    expect(urls.filter((url) => /\/xochi\/claim/.test(url))).toEqual([]);
  });

  it("still discovers, independently verifies and signs an authorized payment", async () => {
    const submitted: { userOpHash: Hex; signature: Hex }[] = [];
    const { result } = await renderClaims(claimRoutes(submitted));
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    expect(payment).toBeDefined();
    expect(result.current.claim.claimedTo.size).toBe(0);
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: true });
    expect(submitted).toHaveLength(1);
    // Cash out reads this to warn that cashing out links the claim to the wallet.
    expect([...result.current.claim.claimedTo]).toEqual([TEST_ACCOUNT.toLowerCase()]);
    // And it outlives the tab: only a salted hash of the destination is stored.
    expect(hasStealthClaim(TEST_ACCOUNT)).toBe(true);
    const stored = window.localStorage.getItem(STORAGE_KEYS.stealthClaimMarks) ?? "";
    expect(stored).not.toContain(payment.announcement.stealthAddress.slice(2).toLowerCase());
    expect(stored.toLowerCase()).not.toContain(TEST_ACCOUNT.slice(2).toLowerCase());
    expect(
      await recoverAddress({ hash: submitted[0].userOpHash, signature: submitted[0].signature }),
    ).toBe(owner);
  });

  // The Worker's answer (worker-lib CLAIM_FAILURE_STATUS) is what the widget gets;
  // Riddler's own shape (SPEC §3.2) is accepted in case a Worker passes it through.
  it.each([
    {
      shape: "the Worker's 409 already_claimed",
      status: 409,
      body: {
        success: false,
        error:
          "This payment has already been claimed. Any balance still at this address is not part of this payment and can't be claimed here.",
        error_category: "already_claimed",
      },
    },
    {
      shape: "Riddler's 400 details.reason",
      status: 400,
      body: {
        error: "Server copy may change independently of this contract.",
        error_category: "bad_request",
        details: { reason: "already_claimed" },
      },
    },
  ])("reconciles $shape by source without a retryable error", async ({ status, body }) => {
    const prepareRequests: unknown[] = [];
    const fetch = apiStub({
      "/api/stealth/announcements": {
        body: { success: true, announcements: [announcement], count: 1 },
      },
      "/api/stealth/claim/prepare": {
        status,
        answer: (request) => {
          prepareRequests.push(request);
          return body;
        },
      },
    });
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;

    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });

    expect(outcome).toMatchObject({
      success: false,
      error: "Already claimed",
      errorCategory: "claim_already_claimed",
    });
    expect(result.current.claim.error).toBeNull();
    expect(result.current.claim.reconciliationRevision).toBe(1);
    expect(result.current.claim.isAlreadyClaimed(payment)).toBe(true);
    expect(
      result.current.claim.isAlreadyClaimed({
        ...payment,
        announcement: { ...payment.announcement },
      }),
    ).toBe(true);

    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ errorCategory: "claim_already_claimed" });
    expect(prepareRequests).toHaveLength(1);

    // Remembered by address, not skipped: the next scan still reads the balance. Here
    // it holds the full announced amount, which disproves the mark (a reused address
    // got another payment), so the mark is cleared and the row is listed again.
    expect(localStorage.getItem(STORAGE_KEYS.stealthSettled)).toMatch(/"ids":\["0x[0-9a-f]{64}"\]/);
    await act(() => result.current.claim.scan());
    expect(readStealthSettled().size).toBe(0);
    expect(result.current.claim.payments.some((row) => row.chainId === 1)).toBe(true);
    expect(prepareRequests).toHaveLength(1);
  });

  it("unlocks locked keys with one signature, then scans", async () => {
    const walletRequests: string[] = [];
    const routes = claimRoutes();
    const { result } = await renderClaims(
      (input, init) => {
        const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        if (body && typeof body === "object" && "method" in body && body.method === "eth_sign")
          walletRequests.push("eth_sign");
        return routes(input, init);
      },
      { unlock: false },
    );
    expect(result.current.claim.keysReady).toBe(false);

    await act(() => result.current.claim.scan());

    await waitFor(() => expect(result.current.claim.hasScanned).toBe(true));
    expect(walletRequests).toEqual(["eth_sign"]);
    expect(result.current.claim.keysReady).toBe(true);
    expect(result.current.claim.error).toBeNull();
    expect(result.current.claim.payments.some((row) => row.chainId === 1)).toBe(true);
  });

  it("keeps scanned payments claimable across a network switch", async () => {
    const submitted: unknown[] = [];
    const { result, config } = await renderClaims(claimRoutes(submitted));
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;

    await act(() => switchChain(config, { chainId: base.id }));

    expect(result.current.claim.payments).toContain(payment);
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: true });
    expect(submitted).toHaveLength(1);
  });

  it.each([
    "switch",
    "disconnect",
    "lock",
    "session",
    "reconnect",
    "replace keys",
    "unmount",
  ] as const)("revokes retained payments and old callbacks on %s", async (change) => {
    const prepared: unknown[] = [];
    const { result, config, unmount } = await renderClaims(claimRoutes([], prepared));
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    const oldClaim = result.current.claim.claim;
    await act(async () => {
      if (change === "switch") switchWallet(config);
      else if (change === "disconnect") await disconnect(config);
      else if (change === "lock") result.current.stealth.reset();
      else if (change === "reconnect") {
        config.setState((state) => ({ ...state, status: "reconnecting" }));
        config.setState((state) => ({ ...state, status: "connected" }));
      } else if (change === "replace keys") {
        expect(await result.current.stealth.initializeKeys()).toBe(true);
      } else if (change === "unmount") unmount();
      else {
        clearWalletSession();
        // Reusing the exact token cannot revive the pre-logout authority.
        setSession(TEST_ACCOUNT);
      }
      // Check in the same turn, before a React effect can protect the old callback.
      expect(await oldClaim(payment, WALLET_B)).toMatchObject({
        errorCategory: "claim_authority_revoked",
      });
    });
    if (change !== "unmount") expect(result.current.claim.payments).toEqual([]);
    expect(payment.stealthPrivKey?.every((byte) => byte === 0)).toBe(true);
    expect(prepared).toEqual([]);
  });

  it.each(["disconnect", "lock", "session", "reconnect", "replace keys", "unmount"] as const)(
    "refuses a prepared operation after %s while prepare was pending",
    async (change) => {
      const submitted: unknown[] = [];
      const delayed = Promise.withResolvers<Response>();
      let preparing = false;
      const rest = claimRoutes(submitted);
      const fetch: FetchStub = (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/stealth/claim/prepare")) {
          preparing = true;
          return delayed.promise;
        }
        return rest(input, init);
      };
      const { result, config, unmount } = await renderClaims(fetch);
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
      let pending!: Promise<ClaimResult>;
      act(() => {
        pending = result.current.claim.claim(payment, TEST_ACCOUNT);
      });
      await waitFor(() => expect(preparing).toBe(true));
      await act(async () => {
        if (change === "disconnect") await disconnect(config);
        else if (change === "lock") result.current.stealth.reset();
        else if (change === "reconnect") {
          config.setState((state) => ({ ...state, status: "reconnecting" }));
          config.setState((state) => ({ ...state, status: "connected" }));
        } else if (change === "replace keys") {
          expect(await result.current.stealth.initializeKeys()).toBe(true);
        } else if (change === "unmount") unmount();
        else clearWalletSession();
        delayed.resolve(json(preparedClaim(TEST_ACCOUNT)));
        expect(await pending).toMatchObject({ errorCategory: "claim_authority_revoked" });
      });
      expect(submitted).toEqual([]);
      expect(payment.stealthPrivKey?.every((byte) => byte === 0)).toBe(true);
      if (change !== "unmount") {
        expect(result.current.claim.payments).toEqual([]);
        expect(result.current.claim.isClaiming).toBe(false);
      }
    },
  );

  it("discards deferred prepare authority without clobbering a newer wallet's successful claim", async () => {
    const submitted: unknown[] = [];
    const delayed = Promise.withResolvers<Response>();
    let waiting = false;
    const rest = claimRoutes(submitted);
    const fetch: FetchStub = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/stealth/claim/prepare") && !waiting) {
        waiting = true;
        return delayed.promise;
      }
      return rest(input, init);
    };
    const { result, config } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    let oldClaim!: Promise<ClaimResult>;
    act(() => {
      oldClaim = result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    await waitFor(() => expect(waiting).toBe(true));
    act(() => switchWallet(config));
    await act(async () => {
      expect(await result.current.stealth.initializeKeys()).toBe(true);
    });
    await act(() => result.current.claim.scan());
    const currentPayment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    let currentOutcome!: ClaimResult;
    await act(async () => {
      currentOutcome = await result.current.claim.claim(currentPayment, WALLET_B);
    });
    expect(currentOutcome).toMatchObject({ success: true });
    await act(async () => {
      delayed.resolve(json(preparedClaim(TEST_ACCOUNT)));
      expect(await oldClaim).toMatchObject({ errorCategory: "claim_authority_revoked" });
    });
    expect(submitted).toHaveLength(1);
    expect(result.current.claim.error).toBeNull();
    expect(result.current.claim.isClaiming).toBe(false);
  });

  it.each(["lock", "reconnect", "session", "replace keys", "unmount"] as const)(
    "preserves an already-submitted pending outcome after %s without restoring old UI authority",
    async (change) => {
      const delayed = Promise.withResolvers<Response>();
      const submitted: unknown[] = [];
      const rest = claimRoutes();
      const fetch: FetchStub = (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/stealth/claim/submit")) {
          submitted.push(JSON.parse(String(init?.body)));
          return delayed.promise;
        }
        return rest(input, init);
      };
      const { result, config, unmount } = await renderClaims(fetch);
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
      let pending!: Promise<ClaimResult>;
      act(() => {
        pending = result.current.claim.claim(payment, TEST_ACCOUNT);
      });
      await waitFor(() => expect(submitted).toHaveLength(1));
      await act(async () => {
        if (change === "lock") result.current.stealth.reset();
        else if (change === "reconnect") {
          config.setState((state) => ({ ...state, status: "reconnecting" }));
          config.setState((state) => ({ ...state, status: "connected" }));
        } else if (change === "replace keys") {
          expect(await result.current.stealth.initializeKeys()).toBe(true);
        } else if (change === "unmount") unmount();
        else {
          clearWalletSession();
          setSession(TEST_ACCOUNT);
        }
        delayed.resolve(
          json(
            {
              success: false,
              error: "Operation accepted",
              error_category: "claim_pending",
              opHash: preparedClaim(TEST_ACCOUNT).userOpHash,
              retryAfter: 300,
            },
            503,
          ),
        );
        expect(await pending).toMatchObject({ pending: true, errorCategory: "claim_pending" });
      });
      expect(submitted).toHaveLength(1);
      expect(payment.stealthPrivKey?.every((byte) => byte === 0)).toBe(true);
      if (change !== "unmount") {
        expect(result.current.claim.payments).toEqual([]);
        expect(result.current.claim.isClaiming).toBe(false);
        expect(result.current.claim.isConfirming).toBe(false);
        expect(result.current.claim.error).toBeNull();
      }
    },
  );

  it.each(["switch", "reconnect", "replace keys", "session"] as const)(
    "keeps a new scan busy when a scan revoked by %s finishes",
    async (change) => {
      const responses: PromiseWithResolvers<Response>[] = [];
      const rest = claimRoutes();
      const fetch: FetchStub = (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/stealth/announcements")) {
          const response = Promise.withResolvers<Response>();
          responses.push(response);
          return response.promise;
        }
        return rest(input, init);
      };
      const { result, config } = await renderClaims(fetch);
      let oldScan!: Promise<void>;
      act(() => {
        oldScan = result.current.claim.scan();
      });
      const perScan = trustedStealthChains().length;
      await waitFor(() => expect(responses).toHaveLength(perScan));
      if (change === "switch") act(() => switchWallet(config));
      else if (change === "reconnect") {
        act(() => {
          config.setState((state) => ({ ...state, status: "reconnecting" }));
          config.setState((state) => ({ ...state, status: "connected" }));
        });
      } else if (change === "session") {
        act(() => {
          clearWalletSession();
          setSession(TEST_ACCOUNT);
        });
      }
      if (change !== "session") {
        await act(async () => {
          expect(await result.current.stealth.initializeKeys()).toBe(true);
        });
      }
      let currentScan!: Promise<void>;
      act(() => {
        currentScan = result.current.claim.scan();
      });
      await waitFor(() => expect(responses).toHaveLength(2 * perScan));
      await act(async () => {
        responses[0].resolve(json({ success: true, announcements: [announcement], count: 1 }));
        responses[1].resolve(json({ error: "Old wallet scan failed" }, 503));
        for (const response of responses.slice(2, perScan))
          response.resolve(json({ success: true, announcements: [], count: 0 }));
        await oldScan;
      });
      expect(result.current.claim.payments).toEqual([]);
      expect(result.current.claim.isScanning).toBe(true);
      expect(result.current.claim.error).toBeNull();
      await act(async () => {
        for (const response of responses.slice(perScan))
          response.resolve(json({ success: true, announcements: [], count: 0 }));
        await currentScan;
      });
      expect(result.current.claim.isScanning).toBe(false);
      expect(result.current.claim.hasScanned).toBe(true);
    },
  );
});

describe("reviewed Stealth funds payout", () => {
  async function reviewPayment(fetch = claimRoutes()) {
    const hook = await renderClaims(fetch);
    const { result } = hook;
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    expect(payment).toBeDefined();
    const prepared = await result.current.claim.preparePayout(payment, TEST_ACCOUNT);
    if (!prepared.success) throw new Error(prepared.error);
    return { ...hook, payment, review: prepared.data };
  }

  it("reviews the exact sponsored payout before signing once, even on duplicate confirm", async () => {
    const submitted: unknown[] = [];
    const prepared: unknown[] = [];
    const { result, payment, review } = await reviewPayment(claimRoutes(submitted, prepared));
    expect(review).toMatchObject({
      destination: TEST_ACCOUNT,
      chainId: 1,
      token: getAddress(TOKEN),
      amount: 1n,
      fee: 0n,
    });
    expect(prepared).toEqual([
      {
        counterfactualAddress: announcement.stealthAddress,
        recipientAddress: TEST_ACCOUNT,
        chainId: 1,
      },
    ]);
    expect(signUserOpHash).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
    expect(hasStealthClaim(TEST_ACCOUNT)).toBe(false);

    await act(async () => {
      const confirm = () => result.current.claim.confirmPayout(review, payment, TEST_ACCOUNT);
      const [first, retry] = await Promise.all([confirm(), confirm()]);
      expect(first.success).toBe(true);
      expect(retry.success).toBe(false);
    });
    expect(signUserOpHash).toHaveBeenCalledTimes(1);
    expect(submitted).toEqual([
      expect.objectContaining({
        userOpHash: preparedClaim(TEST_ACCOUNT).userOpHash,
      }),
    ]);
    expect(result.current.claim.settledPayments.has(payment)).toBe(true);
    expect((await result.current.claim.preparePayout(payment, TEST_ACCOUNT)).success).toBe(false);
    expect(prepared).toHaveLength(1);
  });

  it.each(["wallet", "session", "recipient", "chain", "source", "expired"] as const)(
    "requires a new review after %s changes",
    async (change) => {
      const submitted: unknown[] = [];
      const { result, config, payment, review } = await reviewPayment(claimRoutes(submitted));
      const confirm = result.current.claim.confirmPayout;
      await act(async () => {
        if (change === "wallet") switchWallet(config);
        if (change === "session") {
          clearWalletSession();
          setSession(TEST_ACCOUNT);
        }
        if (change === "chain") {
          await switchChain(config, { chainId: base.id });
          await switchChain(config, { chainId: 1 });
        }
        if (change === "expired") vi.spyOn(Date, "now").mockReturnValueOnce(review.expiresAt);
        const attemptedSource = change === "source" ? { ...payment } : payment;
        const attemptedRecipient = change === "recipient" ? WALLET_B : TEST_ACCOUNT;
        expect((await confirm(review, attemptedSource, attemptedRecipient)).success).toBe(false);
      });
      expect(signUserOpHash).not.toHaveBeenCalled();
      expect(submitted).toHaveLength(0);
      expect(result.current.claim.claimedTo.size).toBe(0);
    },
  );

  it.each([
    ["destination", () => preparedClaim("0x1111111111111111111111111111111111111111")],
    ["amount", () => preparedClaim(TEST_ACCOUNT, 2n)],
    ["chain", () => ({ ...preparedClaim(TEST_ACCOUNT), chainId: base.id })],
    ["hash", () => ({ ...preparedClaim(TEST_ACCOUNT), userOpHash: `0x${"99".repeat(32)}` })],
  ] as const)("rejects a tampered %s without signing or creating activity", async (_, tamper) => {
    const submitted: unknown[] = [];
    const rest = claimRoutes(submitted);
    const { result } = await renderClaims((input, init) =>
      String(input).includes("/api/stealth/claim/prepare")
        ? Promise.resolve(json(tamper()))
        : rest(input, init),
    );
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    expect(await result.current.claim.preparePayout(payment, TEST_ACCOUNT)).toMatchObject({
      success: false,
      errorCategory: "claim_op_unverified",
    });
    expect(result.current.claim.settledPayments.size).toBe(0);
    expect(result.current.claim.claimedTo.size).toBe(0);
    expect(hasStealthClaim(TEST_ACCOUNT)).toBe(false);
    expect(signUserOpHash).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  it("polls a pending payout with the identical signed body and never re-prepares", async () => {
    const submitted: unknown[] = [];
    const prepared: unknown[] = [];
    const rest = claimRoutes([], prepared);
    const { result, payment, review } = await reviewPayment((input, init) => {
      if (!String(input).includes("/api/stealth/claim/submit")) return rest(input, init);
      submitted.push(JSON.parse(String(init?.body)));
      return Promise.resolve(
        submitted.length === 1
          ? json(
              {
                error: "Operation accepted",
                error_category: "claim_pending",
                opHash: preparedClaim(TEST_ACCOUNT).userOpHash,
                retryAfter: 6,
              },
              503,
            )
          : json({
              txHash: `0x${"34".repeat(32)}`,
              opHash: preparedClaim(TEST_ACCOUNT).userOpHash,
            }),
      );
    });
    // Fake only the sleep used by submit polling. The harness RPC and fetch
    // promises run normally during the confirm balance check.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let outcome!: Promise<ClaimResult>;
    await act(async () => {
      outcome = result.current.claim.confirmPayout(review, payment, TEST_ACCOUNT);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.claim.isConfirming).toBe(true);
    expect(submitted).toHaveLength(1);
    expect((await result.current.claim.preparePayout(payment, TEST_ACCOUNT)).success).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
      expect((await outcome).success).toBe(true);
    });
    expect(submitted).toHaveLength(2);
    expect(submitted[0]).toEqual(submitted[1]);
    expect(prepared).toHaveLength(1);
    expect(signUserOpHash).toHaveBeenCalledTimes(1);
  });
});

describe("settled marks from a claim", () => {
  const CLAIM_TX = `0x${"34".repeat(32)}`;

  function submitAnswering(answer: () => Response) {
    const rest = claimRoutes();
    const submits: unknown[] = [];
    const fetch: FetchStub = (input, init) => {
      if (!String(input).includes("/api/stealth/claim/submit")) return rest(input, init);
      submits.push(init?.body);
      return Promise.resolve(answer());
    };
    return { fetch, submits };
  }

  it("writes the announcement mark once the claim is final, and the next scan skips it", async () => {
    harnessReceipts.set(CLAIM_TX, "success");
    harnessChain.head = SETTLED_CONFIRMATIONS;
    const { fetch } = submitAnswering(() =>
      json({ txHash: CLAIM_TX, opHash: preparedClaim(TEST_ACCOUNT).userOpHash }),
    );
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;

    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome.success).toBe(true);
    await waitFor(() => expect(readStealthSettled().size).toBe(1));

    await act(() => result.current.claim.scan());
    // The harness serves the same announcement on every chain; only chain 1's was claimed.
    expect(result.current.claim.payments.map((row) => row.chainId)).not.toContain(1);
    expect(result.current.claim.payments.length).toBeGreaterThan(0);
  });

  it("writes nothing while the claim is shallower than the confirmation depth", async () => {
    harnessReceipts.set(CLAIM_TX, "success");
    const { fetch } = submitAnswering(() =>
      json({ txHash: CLAIM_TX, opHash: preparedClaim(TEST_ACCOUNT).userOpHash }),
    );
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    await act(async () => {
      expect((await result.current.claim.claim(payment, TEST_ACCOUNT)).success).toBe(true);
    });
    // Head 1, receipt in block 1: one confirmation of twelve.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readStealthSettled().size).toBe(0);
  });

  it.each([
    {
      outcome: "failed",
      answer: () => json({ error: "Invalid signature", error_category: "bad_request" }, 400),
    },
    {
      outcome: "refused before broadcast (422)",
      answer: () => json({ error: "Refused", error_category: "claim_op_refused" }, 422),
    },
    {
      outcome: "expired (410)",
      answer: () => json({ error: "Expired", error_category: "claim_expired" }, 410),
    },
  ])("writes no mark when the submit is $outcome", async ({ answer }) => {
    harnessChain.head = SETTLED_CONFIRMATIONS;
    const { fetch, submits } = submitAnswering(answer);
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;

    await act(async () => {
      expect((await result.current.claim.claim(payment, TEST_ACCOUNT)).success).toBe(false);
    });
    expect(submits.length).toBeGreaterThan(0);
    expect(readStealthSettled().size).toBe(0);
  });

  it("writes no mark when the claim stays pending until its window closes", async () => {
    harnessChain.head = SETTLED_CONFIRMATIONS;
    const { fetch, submits } = submitAnswering(() =>
      json(
        {
          error: "Operation accepted",
          error_category: "claim_pending",
          opHash: preparedClaim(TEST_ACCOUNT).userOpHash,
          retryAfter: 6,
        },
        503,
      ),
    );
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let outcome!: Promise<ClaimResult>;
    await act(async () => {
      outcome = result.current.claim.claim(payment, TEST_ACCOUNT);
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    });
    expect(await outcome).toMatchObject({ success: false, pending: true });
    expect(submits.length).toBeGreaterThan(1);
    expect(readStealthSettled().size).toBe(0);
  });
});
