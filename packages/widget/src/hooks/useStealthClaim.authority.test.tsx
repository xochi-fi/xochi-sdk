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
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiParameters,
  getAddress,
  isHex,
  keccak256,
  parseAbi,
  recoverAddress,
  toBytes,
  zeroAddress,
  type Hex,
} from "viem";
import { entryPoint08Abi } from "viem/account-abstraction";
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
import * as history from "../lib/stealthHistory.js";
import { fillKey } from "../lib/claimReceipts.js";
import {
  announcementMarkId,
  markStealthSettled,
  readStealthSettled,
  SETTLED_CONFIRMATIONS,
} from "../lib/stealthSettled.js";
import { clearWalletSession } from "../lib/walletSession.js";
import {
  apiStub,
  harnessChain,
  harnessReceipts,
  harnessReceiptLogs,
  harnessTokenBalance,
  makeTestConfig,
  signAsTestAccount,
  TEST_ACCOUNT,
  TEST_ACCOUNT_B as WALLET_B,
  type FetchStub,
} from "../pages/trade/harness.js";
import { StealthProvider, useStealth } from "./useStealth.js";
import {
  CLAIM_BALANCE_SHORT,
  CLAIM_BALANCE_UNREAD,
  SWEEP_TRY_AGAIN,
  useStealthClaim,
  type ClaimResult,
  type SweepResult,
} from "./useStealthClaim.js";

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

const batchAbi = parseAbi([
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);

/** A sponsored `action: "sweep"` op moving `amount` of TOKEN to `recipient`, and its `sweep`. */
function preparedSweep(recipient: Hex, amount: bigint, opts: { served?: bigint } = {}) {
  const userOperation = {
    sender: zeroAddress,
    nonce: "0x1",
    callData: encodeFunctionData({
      abi: batchAbi,
      functionName: "executeBatch",
      args: [
        [
          {
            target: TOKEN,
            value: 0n,
            data: encodeFunctionData({ abi, functionName: "transfer", args: [recipient, amount] }),
          },
        ],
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
  } as UserOperationV08;
  return {
    userOperation,
    userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 1),
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    chainId: 1,
    counterfactualAddress: zeroAddress,
    action: "sweep",
    sweep: {
      calls: [{ token: TOKEN, amount: (opts.served ?? amount).toString() }],
      valueUsd: "7.00",
    },
  };
}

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
    // Riddler serves it on every transfer (item 533); a full-balance claim requires it.
    payoutAmount: amount.toString(),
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
  harnessReceiptLogs.clear();
  harnessChain.head = 1n;
  harnessTokenBalance.override = undefined;
  localStorage.clear();
  clearWalletSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("full-balance claims (item 533)", () => {
  /** A prepare that answers an op paying `pay` (default: the request's own reading). */
  function routes(
    prepareRequests: Record<string, unknown>[],
    serve: (request: Record<string, unknown>) => unknown,
    prepareStatus?: number,
  ) {
    const submitted: unknown[] = [];
    const fetch = apiStub({
      "/api/stealth/announcements": {
        body: { success: true, announcements: [announcement], count: 1 },
      },
      "/api/stealth/claim/prepare": {
        ...(prepareStatus ? { status: prepareStatus } : {}),
        answer: (request) => {
          prepareRequests.push(request as Record<string, unknown>);
          return serve(request as Record<string, unknown>);
        },
      },
      "/api/stealth/claim/submit": {
        answer: (request) => {
          submitted.push(request);
          return { txHash: `0x${"34".repeat(32)}`, opHash: `0x${"56".repeat(32)}` };
        },
      },
    });
    return { fetch, submitted };
  }

  async function scanned(fetch: FetchStub) {
    const rendered = await renderClaims(fetch);
    await act(() => rendered.result.current.claim.scan());
    const payment = rendered.result.current.claim.payments.find((row) => row.chainId === 1)!;
    expect(payment).toBeDefined();
    return { ...rendered, payment };
  }

  it("moves the whole live balance when it covers the payment, verified against the read", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(prepareRequests, () => ({
      ...preparedClaim(TEST_ACCOUNT, 5n),
      payoutAmount: "5",
    }));
    const { result, payment } = await scanned(fetch);
    harnessTokenBalance.override = 5n;

    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(prepareRequests).toEqual([
      expect.objectContaining({ recipientAddress: TEST_ACCOUNT, fullBalance: true }),
    ]);
    expect(outcome).toMatchObject({
      success: true,
      payout: { amount: 5n, announcedAmount: 1n, fullBalance: true },
    });
    expect(submitted).toHaveLength(1);
  });

  it.each([
    ["the announced amount instead of the balance", 1n, "1"],
    ["more than the balance", 6n, "6"],
    ["a payoutAmount that disagrees with the op", 5n, "4"],
    ["no payoutAmount", 5n, undefined],
  ])("refuses to sign an op paying %s", async (_label, pays, payoutAmount) => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(prepareRequests, () => ({
      ...preparedClaim(TEST_ACCOUNT, pays),
      payoutAmount,
    }));
    const { result, payment } = await scanned(fetch);
    harnessTokenBalance.override = 5n;

    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: false, errorCategory: "claim_op_unverified" });
    expect(signUserOpHash).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  it("reviews the whole balance and confirms it unchanged", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(prepareRequests, () => ({
      ...preparedClaim(TEST_ACCOUNT, 5n),
      payoutAmount: "5",
    }));
    const { result, payment } = await scanned(fetch);
    harnessTokenBalance.override = 5n;

    let review!: Awaited<ReturnType<typeof result.current.claim.preparePayout>>;
    await act(async () => {
      review = await result.current.claim.preparePayout(payment, TEST_ACCOUNT);
    });
    expect(prepareRequests).toEqual([expect.objectContaining({ fullBalance: true })]);
    if (!review.success) throw new Error(review.error);
    const view = review.data;
    expect(view).toMatchObject({ amount: 5n, fee: 0n });
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.confirmPayout(view, payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: true, payout: { amount: 5n, fullBalance: true } });
    expect(submitted).toHaveLength(1);
  });

  // Review C finding 4: the review refuses before prepare, as the plain path does.
  it("refuses a review whose balance read cannot cover the payment, before prepare", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch } = routes(prepareRequests, () => preparedClaim(TEST_ACCOUNT, 1n));
    const { result, payment } = await scanned(fetch);
    harnessTokenBalance.override = 0n;

    let review!: Awaited<ReturnType<typeof result.current.claim.preparePayout>>;
    await act(async () => {
      review = await result.current.claim.preparePayout(payment, TEST_ACCOUNT);
    });
    expect(review).toMatchObject({ success: false, error: CLAIM_BALANCE_SHORT });
    expect(prepareRequests).toHaveLength(0);
  });

  it("passes claim_payout_balance_short through to the row", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch } = routes(
      prepareRequests,
      () => ({
        success: false,
        error: "Less is here than this payment's amount. Scan again.",
        error_category: "claim_payout_balance_short",
        details: { balance: "0", to_amount: "1" },
      }),
      422,
    );
    const { result, payment } = await scanned(fetch);
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({
      success: false,
      errorCategory: "claim_payout_balance_short",
    });
  });

  // Review nit: a failed read is not a short balance.
  it("says the balance is unavailable when the read fails, and prepares nothing", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch } = routes(prepareRequests, () => preparedClaim(TEST_ACCOUNT, 1n));
    const { result, payment } = await scanned(fetch);
    // The harness RPC fails every balanceOf from here on.
    Object.defineProperty(harnessTokenBalance, "override", {
      configurable: true,
      get: () => {
        throw new Error("rpc down");
      },
    });

    let outcome!: ClaimResult;
    try {
      await act(async () => {
        outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
      });
    } finally {
      Object.defineProperty(harnessTokenBalance, "override", {
        configurable: true,
        writable: true,
        enumerable: true,
        value: undefined,
      });
    }
    expect(outcome).toMatchObject({
      success: false,
      error: "Balance unavailable",
      errorCategory: CLAIM_BALANCE_UNREAD,
    });
    expect(prepareRequests).toEqual([]);
  });
});

describe("sweep leftovers (item 533)", () => {
  function routes(
    prepareRequests: Record<string, unknown>[],
    serve: (request: Record<string, unknown>) => unknown,
    prepareStatus?: number,
  ) {
    const submitted: unknown[] = [];
    const fetch = apiStub({
      "/api/stealth/announcements": {
        body: { success: true, announcements: [announcement], count: 1 },
      },
      "/api/stealth/claim/prepare": {
        ...(prepareStatus ? { status: prepareStatus } : {}),
        answer: (request) => {
          prepareRequests.push(request as Record<string, unknown>);
          return serve(request as Record<string, unknown>);
        },
      },
      "/api/stealth/claim/submit": {
        answer: (request) => {
          submitted.push(request);
          return {
            txHash: `0x${"35".repeat(32)}`,
            opHash: `0x${"57".repeat(32)}`,
            claimed: false,
          };
        },
      },
    });
    return { fetch, submitted };
  }

  async function sweepWith(fetch: FetchStub, destination: string = TEST_ACCOUNT) {
    const rendered = await renderClaims(fetch);
    await act(() => rendered.result.current.claim.scan());
    const payment = rendered.result.current.claim.payments.find((row) => row.chainId === 1)!;
    expect(payment).toBeDefined();
    harnessTokenBalance.override = 7n;
    let outcome!: SweepResult;
    await act(async () => {
      outcome = await rendered.result.current.claim.sweepLeftovers(payment, destination);
    });
    return { ...rendered, payment, outcome };
  }

  it("signs the v2 sweep proof, verifies against the live balance, then submits", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(prepareRequests, (request) =>
      preparedSweep(request.recipientAddress as Hex, 7n),
    );
    const { outcome } = await sweepWith(fetch);

    expect(outcome).toMatchObject({ success: true, txHash: `0x${"35".repeat(32)}` });
    expect(prepareRequests).toHaveLength(1);
    const [request] = prepareRequests;
    expect(request).toMatchObject({
      counterfactualAddress: announcement.stealthAddress,
      recipientAddress: TEST_ACCOUNT,
      chainId: 1,
      action: "sweep",
    });
    expect(request).not.toHaveProperty("fullBalance");
    // The proof is the stealth key's, over Riddler's v2 sweep challenge.
    const challenge = [
      "xochi-claim-prepare-v2",
      "1",
      announcement.stealthAddress.toLowerCase(),
      "sweep",
      TEST_ACCOUNT.toLowerCase(),
      String(request.proofIssuedAt),
    ].join(":");
    expect(
      await recoverAddress({
        hash: keccak256(toBytes(challenge)),
        signature: request.ownershipProof as Hex,
      }),
    ).toBe(getAddress(owner));
    expect(submitted).toHaveLength(1);
    const [body] = submitted as { userOpHash: Hex; signature: Hex }[];
    expect(await recoverAddress({ hash: body.userOpHash, signature: body.signature })).toBe(
      getAddress(owner),
    );
  });

  it("pays a private sweep to the same address a private claim would", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch } = routes(prepareRequests, (request) =>
      preparedSweep(request.recipientAddress as Hex, 7n),
    );
    const { result, payment, outcome } = await sweepWith(fetch, "private");
    expect(outcome).toMatchObject({ success: true });

    const claimRequests: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/stealth/claim/prepare": {
          status: 409,
          answer: (request) => {
            claimRequests.push(request as Record<string, unknown>);
            return { success: false, error: "x", error_category: "already_claimed" };
          },
        },
      }),
    );
    harnessTokenBalance.override = undefined;
    await act(async () => {
      await result.current.claim.claim(payment, "private");
    });
    expect(claimRequests).toHaveLength(1);
    expect(prepareRequests[0]!.recipientAddress).toBe(claimRequests[0]!.recipientAddress);
    expect(hasStealthClaim(String(prepareRequests[0]!.recipientAddress))).toBe(false);
  });

  it.each([
    ["moves less than the live balance", { amount: 6n, served: undefined }],
    ["lists an amount the op does not move", { amount: 7n, served: 6n }],
  ] as const)("refuses to sign a sweep that %s", async (_label, { amount, served }) => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(prepareRequests, (request) =>
      preparedSweep(request.recipientAddress as Hex, amount, { served }),
    );
    const { outcome } = await sweepWith(fetch);
    // The verifier's own reason stays out of the row: the existing fixed line instead.
    expect(outcome).toEqual({
      success: false,
      error: "Unable to verify the Stealth funds transfer.",
      errorCategory: "claim_op_unverified",
    });
    expect(signUserOpHash).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  it("refuses a sweep that pays someone else", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(prepareRequests, () => preparedSweep(WALLET_B, 7n));
    const { outcome } = await sweepWith(fetch);
    expect(outcome).toMatchObject({ success: false, errorCategory: "claim_op_unverified" });
    expect(submitted).toHaveLength(0);
  });

  it.each([
    ["claim_sweep_below_minimum", 422, "below_minimum"],
    ["claim_sweep_nothing_to_move", 422, "nothing_to_move"],
    ["claim_sweep_requires_claim", 409, "requires_claim"],
  ] as const)("keeps %s as the row's sweep block", async (category, status, block) => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(
      prepareRequests,
      () => ({ success: false, error: "Server prose.", error_category: category }),
      status,
    );
    const { result, payment, outcome } = await sweepWith(fetch);
    expect(outcome).toEqual({ success: false, error: SWEEP_TRY_AGAIN, errorCategory: category });
    expect(result.current.claim.sweepBlock(payment)).toBe(block);
    expect(result.current.claim.error).toBeNull();
    expect(submitted).toHaveLength(0);
  });

  it("leaves a retryable refusal unblocked", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch } = routes(
      prepareRequests,
      () => ({
        success: false,
        error: "Claims are temporarily unavailable. Please try again shortly.",
        error_category: "claim_sweep_unavailable",
      }),
      503,
    );
    const { result, payment, outcome } = await sweepWith(fetch);
    expect(outcome).toMatchObject({ success: false, errorCategory: "claim_sweep_unavailable" });
    expect(result.current.claim.sweepBlock(payment)).toBeNull();
  });

  it("never returns a server's raw text for a failed sweep", async () => {
    const prepareRequests: Record<string, unknown>[] = [];
    const { fetch, submitted } = routes(
      prepareRequests,
      () => ({ success: false, error: "upstream: connect ECONNREFUSED 10.0.0.7:4000" }),
      502,
    );
    const { outcome } = await sweepWith(fetch);
    expect(outcome).toEqual({ success: false, error: SWEEP_TRY_AGAIN });
    expect(submitted).toHaveLength(0);
  });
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
    // The live balance (1) covers the announced amount (1): the whole balance is asked for.
    expect(prepared).toEqual([
      {
        counterfactualAddress: announcement.stealthAddress,
        recipientAddress: TEST_ACCOUNT,
        chainId: 1,
        fullBalance: true,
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

  function bundle(success: boolean, hash = preparedClaim(TEST_ACCOUNT).userOpHash) {
    harnessReceipts.set(CLAIM_TX, "success");
    if (!isHex(hash)) throw new Error("Missing synthetic operation hash");
    harnessReceiptLogs.set(CLAIM_TX, [
      {
        address: ENTRYPOINT_V08_ADDRESS,
        topics: encodeEventTopics({
          abi: entryPoint08Abi,
          eventName: "UserOperationEvent",
          args: { userOpHash: hash, sender: zeroAddress, paymaster: zeroAddress },
        }),
        data: encodeAbiParameters(parseAbiParameters("uint256, bool, uint256, uint256"), [
          0n,
          success,
          1n,
          1n,
        ]),
      },
    ]);
  }

  it.each(["disconnect", "switch", "session"])(
    "clears a confirmed receipt on %s",
    async (change) => {
      bundle(true);
      harnessChain.head = SETTLED_CONFIRMATIONS;
      const { result, config } = await renderClaims(claimRoutes());
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
      await act(async () => {
        await result.current.claim.claim(payment, TEST_ACCOUNT);
      });
      await waitFor(() => expect(result.current.claim.receipts).toHaveLength(1));
      await act(() => result.current.claim.scan());
      const [receipt] = result.current.claim.receipts;
      expect(receipt).toMatchObject({ chainId: 1, amount: "0.000001", symbol: "USDC" });
      for (const secret of [
        TEST_ACCOUNT,
        zeroAddress,
        CLAIM_TX,
        announcement.txHash,
        TOKEN,
        announcement.ephemeralPubKey,
      ])
        expect(JSON.stringify(receipt).toLowerCase()).not.toContain(secret.toLowerCase());
      await act(async () => {
        if (change === "disconnect") await disconnect(config);
        else if (change === "switch") switchWallet(config);
        else {
          clearWalletSession();
          setSession(TEST_ACCOUNT);
        }
      });
      expect(result.current.claim.receipts).toEqual([]);
    },
  );

  it.each(["failed operation", "different operation", "late finality"])(
    "omits a receipt for %s",
    async (kind) => {
      bundle(
        kind !== "failed operation",
        kind === "different operation" ? `0x${"21".repeat(32)}` : undefined,
      );
      const { result, config } = await renderClaims(claimRoutes());
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
      if (kind !== "late finality") harnessChain.head = SETTLED_CONFIRMATIONS;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      await act(async () => {
        await result.current.claim.claim(payment, TEST_ACCOUNT);
        await vi.advanceTimersByTimeAsync(100);
      });
      if (kind === "late finality") {
        act(() => switchWallet(config));
        harnessChain.head = SETTLED_CONFIRMATIONS;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });
      }
      expect(result.current.claim.receipts).toEqual([]);
    },
  );

  it.each([
    "sole",
    "settled sibling",
    "pending sibling",
    "partial",
    "later sibling",
    "omitted sibling",
    "previously settled sibling",
  ] as const)("matches a swap only with sole-announcement evidence (%s)", async (scenario) => {
    bundle(true);
    harnessChain.head = SETTLED_CONFIRMATIONS;
    const sibling = { ...announcement, logIndex: 1 };
    if (scenario.endsWith("sibling") && scenario !== "pending sibling") {
      const keys = deriveStealthKeys(
        signAsTestAccount(STEALTH_DERIVE_MESSAGE, { account: TEST_ACCOUNT }),
      );
      markStealthSettled(announcementMarkId(keys.viewingKey, 1, sibling, "simple_account"));
    }
    const rest = claimRoutes();
    let onlySibling = scenario === "previously settled sibling";
    let showSibling =
      scenario === "settled sibling" ||
      scenario === "pending sibling" ||
      scenario === "omitted sibling";
    const fetch: FetchStub = (input, init) => {
      if (!String(input).includes("/api/stealth/announcements?chainId=1&"))
        return rest(input, init);
      const announcements = onlySibling
        ? [sibling]
        : showSibling
          ? [announcement, { ...sibling, pending: scenario === "pending sibling" }]
          : [announcement];
      return Promise.resolve(
        json({
          success: true,
          announcements,
          count:
            announcements.length +
            Number(scenario === "partial" || (scenario === "omitted sibling" && showSibling)),
        }),
      );
    };
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    if (onlySibling) {
      expect(result.current.claim.payments.some((row) => row.chainId === 1)).toBe(false);
      onlySibling = false;
      await act(() => result.current.claim.scan());
    }
    if (scenario === "omitted sibling") {
      showSibling = false;
      await act(() => result.current.claim.scan());
    }
    const payments = result.current.claim.payments.filter((row) => row.chainId === 1);
    expect(payments).toHaveLength(1);
    await act(async () => {
      expect((await result.current.claim.claim(payments[0], TEST_ACCOUNT)).success).toBe(true);
    });
    await waitFor(() => expect(result.current.claim.receipts).toHaveLength(1));
    const key = fillKey(1, announcement.txHash, TOKEN, "1");
    expect(key).not.toBeNull();
    const matched = scenario === "sole" || scenario === "later sibling";
    expect(result.current.claim.receipts[0].fill).toBe(matched ? key : null);
    if (scenario === "later sibling" || scenario === "settled sibling") {
      showSibling = true;
      await act(() => result.current.claim.scan());
      expect(result.current.claim.receipts[0].fill).toBeNull();
      showSibling = false;
      await act(() => result.current.claim.scan());
      expect(result.current.claim.receipts[0].fill).toBeNull();
    }
  });

  it.each([
    "duplicate",
    "wrong network",
    "malformed sibling",
    "invalid log index",
    "unrelated transaction",
  ] as const)(
    "keeps the receipt but never infers a sole fill after discarded evidence (%s)",
    async (kind) => {
      bundle(true);
      harnessChain.head = SETTLED_CONFIRMATIONS;
      const final = { ...announcement, chainId: 1, pending: false };
      const sibling = { ...final, logIndex: 1 };
      const discarded = {
        duplicate: [sibling, { ...sibling, pending: true }],
        "wrong network": [{ ...sibling, chainId: 8453 }],
        "malformed sibling": [{ ...sibling, metadata: "invalid" }],
        "invalid log index": [{ ...sibling, logIndex: null }],
        "unrelated transaction": [
          { ...sibling, chainId: 8453, txHash: payoutB.announcement.txHash },
        ],
      }[kind];
      let rows: readonly unknown[] = discarded;
      const rest = claimRoutes();
      const { result } = await renderClaims((input, init) => {
        if (!String(input).includes("/api/stealth/announcements?chainId=1&"))
          return rest(input, init);
        return Promise.resolve(json({ success: true, announcements: rows, count: rows.length }));
      });
      await act(() => result.current.claim.scan());
      expect(result.current.claim.hasScanned).toBe(false);
      expect(result.current.claim.payments.some((p) => p.chainId === 1)).toBe(false);
      rows = [{ ...final, pending: true }];
      await act(() => result.current.claim.scan());
      expect(result.current.claim.arriving[0]?.status).toBe("waiting");
      rows = [final];
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((p) => p.chainId === 1)!;
      expect(result.current.claim.arrivalFor?.(payment, "claim")?.status).toBe("ready");
      await act(async () => {
        expect((await result.current.claim.claim(payment, TEST_ACCOUNT)).success).toBe(true);
      });
      await waitFor(() => expect(result.current.claim.receipts).toHaveLength(1));
      expect(result.current.claim.receipts[0].fill).toBe(
        kind === "unrelated transaction" ? fillKey(1, announcement.txHash, TOKEN, "1") : null,
      );
      // A discarded sibling alone also has to invalidate an existing positive match.
      rows = [{ ...sibling, chainId: 8453 }];
      await act(() => result.current.claim.scan());
      expect(result.current.claim.receipts[0].fill).toBeNull();
      expect(result.current.claim.arriving).toEqual([]);
      rows = [final];
      await act(() => result.current.claim.scan());
      expect(result.current.claim.receipts[0].fill).toBeNull();
      expect(result.current.claim.arriving).toEqual([]);
    },
  );

  it("retains ambiguity from an empty sibling across finalized history and index refreshes", async () => {
    bundle(true);
    harnessChain.head = SETTLED_CONFIRMATIONS;
    const rest = claimRoutes();
    let rows = [{ ...announcement, logIndex: 1, pending: false }];
    const { result } = await renderClaims((input, init) => {
      if (!String(input).includes("/api/stealth/announcements?chainId=1&"))
        return rest(input, init);
      return Promise.resolve(json({ success: true, announcements: rows, count: rows.length }));
    });
    harnessTokenBalance.override = 0n;
    await act(() => result.current.claim.scan());
    expect(result.current.claim.payments).toHaveLength(0);
    harnessTokenBalance.override = 1n;
    rows = [{ ...announcement, pending: false }];
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((p) => p.chainId === 1)!;
    await act(async () => {
      expect((await result.current.claim.claim(payment, TEST_ACCOUNT)).success).toBe(true);
    });
    await waitFor(() => expect(result.current.claim.receipts).toHaveLength(1));
    expect(result.current.claim.receipts[0].fill).toBeNull();
    vi.spyOn(history, "readStealthHistory").mockResolvedValue([announcement]);
    await act(() => result.current.claim.scanHistory({ chainId: 1, fromBlock: 10n, toBlock: 10n }));
    expect(result.current.claim.receipts[0].fill).toBeNull();
    await act(() => result.current.claim.scan());
    expect(result.current.claim.receipts[0].fill).toBeNull();
  });

  it("deduplicates repeated confirmations for the same announcement", async () => {
    bundle(true);
    harnessChain.head = SETTLED_CONFIRMATIONS;
    const { result } = await renderClaims(claimRoutes());
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    await act(async () => {
      for (let i = 0; i < 2; i++) {
        const outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
        expect(outcome.success).toBe(true);
      }
    });
    await waitFor(() => expect(result.current.claim.receipts).toHaveLength(1));
  });

  it("records only the verified member of a mixed claim-all", async () => {
    bundle(true);
    harnessChain.head = SETTLED_CONFIRMATIONS;
    const { result } = await renderClaims(claimRoutes());
    await act(() => result.current.claim.scan());
    expect(result.current.claim.payments.length).toBeGreaterThan(1);
    await act(async () => {
      await result.current.claim.claimAll(TEST_ACCOUNT, { now: true });
    });
    await waitFor(() =>
      expect(result.current.claim.receipts.map((row) => row.chainId)).toEqual([1]),
    );
  });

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
    expect(result.current.claim.receipts).toEqual([]);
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
    expect(result.current.claim.receipts).toEqual([]);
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
    expect(result.current.claim.receipts).toEqual([]);
  });
});
