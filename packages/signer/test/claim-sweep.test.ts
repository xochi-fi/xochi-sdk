// Unit checks for Riddler item 535 beyond the spec vectors (`claim-sweep-vectors.test.ts`):
// the sweep proof helper's refusals, the batch decoder, the inputs `verifySweepUserOp`
// validates, and the full-balance wrappers around the two claim verifiers.

import { describe, it, expect } from "vitest";
import { ethers } from "ethers";
import {
  computeUserOpHash,
  decodeExecuteBatch,
  decodeNativeTransferExecute,
  ENTRYPOINT_V08_ADDRESS,
  signClaimSweepProof,
  SWEEP_NATIVE_TOKEN,
  UserOperationError,
  verifyClaimUserOp,
  verifyFullBalanceClaimUserOp,
  verifyFullBalanceEip7702ClaimUserOp,
  verifySweepUserOp,
  type UserOperationV08,
  type VerifySweepUserOpParams,
} from "@xochi/signer";

const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const COUNTERFACTUAL = "0xb2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
const RECIPIENT = "0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

const ABI = new ethers.Interface([
  "function execute(address dest, uint256 value, bytes func)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
  "function transfer(address to, uint256 amount)",
]);

describe("signClaimSweepProof", () => {
  const params = {
    chainId: 8453,
    counterfactualAddress: COUNTERFACTUAL,
    recipientAddress: RECIPIENT,
    issuedAt: 1788400000,
  };

  it("refuses a zero, self or malformed recipient before signing", () => {
    for (const recipientAddress of [
      "0x0000000000000000000000000000000000000000",
      COUNTERFACTUAL.toUpperCase().replace("0X", "0x"),
      "0x1234",
      "",
    ]) {
      expect(() => signClaimSweepProof(KEY, { ...params, recipientAddress })).toThrow(
        /refusing to sign|moves nothing|burns/,
      );
    }
  });

  it("refuses a malformed counterfactual", () => {
    expect(() =>
      signClaimSweepProof(KEY, { ...params, counterfactualAddress: "not-an-address" }),
    ).toThrow(/counterfactualAddress/);
  });

  it("refuses an invalid key", () => {
    expect(() => signClaimSweepProof("0x00", params)).toThrow();
  });
});

describe("decodeExecuteBatch / decodeNativeTransferExecute", () => {
  it("round-trips a batch", () => {
    const data = ABI.encodeFunctionData("executeBatch", [
      [
        [USDC, 0n, ABI.encodeFunctionData("transfer", [RECIPIENT, 5n])],
        [RECIPIENT, 7n, "0x"],
      ],
    ]);
    const calls = decodeExecuteBatch(data);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ target: ethers.getAddress(RECIPIENT), value: 7n, data: "0x" });
  });

  it("refuses another selector and undecodable bytes", () => {
    expect(() => decodeExecuteBatch("0xb61d27f6")).toThrow(UserOperationError);
    expect(() => decodeExecuteBatch("0x34fcd5be00")).toThrow(UserOperationError);
    expect(() => decodeExecuteBatch(42)).toThrow(UserOperationError);
  });

  it("decodes a native execute and refuses one with an inner call", () => {
    expect(
      decodeNativeTransferExecute(ABI.encodeFunctionData("execute", [RECIPIENT, 9n, "0x"])),
    ).toEqual({ to: ethers.getAddress(RECIPIENT), amount: 9n });
    expect(() =>
      decodeNativeTransferExecute(ABI.encodeFunctionData("execute", [RECIPIENT, 9n, "0x00"])),
    ).toThrow(UserOperationError);
  });
});

const sponsored = (callData: string, sender = COUNTERFACTUAL): UserOperationV08 => ({
  sender,
  nonce: "0x1",
  factory: null,
  factoryData: "0x",
  callData,
  callGasLimit: "0x50000",
  verificationGasLimit: "0x30000",
  preVerificationGas: "0x10000",
  maxFeePerGas: "0x3b9aca00",
  maxPriorityFeePerGas: "0x5f5e100",
  paymaster: "0x3333333333333333333333333333333333333333",
  paymasterVerificationGasLimit: "0x8000",
  paymasterPostOpGasLimit: "0x1",
  paymasterData: "0x",
  signature: "0x",
});

describe("verifySweepUserOp input validation", () => {
  const op = sponsored(
    ABI.encodeFunctionData("executeBatch", [
      [
        [USDC, 0n, ABI.encodeFunctionData("transfer", [RECIPIENT, 5n])],
        [RECIPIENT, 7n, "0x"],
      ],
    ]),
  );
  const good = (): VerifySweepUserOpParams => ({
    userOperation: op,
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    servedUserOpHash: computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, 8453),
    servedChainId: 8453,
    expectedChainId: 8453,
    senderAddress: COUNTERFACTUAL,
    recipientAddress: RECIPIENT,
    sweep: {
      calls: [
        { token: USDC, amount: "5" },
        { token: SWEEP_NATIVE_TOKEN, amount: "7" },
      ],
      valueUsd: "0.01",
    },
    liveBalances: [
      { token: USDC, balance: 5n },
      { token: SWEEP_NATIVE_TOKEN, balance: 7n },
    ],
  });

  it("accepts the base case and echoes valueUsd unchecked", () => {
    expect(verifySweepUserOp(good())).toEqual({
      ok: true,
      calls: [
        { token: USDC, amount: 5n },
        { token: SWEEP_NATIVE_TOKEN, amount: 7n },
      ],
      valueUsd: "0.01",
    });
  });

  it.each([
    ["no sweep object", { sweep: undefined }, "bad_sweep"],
    ["calls not an array", { sweep: { calls: "x" } }, "bad_sweep"],
    ["non-decimal amount", { sweep: { calls: [{ token: USDC, amount: "0x5" }] } }, "bad_sweep"],
    ["numeric amount", { sweep: { calls: [{ token: USDC, amount: 5 }] } }, "bad_sweep"],
    ["token not an address", { sweep: { calls: [{ token: "usdc", amount: "5" }] } }, "bad_sweep"],
    [
      "duplicate live balance",
      {
        liveBalances: [
          { token: USDC, balance: 5n },
          { token: USDC.toUpperCase().replace("0X", "0x"), balance: 5n },
        ],
      },
      "bad_balances",
    ],
    ["negative live balance", { liveBalances: [{ token: USDC, balance: -1n }] }, "bad_balances"],
    [
      "live balance as a string",
      { liveBalances: [{ token: USDC, balance: "5" as unknown as bigint }] },
      "bad_balances",
    ],
    ["entryPoint absent", { entryPoint: undefined }, "no_op"],
  ] as const)("%s refuses %s", (_name, over, code) => {
    expect(verifySweepUserOp({ ...good(), ...over } as VerifySweepUserOpParams)).toMatchObject({
      ok: false,
      code,
    });
  });

  it("refuses an op carrying an EIP-7702 authorization", () => {
    const authed = {
      ...op,
      eip7702Auth: { address: RECIPIENT, chainId: "0x2105", nonce: "0x0" },
    } as UserOperationV08;
    expect(
      verifySweepUserOp({
        ...good(),
        userOperation: authed,
        servedUserOpHash: computeUserOpHash(authed, ENTRYPOINT_V08_ADDRESS, 8453),
      }),
    ).toMatchObject({ ok: false, code: "account_code" });
  });
});

describe("full-balance claim wrappers", () => {
  const AMOUNT = 1_000_123n;
  const callData = ABI.encodeFunctionData("execute", [
    USDC,
    0n,
    ABI.encodeFunctionData("transfer", [RECIPIENT, AMOUNT]),
  ]);

  describe("verifyFullBalanceEip7702ClaimUserOp (already delegated P')", () => {
    const owner = new ethers.Wallet(KEY).address;
    const op = sponsored(callData, owner);
    const base = {
      userOperation: op,
      entryPoint: ENTRYPOINT_V08_ADDRESS,
      servedUserOpHash: computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, 8453),
      servedChainId: 8453,
      expectedChainId: 8453,
      stealthAddress: owner,
      recipientAddress: RECIPIENT,
      expectedOwner: owner,
      trustedDelegates: [],
      announced: { token: USDC },
      servedPayoutAmount: String(AMOUNT),
      fullBalance: { announcedAmount: 1_000_000n, liveBalance: AMOUNT },
    };

    it("accepts the live balance above the announced amount", () => {
      const r = verifyFullBalanceEip7702ClaimUserOp(base);
      expect(r).toMatchObject({ ok: true, decoded: { token: expect.any(String), amount: AMOUNT } });
    });

    it.each([
      [
        "a different live balance",
        { fullBalance: { announcedAmount: 1n, liveBalance: AMOUNT + 1n } },
      ],
      [
        "a balance below the announced amount",
        { fullBalance: { announcedAmount: AMOUNT + 1n, liveBalance: AMOUNT } },
      ],
      ["a zero announced amount", { fullBalance: { announcedAmount: 0n, liveBalance: AMOUNT } }],
      ["an unreadable live balance", { fullBalance: { announcedAmount: 1n, liveBalance: "lots" } }],
      ["no payoutAmount", { servedPayoutAmount: undefined }],
      ["a hex payoutAmount", { servedPayoutAmount: "0xf42bb" }],
    ] as const)("refuses %s", (_name, over) => {
      expect(verifyFullBalanceEip7702ClaimUserOp({ ...base, ...over } as typeof base).ok).toBe(
        false,
      );
    });
  });

  describe("verifyFullBalanceClaimUserOp (SimpleAccount)", () => {
    // Riddler's sponsored claim vector (see claim-verify.test.ts), paying 1000000 USDC on L1.
    const SENDER = "0xdfca25a7250bafac013c3bb9a3640c781e95765e";
    const L1_RECIPIENT = "0xe9674277e85d7e5ddf1340dce118d1b887bee727";
    const L1_USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    const OWNER = "0xee933252c346fd09e81df6eb1d6b4824c92268c5";
    const FACTORY = "0x13E9ed32155810FDbd067D4522C492D6f68E5944";
    const op: UserOperationV08 = {
      ...sponsored(
        ABI.encodeFunctionData("execute", [
          L1_USDC,
          0n,
          ABI.encodeFunctionData("transfer", [L1_RECIPIENT, 1_000_000n]),
        ]),
        SENDER,
      ),
      factory: FACTORY,
      factoryData:
        "0x5fbfb9cf" +
        ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [OWNER, 0x40n]).slice(2),
    };
    const base = {
      userOperation: op,
      entryPoint: ENTRYPOINT_V08_ADDRESS,
      servedUserOpHash: computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, 1),
      servedChainId: 1,
      expectedChainId: 1,
      counterfactualAddress: SENDER,
      recipientAddress: L1_RECIPIENT,
      expectedOwner: OWNER,
      announced: { token: L1_USDC, factory: FACTORY.toLowerCase(), salt: 0x40n },
      servedPayoutAmount: "1000000",
      fullBalance: { announcedAmount: 1_000_000n, liveBalance: 1_000_000n },
    };

    it("accepts, and the default verifier still accepts the same op", () => {
      expect(verifyFullBalanceClaimUserOp(base).ok).toBe(true);
      expect(verifyClaimUserOp(base).ok).toBe(true);
    });

    it("refuses when the account holds more than the op moves", () => {
      const r = verifyFullBalanceClaimUserOp({
        ...base,
        fullBalance: { announcedAmount: 1_000_000n, liveBalance: 1_000_001n },
      });
      expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/live balance/) });
    });
  });
});
