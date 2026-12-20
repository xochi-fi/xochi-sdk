/**
 * `checkPreparedClaim` over a sponsored v0.8 UserOperation built here the way
 * Riddler builds one: `execute(token, 0, transfer(recipient, amount))` from the
 * counterfactual account, hashed under the pinned EntryPoint. The hash function
 * itself is pinned to Riddler-generated vectors in `@xochi/signer`; these test
 * the refusal mapping and that every gap refuses.
 */

import { describe, it, expect } from "vitest";
import { encodeFunctionData, parseAbi } from "viem";
import { ENTRYPOINT_V08_ADDRESS, computeUserOpHash, type PreparedClaim } from "@xochi/signer";
import { checkPreparedClaim, checkPreparedSweep, type PreparedClaimExpectation } from "./claim.js";
import { CLAIM_ERROR_CATEGORIES, classifyClaimError } from "./claimErrors.js";

const COUNTERFACTUAL = "0xb2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
const RECIPIENT = "0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const ATTACKER = "0x000000000000000000000000000000000000dEaD";
const USDC_MAINNET = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const PAYMASTER = "0x0000000000000000000000000000000000009999";
const AMOUNT = 2_500_000n;

const EXECUTE = parseAbi(["function execute(address dest, uint256 value, bytes func)"]);
const TRANSFER = parseAbi(["function transfer(address to, uint256 amount)"]);

function prepared(
  over: { to?: string; value?: bigint; chainId?: number; paymaster?: string | null } = {},
): PreparedClaim {
  const callData = encodeFunctionData({
    abi: EXECUTE,
    functionName: "execute",
    args: [
      USDC_MAINNET,
      over.value ?? 0n,
      encodeFunctionData({
        abi: TRANSFER,
        functionName: "transfer",
        args: [(over.to ?? RECIPIENT) as `0x${string}`, AMOUNT],
      }),
    ],
  });
  const userOperation = {
    sender: COUNTERFACTUAL,
    nonce: "0x0",
    factory: null,
    factoryData: null,
    callData,
    callGasLimit: "0x186a0",
    verificationGasLimit: "0x30d40",
    preVerificationGas: "0xc350",
    maxFeePerGas: "0x3b9aca00",
    maxPriorityFeePerGas: "0x3b9aca00",
    paymaster: over.paymaster === undefined ? PAYMASTER : over.paymaster,
    paymasterVerificationGasLimit: "0x186a0",
    paymasterPostOpGasLimit: "0xc350",
    paymasterData: "0x",
    signature: "0x",
  };
  const chainId = over.chainId ?? 1;
  return {
    userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, chainId),
    chainId,
    counterfactualAddress: COUNTERFACTUAL,
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    userOperation,
  };
}

const expected: PreparedClaimExpectation = {
  recipient: RECIPIENT,
  counterfactualAddress: COUNTERFACTUAL,
  settlementChainId: 1,
};

describe("checkPreparedClaim", () => {
  it("passes the claim that was asked for, reporting what it moves", () => {
    expect(checkPreparedClaim(prepared(), expected)).toEqual({
      ok: true,
      token: USDC_MAINNET,
      amount: AMOUNT.toString(),
    });
  });

  it("pins token and amount when the caller knows them", () => {
    expect(
      checkPreparedClaim(prepared(), {
        ...expected,
        expectedToken: USDC_MAINNET,
        expectedAmount: AMOUNT,
      }).ok,
    ).toBe(true);
    expect(checkPreparedClaim(prepared(), { ...expected, expectedAmount: 1n }).ok).toBe(false);
  });

  it.each([
    ["the sweep goes to someone else", prepared({ to: ATTACKER }), expected],
    ["the op also moves native value", prepared({ value: 1n }), expected],
    ["the op is unsponsored", prepared({ paymaster: null }), expected],
    ["the op is for another chain", prepared({ chainId: 8453 }), expected],
    [
      "the op spends from another account",
      prepared(),
      { ...expected, counterfactualAddress: RECIPIENT },
    ],
    [
      "the served hash is not the op's",
      { ...prepared(), userOpHash: "0x" + "11".repeat(32) },
      expected,
    ],
    ["the EntryPoint is not the pinned one", { ...prepared(), entryPoint: PAYMASTER }, expected],
  ] as [string, PreparedClaim, PreparedClaimExpectation][])(
    "refuses when %s",
    (_why, served, exp) => {
      const result = checkPreparedClaim(served, exp);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errorCategory).toBe("claim_op_unverified");
    },
  );

  // requireVerified is forced: every gap is a refusal, never a warning.
  it.each([
    ["no userOperation", { ...prepared(), userOperation: undefined }, expected],
    ["no entryPoint", { ...prepared(), entryPoint: undefined }, expected],
    ["no settlement chain to bind to", prepared(), { ...expected, settlementChainId: null }],
  ] as [string, PreparedClaim, PreparedClaimExpectation][])(
    "refuses a gap: %s",
    (_why, served, exp) => {
      const result = checkPreparedClaim(served, exp);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain("Refusing to sign");
    },
  );
});

describe("checkPreparedClaim with fullBalance (Riddler item 535)", () => {
  const full = { ...expected, fullBalance: { announcedAmount: 2_000_000n, liveBalance: AMOUNT } };

  it("accepts the live balance with a matching payoutAmount", () => {
    expect(checkPreparedClaim({ ...prepared(), payoutAmount: String(AMOUNT) }, full)).toEqual({
      ok: true,
      token: expect.any(String),
      amount: String(AMOUNT),
    });
  });

  it("refuses without payoutAmount, or when the account holds more", () => {
    expect(checkPreparedClaim(prepared(), full).ok).toBe(false);
    const more = { ...full, fullBalance: { announcedAmount: 1n, liveBalance: AMOUNT + 1n } };
    const r = checkPreparedClaim({ ...prepared(), payoutAmount: String(AMOUNT) }, more);
    expect(r).toMatchObject({ ok: false, errorCategory: "claim_op_unverified" });
  });
});

describe("checkPreparedSweep", () => {
  const ABI = parseAbi([
    "function executeBatch((address target, uint256 value, bytes data)[] calls)",
    "function transfer(address to, uint256 amount)",
  ]);
  const op = (to: string) => {
    const userOperation = {
      ...prepared().userOperation!,
      callData: encodeFunctionData({
        abi: ABI,
        functionName: "executeBatch",
        args: [
          [
            {
              target: USDC_MAINNET,
              value: 0n,
              data: encodeFunctionData({
                abi: ABI,
                functionName: "transfer",
                args: [to as `0x${string}`, AMOUNT],
              }),
            },
          ],
        ],
      }),
    };
    return {
      userOperation,
      entryPoint: ENTRYPOINT_V08_ADDRESS,
      servedUserOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 1),
      servedChainId: 1,
      expectedChainId: 1,
      senderAddress: COUNTERFACTUAL,
      recipientAddress: RECIPIENT,
      sweep: { calls: [{ token: USDC_MAINNET, amount: String(AMOUNT) }], valueUsd: "2.50" },
      liveBalances: [{ token: USDC_MAINNET, balance: AMOUNT }],
    };
  };

  it("accepts a sweep of the live balance to the recipient", () => {
    expect(checkPreparedSweep(op(RECIPIENT))).toMatchObject({ ok: true, valueUsd: "2.50" });
  });

  it("refuses a sweep to another address as claim_op_unverified with its code", () => {
    expect(checkPreparedSweep(op(ATTACKER))).toMatchObject({
      ok: false,
      errorCategory: "claim_op_unverified",
      code: "wrong_recipient",
    });
  });
});

describe("classifyClaimError", () => {
  it.each([
    ["payout_balance_short", 422, { balance: "999999", to_amount: "1000000" }],
    ["sweep_below_minimum", 422, { value_usd: "0.40", min_usd: "1.00" }],
    ["sweep_nothing_to_move", 422, {}],
    ["sweep_requires_claim", 409, {}],
  ] as const)("%s (%d) by its code, with details", (category, status, details) => {
    const result = {
      ok: false as const,
      error: "x",
      status,
      errorCategory: category,
      body: { details },
    };
    expect(classifyClaimError(result)).toEqual({ category, status, retryable: false, details });
  });

  it("reads the body's code when the call named no errorCategory", () => {
    const r = classifyClaimError({
      ok: false,
      error: "x",
      status: 409,
      body: { code: "sweep_requires_claim" },
    });
    expect(r).toMatchObject({ category: "sweep_requires_claim", details: null });
  });

  it.each([
    "payout_balance_unavailable",
    "sweep_balances_unavailable",
    "sweep_gas_unpriced",
  ] as const)("service_unavailable with reason %s is retryable", (reason) => {
    const details = { reason, retry_after: 5 };
    expect(
      classifyClaimError({
        ok: false,
        error: "x",
        status: 503,
        errorCategory: "service_unavailable",
        body: { details },
      }),
    ).toEqual({ category: reason, status: 503, retryable: true, details });
  });

  it("is null for success, an unknown code or reason, none, or an inherited key", () => {
    expect(classifyClaimError({ ok: true, data: {} })).toBeNull();
    expect(
      classifyClaimError({ ok: false, error: "x", errorCategory: "claim_pending" }),
    ).toBeNull();
    expect(classifyClaimError({ ok: false, error: "x" })).toBeNull();
    expect(classifyClaimError({ ok: false, error: "x", errorCategory: "constructor" })).toBeNull();
    expect(
      classifyClaimError({ ok: false, error: "x", errorCategory: "service_unavailable" }),
    ).toBeNull();
    expect(
      classifyClaimError({
        ok: false,
        error: "x",
        errorCategory: "service_unavailable",
        body: { details: { reason: "account_probe_unavailable" } },
      }),
    ).toBeNull();
    // A transient reason is never read as a permanent code, nor the reverse.
    expect(
      classifyClaimError({ ok: false, error: "x", errorCategory: "sweep_gas_unpriced" }),
    ).toBeNull();
  });

  it("lists exactly the item-535 categories", () => {
    expect([...CLAIM_ERROR_CATEGORIES].sort()).toEqual([
      "payout_balance_short",
      "payout_balance_unavailable",
      "sweep_balances_unavailable",
      "sweep_below_minimum",
      "sweep_gas_unpriced",
      "sweep_nothing_to_move",
      "sweep_requires_claim",
    ]);
  });
});
