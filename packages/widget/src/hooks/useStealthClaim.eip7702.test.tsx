// @vitest-environment jsdom

/**
 * Claiming a standard payment to address(P'): a sponsored EntryPoint v0.8 UserOp
 * whose sender is P', with an EIP-7702 authorization to the pinned
 * Simple7702Account. Discovery, verification, hashing and signing are real; only
 * the RPC and the Worker are stubbed.
 */

import { StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect } from "wagmi/actions";
import { encodeFunctionData, parseAbi, recoverAddress, type Hex } from "viem";
import {
  EIP7702_FACTORY_MARKER,
  ENTRYPOINT_V08_ADDRESS,
  STEALTH_DERIVE_MESSAGE,
  computeEip7702AuthorizationHash,
  computeMetaAddressFromKeys,
  computeStealthAddress,
  computeUserOpHash,
  deriveStealthKeys,
  type SignedEip7702Authorization,
  type StealthAnnouncement,
  type UserOperationV08,
} from "@xochi/signer";
import { SIMPLE_7702_ACCOUNT } from "@xochi/client";
import { claimEvent } from "../test/claimEvent.js";
import { readStealthSettled, SETTLED_CONFIRMATIONS } from "../lib/stealthSettled.js";
import { STORAGE_KEYS } from "../constants.js";
import { clearWalletSession } from "../lib/walletSession.js";
import {
  apiStub,
  harnessChain,
  harnessReceipts,
  harnessReceiptLogs,
  makeTestConfig,
  signAsTestAccount,
  TEST_ACCOUNT,
  type FetchStub,
} from "../pages/trade/harness.js";
import { StealthProvider, useStealth } from "./useStealth.js";
import { useStealthClaim, type ClaimResult } from "./useStealthClaim.js";

const TOKEN = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" as const;
const keys = deriveStealthKeys(signAsTestAccount(STEALTH_DERIVE_MESSAGE));
const settlement = computeStealthAddress(
  computeMetaAddressFromKeys(keys, 1),
  `0x${"07".repeat(32)}`,
);
const P = settlement.stealthAddress as Hex;

// A standard ERC-5564 announcement: address(P'), 57-byte [viewTag][selector][token][amount].
const announcement: StealthAnnouncement = {
  schemeId: 1,
  stealthAddress: P,
  caller: TEST_ACCOUNT,
  ephemeralPubKey: settlement.ephemeralPubKey,
  metadata: `0x${settlement.viewTag.toString(16).padStart(2, "0")}a9059cbb${TOKEN.slice(2)}${"1".padStart(64, "0")}`,
  blockNumber: 10,
  txHash: `0x${"21".repeat(32)}`,
  logIndex: 0,
};

const abi = parseAbi([
  "function execute(address dest, uint256 value, bytes func)",
  "function transfer(address to, uint256 amount)",
]);

function preparedClaim(recipient: Hex, delegate: string) {
  const userOperation: UserOperationV08 = {
    sender: P,
    nonce: "0x0",
    factory: EIP7702_FACTORY_MARKER,
    factoryData: "0x",
    eip7702Auth: { address: delegate, chainId: "0x1", nonce: "0x0" },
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
    stealthAddress: P,
    counterfactualAddress: P,
    payoutAmount: "1",
  };
}

interface Submitted {
  userOpHash: Hex;
  signature: Hex;
  authorization?: SignedEip7702Authorization;
}

function routes(submitted: Submitted[], prepared: unknown[], delegate: string): FetchStub {
  return apiStub({
    "/api/stealth/announcements": {
      body: { success: true, announcements: [announcement], count: 1 },
    },
    "/api/stealth/claim/prepare": {
      answer: (request) => {
        prepared.push(request);
        return preparedClaim((request as { recipientAddress: Hex }).recipientAddress, delegate);
      },
    },
    "/api/stealth/claim/submit": {
      answer: (request) => {
        submitted.push(request as Submitted);
        return { txHash: `0x${"34".repeat(32)}`, opHash: `0x${"56".repeat(32)}` };
      },
    },
  });
}

/** apiStub plus a submit route that picks its own status per call. */
function withSubmit(
  routes: Parameters<typeof apiStub>[0],
  submit: (request: Submitted) => { status: number; body: unknown },
): FetchStub {
  const rest = apiStub(routes);
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/stealth/claim/submit")) {
      const { status, body } = submit(JSON.parse(String(init?.body)) as Submitted);
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return rest(input, init);
  };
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
        <StrictMode>
          <StealthProvider>{children}</StealthProvider>
        </StrictMode>
      </QueryClientProvider>
    </WagmiProvider>
  );
  const hook = renderHook(() => ({ claim: useStealthClaim(), stealth: useStealth() }), { wrapper });
  await waitFor(() => expect(config.state.status).toBe("connected"));
  await act(async () => {
    expect(await hook.result.current.stealth.initializeKeys()).toBe(true);
  });
  return hook;
}

afterEach(() => {
  cleanup();
  harnessReceipts.clear();
  harnessReceiptLogs.clear();
  harnessChain.head = 1n;
  localStorage.clear();
  clearWalletSession();
  vi.unstubAllGlobals();
});

describe("eip7702 stealth claim", () => {
  it("offers standalone recovery when sponsored prepare cannot identify a settlement", async () => {
    const submitted = vi.fn();
    const hook = await renderClaims(
      apiStub({
        "/api/stealth/announcements": {
          body: { success: true, announcements: [announcement], count: 1 },
        },
        "/api/stealth/claim/prepare": {
          status: 404,
          body: { error: "no settlement", error_category: "no_claimable_settlement" },
        },
        "/api/stealth/claim/submit": { answer: submitted },
      }),
    );
    await act(() => hook.result.current.claim.scan());
    const payment = hook.result.current.claim.payments[0]!;
    expect(payment).toBeDefined();
    await act(async () => {
      expect(await hook.result.current.claim.claim(payment, "private")).toMatchObject({
        success: false,
        errorCategory: "claim_cli_required",
        error: expect.stringContaining("standalone Stealth claim CLI"),
      });
    });
    expect(submitted).not.toHaveBeenCalled();
  });

  it.each(["claim", "reviewed Send"] as const)(
    "%s signs the operation and pinned authorization with P'",
    async (flow) => {
      const submitted: Submitted[] = [];
      const prepared: unknown[] = [];
      const { result } = await renderClaims(routes(submitted, prepared, SIMPLE_7702_ACCOUNT));
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
      expect(payment.accountScheme).toBe("eip7702");
      const tx = `0x${"34".repeat(32)}`;
      harnessChain.head = SETTLED_CONFIRMATIONS;
      harnessReceipts.set(tx, "success");
      // The submit response names a different operation. Only the local hash counts.
      harnessReceiptLogs.set(tx, [
        claimEvent(preparedClaim(TEST_ACCOUNT, SIMPLE_7702_ACCOUNT).userOpHash as Hex),
      ]);

      let outcome!: ClaimResult;
      await act(async () => {
        if (flow === "claim") {
          outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
        } else {
          const prepared = await result.current.claim.preparePayout(payment, TEST_ACCOUNT);
          if (!prepared.success) throw new Error(prepared.error);
          expect(submitted).toHaveLength(0);
          outcome = await result.current.claim.confirmPayout(prepared.data, payment, TEST_ACCOUNT);
        }
      });
      expect(outcome).toMatchObject({ success: true, payout: { amount: 1n, announcedAmount: 1n } });
      expect(outcome.payout?.token.toLowerCase()).toBe(TOKEN);
      expect(prepared).toEqual([
        { counterfactualAddress: P, recipientAddress: TEST_ACCOUNT, chainId: 1, fullBalance: true },
      ]);
      expect(submitted).toHaveLength(1);
      const [body] = submitted;
      expect(
        (await recoverAddress({ hash: body.userOpHash, signature: body.signature })).toLowerCase(),
      ).toBe(P);

      const auth = body.authorization!;
      expect(auth).toMatchObject({ address: SIMPLE_7702_ACCOUNT, chainId: "0x1", nonce: "0x0" });
      const digest = computeEip7702AuthorizationHash({
        chainId: 1,
        address: SIMPLE_7702_ACCOUNT,
        nonce: 0,
      }) as Hex;
      const signer = await recoverAddress({
        hash: digest,
        signature: { r: auth.r as Hex, s: auth.s as Hex, yParity: Number(auth.yParity) },
      });
      expect(signer.toLowerCase()).toBe(P);
      await waitFor(() => expect(readStealthSettled().size).toBe(1));
      await act(() => result.current.claim.scan());
      expect(result.current.claim.payments.some((row) => row.chainId === 1)).toBe(false);
    },
  );

  it("does not settle reviewed Send on an event for the submit response hash alone", async () => {
    const { result } = await renderClaims(routes([], [], SIMPLE_7702_ACCOUNT));
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    const tx = `0x${"34".repeat(32)}`;
    harnessChain.head = SETTLED_CONFIRMATIONS;
    harnessReceipts.set(tx, "success");
    harnessReceiptLogs.set(tx, [claimEvent(`0x${"56".repeat(32)}`)]);
    await act(async () => {
      const prepared = await result.current.claim.preparePayout(payment, TEST_ACCOUNT);
      if (!prepared.success) throw new Error(prepared.error);
      expect(
        (await result.current.claim.confirmPayout(prepared.data, payment, TEST_ACCOUNT)).success,
      ).toBe(true);
    });
    await act(() => result.current.claim.scan());
    expect(result.current.claim.receipts).toEqual([]);
    expect(readStealthSettled().size).toBe(0);
    expect(result.current.claim.payments.some((row) => row.chainId === 1)).toBe(true);
  });

  it("refuses to sign an authorization to an unpinned delegate", async () => {
    const submitted: Submitted[] = [];
    const { result } = await renderClaims(routes(submitted, [], `0x${"66".repeat(20)}`));
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;

    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: false, errorCategory: "claim_op_unverified" });
    expect(submitted).toEqual([]);
  });

  it("refuses an authorization whose served digest is not the recomputed one", async () => {
    const submitted: Submitted[] = [];
    const fetch = apiStub({
      "/api/stealth/announcements": {
        body: { success: true, announcements: [announcement], count: 1 },
      },
      "/api/stealth/claim/prepare": {
        answer: (request) => ({
          ...preparedClaim(
            (request as { recipientAddress: Hex }).recipientAddress,
            SIMPLE_7702_ACCOUNT,
          ),
          authorization: {
            chainId: 1,
            address: SIMPLE_7702_ACCOUNT,
            nonce: 0,
            digest: `0x${"ab".repeat(32)}`,
          },
        }),
      },
      "/api/stealth/claim/submit": {
        answer: (request) => {
          submitted.push(request as Submitted);
          return { txHash: `0x${"34".repeat(32)}`, opHash: `0x${"56".repeat(32)}` };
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
    expect(outcome).toMatchObject({ success: false, errorCategory: "claim_op_unverified" });
    expect(submitted).toEqual([]);
  });

  it("accepts the served tuple when its digest is the recomputed one", async () => {
    const submitted: Submitted[] = [];
    const digest = computeEip7702AuthorizationHash({
      chainId: 1,
      address: SIMPLE_7702_ACCOUNT,
      nonce: 0,
    });
    const fetch = apiStub({
      "/api/stealth/announcements": {
        body: { success: true, announcements: [announcement], count: 1 },
      },
      "/api/stealth/claim/prepare": {
        answer: (request) => ({
          ...preparedClaim(
            (request as { recipientAddress: Hex }).recipientAddress,
            SIMPLE_7702_ACCOUNT,
          ),
          authorization: { chainId: 1, address: SIMPLE_7702_ACCOUNT, nonce: 0, digest },
        }),
      },
      "/api/stealth/claim/submit": {
        answer: (request) => {
          submitted.push(request as Submitted);
          return { txHash: `0x${"34".repeat(32)}`, opHash: `0x${"56".repeat(32)}` };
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
    expect(outcome).toMatchObject({ success: true });
    expect(submitted).toHaveLength(1);
  });

  it("re-prepares once on a 422 for a first op (stale tuple after a front-run) and resends", async () => {
    const submitted: Submitted[] = [];
    const prepared: unknown[] = [];
    const fetch = withSubmit(
      {
        "/api/stealth/announcements": {
          body: { success: true, announcements: [announcement], count: 1 },
        },
        "/api/stealth/claim/prepare": {
          answer: (request) => {
            prepared.push(request);
            const recipient = (request as { recipientAddress: Hex }).recipientAddress;
            const first = preparedClaim(recipient, SIMPLE_7702_ACCOUNT);
            if (prepared.length === 1) return first;
            // P' is delegated now: the new op carries no tuple.
            const { factory: _f, factoryData: _d, eip7702Auth: _a, ...rest } = first.userOperation;
            const userOperation: UserOperationV08 = { ...rest, nonce: "0x1" };
            return {
              ...first,
              userOperation,
              userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 1),
            };
          },
        },
      },
      (request) => {
        submitted.push(request);
        return submitted.length === 1
          ? {
              status: 422,
              body: { success: false, error: "refused", error_category: "claim_op_refused" },
            }
          : {
              status: 200,
              body: { txHash: `0x${"34".repeat(32)}`, opHash: `0x${"56".repeat(32)}` },
            };
      },
    );
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: true });
    expect(prepared).toHaveLength(2);
    expect(submitted).toHaveLength(2);
    expect(submitted[0].authorization).toBeDefined();
    expect(submitted[1].authorization).toBeUndefined();
    expect(submitted[1].userOpHash).not.toBe(submitted[0].userOpHash);
    expect(
      (
        await recoverAddress({ hash: submitted[1].userOpHash, signature: submitted[1].signature })
      ).toLowerCase(),
    ).toBe(P);
  });

  describe("a hostile re-prepare after the 422", () => {
    const ATTACKER = `0x${"66".repeat(20)}` as Hex;
    /** The second prepare's op: the first answer is honest, the second is `second`. */
    function hostile(second: (recipient: Hex) => unknown) {
      const submitted: Submitted[] = [];
      const prepared: unknown[] = [];
      const fetch = withSubmit(
        {
          "/api/stealth/announcements": {
            body: { success: true, announcements: [announcement], count: 1 },
          },
          "/api/stealth/claim/prepare": {
            answer: (request) => {
              prepared.push(request);
              const recipient = (request as { recipientAddress: Hex }).recipientAddress;
              return prepared.length === 1
                ? preparedClaim(recipient, SIMPLE_7702_ACCOUNT)
                : second(recipient);
            },
          },
        },
        (request) => {
          submitted.push(request);
          return {
            status: 422,
            body: { success: false, error: "refused", error_category: "claim_op_refused" },
          };
        },
      );
      return { fetch, submitted, prepared };
    }
    /** An op with no tuple (P' already delegated), from `preparedClaim`'s shape. */
    const delegated = (recipient: Hex) => {
      const first = preparedClaim(recipient, SIMPLE_7702_ACCOUNT);
      const { factory: _f, factoryData: _d, eip7702Auth: _a, ...rest } = first.userOperation;
      const userOperation: UserOperationV08 = { ...rest, nonce: "0x1" };
      return {
        ...first,
        userOperation,
        userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 1),
      };
    };

    async function claimWith(fetch: FetchStub) {
      const { result } = await renderClaims(fetch);
      await act(() => result.current.claim.scan());
      const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
      let outcome!: ClaimResult;
      await act(async () => {
        outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
      });
      return outcome;
    }

    it("refuses a second op that pays someone else, and signs nothing for it", async () => {
      const { fetch, submitted, prepared } = hostile(() => delegated(ATTACKER));
      const outcome = await claimWith(fetch);
      expect(outcome).toMatchObject({ success: false, errorCategory: "claim_op_unverified" });
      expect(prepared).toHaveLength(2);
      // Only the honest first op was ever signed and sent.
      expect(submitted).toHaveLength(1);
    });

    it("refuses a second op whose tuple names an unpinned delegate", async () => {
      const { fetch, submitted, prepared } = hostile((recipient) =>
        preparedClaim(recipient, ATTACKER),
      );
      const outcome = await claimWith(fetch);
      expect(outcome).toMatchObject({ success: false, errorCategory: "claim_op_unverified" });
      expect(prepared).toHaveLength(2);
      expect(submitted).toHaveLength(1);
    });

    it("refuses a second op on another chain", async () => {
      const { fetch, submitted } = hostile((recipient) => ({
        ...delegated(recipient),
        chainId: 8453,
      }));
      const outcome = await claimWith(fetch);
      expect(outcome).toMatchObject({ success: false, errorCategory: "claim_op_unverified" });
      expect(submitted).toHaveLength(1);
    });

    it("stops after two prepares when the second op carries a tuple and is refused again", async () => {
      const { fetch, submitted, prepared } = hostile((recipient) =>
        preparedClaim(recipient, SIMPLE_7702_ACCOUNT),
      );
      const outcome = await claimWith(fetch);
      expect(outcome).toMatchObject({ success: false });
      expect(prepared).toHaveLength(2);
      expect(submitted).toHaveLength(2);
    });
  });

  it("does not re-prepare a 422 on an op that carried no tuple", async () => {
    const prepared: unknown[] = [];
    const submitted: Submitted[] = [];
    const fetch = withSubmit(
      {
        "/api/stealth/announcements": {
          body: { success: true, announcements: [announcement], count: 1 },
        },
        "/api/stealth/claim/prepare": {
          answer: (request) => {
            prepared.push(request);
            const first = preparedClaim(
              (request as { recipientAddress: Hex }).recipientAddress,
              SIMPLE_7702_ACCOUNT,
            );
            const { factory: _f, factoryData: _d, eip7702Auth: _a, ...rest } = first.userOperation;
            const userOperation: UserOperationV08 = { ...rest };
            return {
              ...first,
              userOperation,
              userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 1),
            };
          },
        },
      },
      (request) => {
        submitted.push(request);
        return {
          status: 422,
          body: { success: false, error: "refused", error_category: "claim_op_refused" },
        };
      },
    );
    const { result } = await renderClaims(fetch);
    await act(() => result.current.claim.scan());
    const payment = result.current.claim.payments.find((row) => row.chainId === 1)!;
    let outcome!: ClaimResult;
    await act(async () => {
      outcome = await result.current.claim.claim(payment, TEST_ACCOUNT);
    });
    expect(outcome).toMatchObject({ success: false });
    expect(prepared).toHaveLength(1);
    expect(submitted).toHaveLength(1);
  });
});
