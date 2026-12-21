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
import { classifyClaimError } from "./claimErrors.js";
import { CLAIM_ERROR_CATEGORIES } from "./shared/claimErrors.js";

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

describe("classifyClaimError (the Worker's item 535 categories)", () => {
  const fail = (errorCategory: string, status: number, body?: unknown) =>
    ({ ok: false, error: "x", status, errorCategory, body }) as const;

  it("reads balance and to_amount on claim_payout_balance_short", () => {
    const details = { balance: "999999", to_amount: "1000000" };
    expect(
      classifyClaimError(fail("claim_payout_balance_short", 422, { error: "x", details })),
    ).toEqual({ category: "claim_payout_balance_short", retryable: false, details });
  });

  it("reads value_usd and min_usd on claim_sweep_below_minimum", () => {
    const details = { value_usd: "0.40", min_usd: "1.00" };
    expect(
      classifyClaimError(fail("claim_sweep_below_minimum", 422, { error: "x", details })),
    ).toEqual({ category: "claim_sweep_below_minimum", retryable: false, details });
  });

  it.each([
    ["claim_sweep_requires_claim", 409, false],
    ["claim_sweep_nothing_to_move", 422, false],
    ["claim_sweep_unavailable", 503, true],
  ] as const)("%s carries no details", (category, status, retryable) => {
    expect(classifyClaimError(fail(category, status, { error: "x" }))).toEqual({
      category,
      retryable,
      details: null,
    });
  });

  it("drops details that are absent, malformed or another category's", () => {
    const wrong = { details: { value_usd: "0.40", min_usd: "1.00" } };
    expect(classifyClaimError(fail("claim_payout_balance_short", 422, wrong))?.details).toBeNull();
    const hex = { details: { balance: "0x10", to_amount: "16" } };
    expect(classifyClaimError(fail("claim_payout_balance_short", 422, hex))?.details).toBeNull();
    const extra = { details: { balance: "1", to_amount: "2", note: "x" } };
    expect(classifyClaimError(fail("claim_payout_balance_short", 422, extra))?.details).toBeNull();
    expect(classifyClaimError(fail("claim_sweep_below_minimum", 422))?.details).toBeNull();
  });

  it("is null for success, Riddler's raw codes, other Worker categories and inherited keys", () => {
    expect(classifyClaimError({ ok: true, data: {} })).toBeNull();
    expect(classifyClaimError({ ok: false, error: "x" })).toBeNull();
    for (const c of [
      "payout_balance_short",
      "sweep_requires_claim",
      "service_unavailable",
      "claim_pending",
      "claim_service_unavailable",
      "constructor",
    ])
      expect(classifyClaimError(fail(c, 422))).toBeNull();
  });

  it("every item 535 category is in the Worker vocabulary", () => {
    for (const c of [
      "claim_payout_balance_short",
      "claim_sweep_requires_claim",
      "claim_sweep_below_minimum",
      "claim_sweep_nothing_to_move",
      "claim_sweep_unavailable",
    ])
      expect(CLAIM_ERROR_CATEGORIES.options).toContain(c);
  });
});
