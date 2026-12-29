// @vitest-environment jsdom

/**
 * An announced claim (Riddler item 633): a reviewed Send to a recipient's one-time stealth
 * address. `/claim/prepare` gets the client's R and view tag, and the op it serves pays the
 * one-time address and announces it in one `executeBatch`. Verification, hashing and signing
 * are real; only the RPC and the Worker are stubbed.
 */

import { StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { connect } from "wagmi/actions";
import { encodeFunctionData, parseAbi, recoverAddress, type Address, type Hex } from "viem";
import {
  EIP7702_FACTORY_MARKER,
  ENTRYPOINT_V08_ADDRESS,
  STEALTH_DERIVE_MESSAGE,
  computeMetaAddressFromKeys,
  computeStealthAddress,
  computeUserOpHash,
  deriveStealthKeys,
  encodeStandardAnnouncementMetadata,
  ERC5564_ANNOUNCER,
  type SignedEip7702Authorization,
  type StealthAnnouncement,
  type UserOperationV08,
} from "@xochi/signer";
import { SIMPLE_7702_ACCOUNT } from "@xochi/client";
import { STORAGE_KEYS } from "../constants.js";
import { clearWalletSession } from "../lib/walletSession.js";
import {
  apiStub,
  makeTestConfig,
  signAsTestAccount,
  TEST_ACCOUNT,
  type FetchStub,
} from "../pages/trade/harness.js";
import { StealthProvider, useStealth } from "./useStealth.js";
import { useStealthClaim } from "./useStealthClaim.js";
import { hasStealthClaim } from "../lib/stealthClaimMarks.js";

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
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
  "function transfer(address to, uint256 amount)",
  "function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)",
]);

// The recipient's one-time address, R and view tag, as the Send screen derives them.
const ONE_TIME = "0x00000000000000000000000000000000000a11ce" as Address;
const SENT = { ephemeralPubKey: `0x02${"ab".repeat(32)}` as Hex, viewTag: 0x5c };

interface PrepareRequest {
  recipientAddress: Hex;
  announcement?: { schemeId: number; ephemeralPubKey: Hex; viewTag: number };
}

type Tamper = "none" | "no_announce" | "other_view_tag";

function preparedClaim(request: PrepareRequest, tamper: Tamper, credit: boolean) {
  const recipient = request.recipientAddress;
  const sent = request.announcement ?? { ephemeralPubKey: SENT.ephemeralPubKey, viewTag: 0 };
  const payment = {
    target: TOKEN as Address,
    value: 0n,
    data: encodeFunctionData({ abi, functionName: "transfer", args: [recipient, 1n] }),
  };
  const announce = {
    target: ERC5564_ANNOUNCER as Address,
    value: 0n,
    data: encodeFunctionData({
      abi,
      functionName: "announce",
      args: [
        1n,
        recipient,
        sent.ephemeralPubKey,
        encodeStandardAnnouncementMetadata({
          viewTag: tamper === "other_view_tag" ? sent.viewTag ^ 1 : sent.viewTag,
          token: TOKEN,
          amount: 1n,
        }) as Hex,
      ],
    }),
  };
  const userOperation: UserOperationV08 = {
    sender: P,
    nonce: "0x0",
    factory: EIP7702_FACTORY_MARKER,
    factoryData: "0x",
    eip7702Auth: { address: SIMPLE_7702_ACCOUNT, chainId: "0x1", nonce: "0x0" },
    callData: encodeFunctionData({
      abi,
      functionName: "executeBatch",
      args: [tamper === "no_announce" ? [payment] : [payment, announce]],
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
    carriesRecipientCredit: credit,
  };
}

interface Submitted {
  userOpHash: Hex;
  signature: Hex;
  authorization?: SignedEip7702Authorization;
}

function routes(
  submitted: Submitted[],
  prepared: PrepareRequest[],
  opts: { tamper?: Tamper; credit?: boolean; refuse?: { status: number; body: unknown } } = {},
): FetchStub {
  return apiStub({
    "/api/stealth/announcements": {
      body: { success: true, announcements: [announcement], count: 1 },
    },
    "/api/stealth/claim/prepare": opts.refuse
      ? { status: opts.refuse.status, body: opts.refuse.body }
      : {
          answer: (request) => {
            prepared.push(request as PrepareRequest);
            return preparedClaim(
              request as PrepareRequest,
              opts.tamper ?? "none",
              opts.credit ?? true,
            );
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
  localStorage.clear();
  clearWalletSession();
  vi.unstubAllGlobals();
});

describe("announced claim", () => {
  async function scanned(fetch: FetchStub) {
    const hook = await renderClaims(fetch);
    await act(() => hook.result.current.claim.scan());
    const payment = hook.result.current.claim.payments.find((row) => row.chainId === 1)!;
    expect(payment.accountScheme).toBe("eip7702");
    return { result: hook.result, payment };
  }

  it("sends R and the view tag, verifies the batch and signs it with P'", async () => {
    const submitted: Submitted[] = [];
    const prepared: PrepareRequest[] = [];
    const { result, payment } = await scanned(routes(submitted, prepared));
    await act(async () => {
      const review = await result.current.claim.preparePayout(payment, ONE_TIME, SENT);
      if (!review.success) throw new Error(review.error);
      expect(review.data).toMatchObject({ destination: ONE_TIME, amount: 1n, fee: 0n });
      expect(review.data.carriesRecipientCredit).toBe(true);
      const outcome = await result.current.claim.confirmPayout(review.data, payment, ONE_TIME);
      expect(outcome).toMatchObject({ success: true });
    });
    expect(prepared).toEqual([
      {
        counterfactualAddress: P,
        recipientAddress: ONE_TIME,
        chainId: 1,
        fullBalance: true,
        announcement: { schemeId: 1, ...SENT },
      },
    ]);
    expect(submitted).toHaveLength(1);
    const [sent] = submitted;
    expect(
      (await recoverAddress({ hash: sent!.userOpHash, signature: sent!.signature })).toLowerCase(),
    ).toBe(P);
    // A one-time address is not a wallet the Cash out warning should know about.
    expect(hasStealthClaim(ONE_TIME)).toBe(false);
    expect(result.current.claim.claimedTo.has(ONE_TIME.toLowerCase())).toBe(false);
  });

  it.each(["no_announce", "other_view_tag"] as const)(
    "refuses a served op with %s, before signing",
    async (tamper) => {
      const submitted: Submitted[] = [];
      const { result, payment } = await scanned(routes(submitted, [], { tamper }));
      await act(async () => {
        expect(await result.current.claim.preparePayout(payment, ONE_TIME, SENT)).toMatchObject({
          success: false,
          errorCategory: "claim_op_unverified",
        });
      });
      expect(submitted).toHaveLength(0);
    },
  );

  it("ignores carriesRecipientCredit on a claim with no announcement", async () => {
    const { result, payment } = await scanned(
      apiStub({
        "/api/stealth/announcements": {
          body: { success: true, announcements: [announcement], count: 1 },
        },
        "/api/stealth/claim/prepare": {
          answer: (request) => {
            const plain = preparedClaim(request as PrepareRequest, "none", true);
            const op = {
              ...plain.userOperation,
              callData: encodeFunctionData({
                abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]),
                functionName: "execute",
                args: [
                  TOKEN,
                  0n,
                  encodeFunctionData({
                    abi,
                    functionName: "transfer",
                    args: [TEST_ACCOUNT, 1n],
                  }),
                ],
              }),
            };
            return {
              ...plain,
              userOperation: op,
              userOpHash: computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, 1),
            };
          },
        },
      }),
    );
    await act(async () => {
      const review = await result.current.claim.preparePayout(payment, TEST_ACCOUNT);
      if (!review.success) throw new Error(review.error);
      expect(review.data).not.toHaveProperty("carriesRecipientCredit");
      result.current.claim.discardPayout();
    });
  });

  it.each([
    [422, "announcement_invalid", "announcement_invalid"],
    [422, "chain_unsupported", "chain_unsupported"],
    [422, "recipient_cannot_move_token", "recipient_cannot_move_token"],
    [503, "announcement_unchecked", "announcement_unchecked"],
  ] as const)(
    "%i %s is the refusal %s, and the row stays claimable",
    async (status, reason, category) => {
      const submitted: Submitted[] = [];
      const { result, payment } = await scanned(
        routes(submitted, [], {
          refuse: {
            status,
            body: {
              error: "refused",
              error_category: status === 422 ? "validation_failed" : "service_unavailable",
              details: { reason },
            },
          },
        }),
      );
      await act(async () => {
        expect(await result.current.claim.preparePayout(payment, ONE_TIME, SENT)).toMatchObject({
          success: false,
          errorCategory: category,
        });
      });
      expect(result.current.claim.claimBlock(payment)).toBeNull();
      expect(submitted).toHaveLength(0);
    },
  );

  it("does not read an announcement refusal off a prepare that sent none", async () => {
    const { result, payment } = await scanned(
      routes([], [], {
        refuse: {
          status: 422,
          body: {
            error: "refused",
            error_category: "validation_failed",
            details: { reason: "chain_unsupported" },
          },
        },
      }),
    );
    await act(async () => {
      const review = await result.current.claim.preparePayout(payment, TEST_ACCOUNT);
      expect(review.success).toBe(false);
      expect(review.success ? null : review.errorCategory).toBeUndefined();
    });
  });
});
