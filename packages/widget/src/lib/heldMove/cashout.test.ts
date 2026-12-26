import { describe, expect, it, vi } from "vitest";
import {
  parseAbi,
  decodeFunctionData,
  encodeFunctionData,
  recoverAddress,
  keccak256,
  stringToBytes,
  type Hex,
} from "viem";
import {
  computeUserOpHash,
  deriveStealthKeys,
  ENTRYPOINT_V08_ADDRESS,
  type UserOperationV08,
} from "@xochi/signer";
import { HELD_MOVE_7702_DELEGATES, TRUSTED_ERC20_PAYMASTERS } from "@xochi/client";
import { getContracts, getGatingServiceAddress } from "@zkp2p/sdk";
import vectors from "../../ramp/peer/fixtures/peer-maker-calldata.json";
import riddler from "./fixtures/held_cashout.json";
import { peerConfiguration } from "../../ramp/peer/discovery.js";
import { heldMoveStub, type StubOptions } from "../../test/heldMoveStub.js";
import { privateDestination, type HeldPayment } from "../restealth.js";
import {
  cashoutCalls,
  cashoutChallenge,
  createDepositData,
  intentRange,
  quoteCashout,
  sellable,
  sendCashout,
  verifyCashout,
  type SaleTerms,
} from "./cashout.js";
import { createHeldMoveClient } from "./client.js";
import { signChallenge } from "./proof.js";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SOURCE = "0x2222222222222222222222222222222222222222";
const EVIL = "0x00000000000000000000000000000000deadbeef";
const keys = deriveStealthKeys(`0x${"1b".repeat(65)}`);
const row: HeldPayment = {
  chainId: 8453,
  address: privateDestination(keys, SOURCE).toLowerCase(),
  source: SOURCE,
  token: USDC,
  amount: 20_000_000n,
};
const config = peerConfiguration();
const terms: SaleTerms = {
  escrow: config.escrow as Hex,
  paymentMethod: config.rails.revolut!.paymentMethodHash as Hex,
  payeeDetails: `0x${"33".repeat(32)}`,
  gatingService: getGatingServiceAddress(8453, "production"),
  currency: config.currencyHash as Hex,
  amount: 19_650_000n,
  minConversionRate: 10n ** 18n,
  intentMin: 1_000_000n,
  intentMax: 5_000_000n,
  intentGuardian: getContracts(8453, "production").addresses.intentGuardian as Hex,
};

function setup(options: Partial<StubOptions> = {}) {
  const stub = heldMoveStub({ balance: row.amount, remaining: 15_000_000n, ...options });
  const deps = {
    client: createHeldMoveClient(stub.post),
    balance: async () => row.amount,
    blockNumber: async () => 50n,
    trustedDelegates: (chainId: number) => HELD_MOVE_7702_DELEGATES[chainId] ?? [],
    paymasters: (chainId: number) => TRUSTED_ERC20_PAYMASTERS[chainId] ?? [],
    now: () => 1_766_000_000_000,
    sleep: vi.fn(async () => undefined),
  };
  return { stub, deps };
}
const open = { kind: "open" as const, terms };
const withdraw = {
  kind: "withdraw" as const,
  escrow: terms.escrow,
  depositId: 123n,
  returnable: 15_000_000n,
};

const ACCOUNT_ABI = parseAbi([
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);
type Calls = { target: Hex; value: bigint; data: Hex }[];
/** Serves the op with its calls changed and its hash made to match, as a dishonest server would. */
const recalled = (change: (calls: Calls) => Calls) => (body: Record<string, unknown>) => {
  const op = body.userOperation as UserOperationV08;
  const { args } = decodeFunctionData({ abi: ACCOUNT_ABI, data: op.callData as Hex });
  const userOperation = {
    ...op,
    callData: encodeFunctionData({
      abi: ACCOUNT_ABI,
      functionName: "executeBatch",
      args: [change(args[0].map((call) => ({ ...call })))],
    }),
  };
  return {
    ...body,
    userOperation,
    userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 8453),
  };
};
const ESCROW_ABI = getContracts(8453, "production").abis.escrowV2!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Deposit = any;
const redeposited = (change: (deposit: Deposit) => void) =>
  recalled((calls) => {
    const last = calls[2]!;
    const decoded = decodeFunctionData({ abi: ESCROW_ABI, data: last.data });
    const deposit = structuredClone(decoded.args![0]) as Deposit;
    change(deposit);
    last.data = encodeFunctionData({
      abi: ESCROW_ABI,
      functionName: "createDeposit",
      args: [deposit],
    });
    return calls;
  });

describe("createDeposit calldata", () => {
  it.each(vectors.cases.filter((c) => c.action === "create_deposit"))(
    "is Peer's own for $amount, less its attribution suffix",
    ({ amount, terms: t, transaction }) => {
      const data = createDepositData(USDC, {
        ...terms,
        amount: BigInt(amount),
        minConversionRate: BigInt(t!.conversionRate),
        intentMin: BigInt(t!.minimum),
        intentMax: BigInt(t!.maximum),
      });
      expect(transaction.data.startsWith(data)).toBe(true);
      // What is left is ERC-8021 attribution, which would publicly mark the sale.
      const suffix = transaction.data.slice(data.length);
      expect(suffix).toMatch(/^(?:[0-9a-f]{2})+$/);
      expect(suffix.endsWith("80218021802180218021802180218021")).toBe(true);
    },
  );
});

// Riddler's own test vectors, copied unchanged (test/support/vectors/held_cashout.json there).
describe("Riddler's vectors", () => {
  const { sale } = riddler;
  const held: HeldPayment = {
    chainId: riddler.chainId,
    address: riddler.heldAddress,
    source: SOURCE,
    token: riddler.token,
    amount: 101_000_000n,
  };
  const action = {
    open: {
      kind: "open",
      balance: held.amount,
      block: 50n,
      terms: {
        escrow: sale.escrow as Hex,
        paymentMethod: sale.paymentMethod as Hex,
        payeeDetails: sale.payeeDetails as Hex,
        gatingService: sale.gatingService as Hex,
        currency: sale.currency as Hex,
        amount: BigInt(sale.amount),
        minConversionRate: BigInt(sale.minConversionRate),
        intentMin: BigInt(sale.intentMin),
        intentMax: BigInt(sale.intentMax),
        intentGuardian: sale.intentGuardian as Hex,
      },
    },
    withdraw: {
      kind: "withdraw",
      escrow: sale.escrow as Hex,
      depositId: BigInt(riddler.withdraw.depositId),
      returnable: 0n,
    },
  } as const;

  it.each(["open", "withdraw"] as const)("proves an %s with the same bytes", async (kind) => {
    const { text, digest, signature } = riddler[kind];
    expect(cashoutChallenge(held, action[kind], riddler.issuedAt)).toBe(text);
    expect(keccak256(stringToBytes(text))).toBe(digest);
    expect(await signChallenge(riddler.privateKey as Hex, text)).toBe(signature);
  });

  it("makes the same calls", () => {
    const { calldata } = riddler;
    const calls = (kind: "open" | "withdraw") =>
      cashoutCalls(riddler.token, action[kind], { feeCap: 1n }, EVIL)
        .slice(1)
        .map(({ target, value, data }) => [target, value, data]);
    expect(createDepositData(riddler.token, action.open.terms)).toBe(calldata.createDeposit);
    expect(calls("open")).toEqual([
      [riddler.token, 0n, calldata.approveEscrow],
      [sale.escrow, 0n, calldata.createDeposit],
    ]);
    expect(calls("withdraw")).toEqual([[sale.escrow, 0n, calldata.withdrawDeposit]]);
  });
});

describe("held cash-out", () => {
  it("proves the address, checks the op, then signs exactly it", async () => {
    const { stub, deps } = setup();
    const quoted = await quoteCashout(row, open, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    const [request] = stub.requests.cashout;
    expect(request).toMatchObject({ chainId: 8453, heldAddress: row.address, action: "open" });
    const signer = await recoverAddress({
      hash: keccak256(
        stringToBytes(cashoutChallenge(row, quoted.quote.action, request!.proofIssuedAt)),
      ),
      signature: request!.ownershipProof as Hex,
    });
    expect(signer.toLowerCase()).toBe(row.address);
    expect(await sendCashout(quoted.quote, keys, deps)).toMatchObject({ status: "landed" });
    const [submit] = stub.requests.submit;
    const opSigner = await recoverAddress({
      hash: quoted.quote.prepared.userOpHash as Hex,
      signature: submit!.signature as Hex,
    });
    expect(opSigner.toLowerCase()).toBe(row.address);
  });

  const TAMPERED: Record<string, StubOptions["serve"]> = {
    "another escrow": recalled((calls) => [calls[0]!, calls[1]!, { ...calls[2]!, target: EVIL }]),
    "an approve to someone else": recalled((calls) => [
      calls[0]!,
      {
        ...calls[1]!,
        data: calls[1]!.data.replace(terms.escrow.slice(2).toLowerCase(), EVIL.slice(2)) as Hex,
      },
      calls[2]!,
    ]),
    "an extra call": recalled((calls) => [...calls, calls[0]!]),
    "a smaller amount": redeposited((d) => (d.amount -= 1n)),
    "another payout hash": redeposited(
      (d) => (d.paymentMethodData[0].payeeDetails = `0x${"44".repeat(32)}`),
    ),
    "another gating service": redeposited(
      (d) => (d.paymentMethodData[0].intentGatingService = EVIL),
    ),
    "another app": redeposited(
      (d) => (d.paymentMethods[0] = config.rails.zelle!.paymentMethodHash),
    ),
    "another currency": redeposited((d) => (d.currencies[0][0].code = `0x${"55".repeat(32)}`)),
    "a lower rate": redeposited((d) => (d.currencies[0][0].minConversionRate -= 1n)),
    "an oracle rate": redeposited((d) => (d.currencies[0][0].oracleRateConfig.adapter = EVIL)),
    "a deposit delegate": redeposited((d) => (d.delegate = EVIL)),
    "another guardian": redeposited((d) => (d.intentGuardian = EVIL)),
    "another range": redeposited((d) => (d.intentAmountRange.min = 1n)),
    "another account delegate": (body) => {
      const op = body.userOperation as UserOperationV08;
      const userOperation = { ...op, eip7702Auth: { ...op.eip7702Auth!, address: EVIL } };
      return {
        ...body,
        userOperation,
        userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 8453),
      };
    },
    "another hash": (body) => ({ ...body, userOpHash: `0x${"66".repeat(32)}` }),
  };
  it.each(Object.entries(TAMPERED))("refuses %s", async (_name, serve) => {
    const { stub, deps } = setup({ serve });
    expect(await quoteCashout(row, open, keys, deps)).toMatchObject({ ok: false });
    expect(stub.requests.submit).toEqual([]);
  });

  it("refuses a fee over its ceiling, or an amount the terms or the balance can't hold", async () => {
    const at = async (options: Partial<StubOptions>, change: Partial<SaleTerms> = {}) =>
      (
        await quoteCashout(
          row,
          { ...open, terms: { ...terms, ...change } },
          keys,
          setup(options).deps,
        )
      ).ok;
    expect(await at({ feeCap: 250_000n })).toBe(true);
    expect(await at({ feeCap: 250_001n })).toBe(false);
    expect(await at({}, { intentMin: 19_650_001n })).toBe(false);
    expect(await at({ feeCap: 10_000n }, { amount: 19_990_001n })).toBe(false);
  });

  it.each([null, undefined])("refuses an open whose validUntil is %s", async (validUntil) => {
    const { stub, deps } = setup({ serve: (body) => ({ ...body, validUntil }) });
    expect((await quoteCashout(row, open, keys, deps)).ok).toBe(false);
    expect((await quoteCashout(row, withdraw, keys, deps)).ok).toBe(true);
    expect(stub.requests.submit).toEqual([]);
  });

  it("leaves the largest fee and the reserve behind, and keeps buyers' parts to a 20th", () => {
    expect(sellable(20_000_000n, 100_000n)).toBe(19_650_000n);
    // Under $5 the fee ceiling is 5% of the balance.
    expect(sellable(2_000_000n, 100_000n)).toBe(1_800_000n);
    expect(sellable(100_000n, 100_000n)).toBe(0n);
    expect(intentRange(19_650_000n, { min: 100_000n, max: 5_000_000n })).toEqual({
      intentMin: 1_000_000n,
      intentMax: 5_000_000n,
    });
    expect(intentRange(200_000_001n, { min: 1n, max: 5_000_000n })).toEqual({
      intentMin: 10_000_001n,
      intentMax: 10_000_001n,
    });
  });

  it("does not sign a quote changed after it was checked", async () => {
    const { stub, deps } = setup();
    const quoted = await quoteCashout(row, open, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    const changed = {
      ...quoted.quote,
      action: {
        ...open,
        balance: row.amount,
        block: 50n,
        terms: { ...terms, minConversionRate: 2n },
      },
    };
    expect(await sendCashout(changed, keys, deps)).toEqual({ status: "failed" });
    expect(stub.requests.submit).toEqual([]);
  });

  const answers = (...served: [number, string][]) => ({
    serveSubmit: (attempt: number) => {
      const [status, code] = served[attempt]!;
      return { status, body: { success: false, error: "refused", error_category: code } };
    },
  });
  const GONE = [410, "prepare_expired"] as [number, string];
  it.each([
    ["an open", open, [GONE], "pending"],
    ["an open never sent before", open, [[503, "temporarily_unavailable"], GONE], "pending"],
    ["a withdraw", withdraw, [GONE], "failed"],
    ["a withdraw maybe sent", withdraw, [[503, "claim_service_unavailable"], GONE], "expired"],
  ] as const)("reads a 410 on %s as %s", async (_name, action, served, status) => {
    const { deps } = setup(answers(...(served as unknown as [number, string][])));
    const quoted = await quoteCashout(row, action, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendCashout(quoted.quote, keys, deps)).toEqual({ status });
  });

  it("withdraws one named sale, and nothing else", async () => {
    const { stub, deps } = setup();
    const quoted = await quoteCashout(row, withdraw, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(stub.requests.cashout[0]).toMatchObject({
      action: "withdraw",
      escrow: terms.escrow.toLowerCase(),
      depositId: "123",
    });
    expect(
      verifyCashout({ ...quoted.quote, action: { ...withdraw, depositId: 124n } }, deps).ok,
    ).toBe(false);
    const at = async (feeCap: bigint, returnable: bigint) =>
      (await quoteCashout(row, { ...withdraw, returnable }, keys, setup({ feeCap }).deps)).ok;
    expect(await at(250_000n, 15_000_000n)).toBe(true);
    expect(await at(250_001n, 15_000_000n)).toBe(false);
    // Nothing returnable yet: closing the sale to new buyers still costs a small fee.
    expect(await at(50_000n, 0n)).toBe(true);
    expect(await at(50_001n, 0n)).toBe(false);
  });
});
