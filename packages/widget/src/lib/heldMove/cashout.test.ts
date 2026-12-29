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
import { getContracts, getGatingServiceAddress, resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import vectors from "../../ramp/peer/fixtures/peer-maker-calldata.json";
import riddler from "./fixtures/held_cashout.json";
import { peerConfiguration } from "../../ramp/peer/discovery.js";
import { CASHOUT_MARKETS } from "../../ramp/peer/cashoutMarket.js";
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
  withdrawFeeMax,
  type CashoutAction,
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
  currency: resolveFiatCurrencyBytes32("USD") as Hex,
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
const open = { kind: "open" as const, terms, reserve: 100_000n };
const withdraw = {
  kind: "withdraw" as const,
  escrow: terms.escrow,
  depositId: 123n,
  feeMax: 250_000n,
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
      reserve: 100_000n,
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
      feeMax: BigInt(riddler.executeBatch.feeCap),
    },
  } as const;
  const live = riddler.market;
  const market = {
    ...CASHOUT_MARKETS[8453].feeds.EUR,
    adapter: CASHOUT_MARKETS[8453].adapter,
    spreadBps: live.sale.spreadBps,
    maxStaleness: live.sale.maxStaleness,
  };
  const marketOpen = (change: Partial<typeof market> = {}) => ({
    ...action.open,
    terms: {
      ...action.open.terms,
      paymentMethod: live.sale.paymentMethod as Hex,
      payeeDetails: live.sale.payeeDetails as Hex,
      currency: live.sale.currency as Hex,
      amount: BigInt(live.sale.amount),
      minConversionRate: BigInt(live.sale.minConversionRate),
      intentMin: BigInt(live.sale.intentMin),
      intentMax: BigInt(live.sale.intentMax),
      market: { ...market, ...change },
    },
  });
  /** A whole op of Riddler's, checked as if it had just been served. */
  const checked = (wanted: CashoutAction, callData: string) => {
    const { paymaster, feeCap } = riddler.executeBatch;
    const userOperation = {
      sender: riddler.heldAddress,
      nonce: "0x0",
      callData,
      callGasLimit: "0x1",
      verificationGasLimit: "0x1",
      preVerificationGas: "0x1",
      maxFeePerGas: "0x1",
      maxPriorityFeePerGas: "0x1",
      signature: "0x",
      paymaster,
      paymasterVerificationGasLimit: "0x1",
      paymasterPostOpGasLimit: "0x1",
      paymasterData: "0x",
    } as UserOperationV08;
    const prepared = {
      userOpHash: computeUserOpHash(userOperation, ENTRYPOINT_V08_ADDRESS, 8453),
      chainId: 8453,
      entryPoint: ENTRYPOINT_V08_ADDRESS,
      userOperation: { ...userOperation },
      mode: "self_pay" as const,
      amountOut: BigInt(sale.amount),
      feeCap: BigInt(feeCap),
      validUntil: riddler.issuedAt + 600,
    };
    return verifyCashout({ row: held, action: wanted, prepared }, setup().deps);
  };

  it("proves a market sale with the same bytes, on the pinned adapter and feed", async () => {
    const { text, digest, signature, details } = live.open;
    expect(cashoutChallenge(held, marketOpen(), riddler.issuedAt)).toBe(text);
    expect(text).toContain(details);
    expect(keccak256(stringToBytes(text))).toBe(digest);
    expect(await signChallenge(riddler.privateKey as Hex, text)).toBe(signature);
    const { spreadBps } = live.negativeSpread;
    expect(cashoutChallenge(held, marketOpen({ spreadBps }), riddler.issuedAt)).toContain(
      live.negativeSpread.details,
    );
  });

  it("asks for a market sale in the same fields", async () => {
    const { stub, deps } = setup();
    const { terms: sold, reserve } = marketOpen();
    const wanted = { kind: "open" as const, terms: sold, reserve };
    await quoteCashout(row, wanted, keys, { ...deps, balance: async () => held.amount });
    expect(stub.requests.cashout).toMatchObject([{ action: "open" }]);
    expect((stub.requests.cashout[0] as { sale: unknown }).sale).toEqual(live.sale);
  });

  it("accepts exactly a market sale's whole op", () => {
    expect(createDepositData(riddler.token, marketOpen().terms)).toBe(live.createDeposit);
    expect(checked(marketOpen(), live.executeBatch)).toEqual({ ok: true, authorization: null });
    for (const change of [
      { adapter: EVIL },
      { feed: EVIL },
      { invert: false },
      { spreadBps: 0 },
      { maxStaleness: market.maxStaleness + 1 },
    ] as Partial<typeof market>[])
      expect(checked(marketOpen(change), live.executeBatch), JSON.stringify(change)).toEqual({
        ok: false,
        reason: "op does something else",
      });
    // Neither kind passes for the other.
    const { market: _live, ...fixed } = marketOpen().terms;
    expect(checked({ ...action.open, terms: fixed }, live.executeBatch).ok).toBe(false);
  });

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

  it.each(["open", "withdraw"] as const)("accepts exactly its whole %s op", (kind) => {
    const { args } = decodeFunctionData({
      abi: ACCOUNT_ABI,
      data: riddler.executeBatch[kind] as Hex,
    });
    expect(checked(action[kind], riddler.executeBatch[kind])).toEqual({
      ok: true,
      authorization: null,
    });
    const more = encodeFunctionData({
      abi: ACCOUNT_ABI,
      functionName: "executeBatch",
      args: [[...args[0], args[0][0]!]],
    });
    expect(checked(action[kind], more)).toEqual({ ok: false, reason: "op does something else" });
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

  it("refuses a fee that eats the reserve, or an amount the terms or the balance can't hold", async () => {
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
    expect(await at({ feeCap: 10_000n }, { amount: 19_890_000n })).toBe(true);
    expect(await at({ feeCap: 10_000n }, { amount: 19_890_001n })).toBe(false);
  });

  const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => ({
    status,
    body: { success: false, error: "refused", error_category: code, details, ...details },
  });
  /** The stub, with its first prepares answered by `served` instead. */
  const refusing = (...served: ReturnType<typeof refuse>[]) => {
    const { stub, deps } = setup();
    const prepares: unknown[] = [];
    const client = createHeldMoveClient(async (path, body) => {
      prepares.push(body);
      return served[prepares.length - 1] ?? stub.post(path, body);
    });
    return { prepares, deps: { ...deps, client } };
  };
  const UNSEEN = refuse(503, "temporarily_unavailable", { retryAfter: 5 });

  it.each([
    ["a Withdraw", withdraw],
    ["an open", open],
  ] as const)("asks again, with the same proof, for %s refused for now", async (_name, action) => {
    const { prepares, deps } = refusing(UNSEEN, UNSEEN);
    expect((await quoteCashout(row, action, keys, deps)).ok).toBe(true);
    expect(prepares).toHaveLength(3);
    expect(new Set(prepares.map((body) => JSON.stringify(body))).size).toBe(1);
    expect(deps.sleep.mock.calls).toEqual([[5_000], [5_000]]);
  });

  it.each([
    ["a sale still not visible", withdraw, [UNSEEN, UNSEEN, UNSEEN, UNSEEN], 3],
    ["a long wait", withdraw, [refuse(503, "temporarily_unavailable", { retryAfter: 60 })], 1],
    ["an open", open, [UNSEEN, UNSEEN, UNSEEN, UNSEEN], 3],
  ] as const)("gives up on %s", async (_name, action, served, asked) => {
    const { prepares, deps } = refusing(...served);
    expect(await quoteCashout(row, action, keys, deps)).toMatchObject({
      refusal: "temporarily_unavailable",
    });
    expect(prepares).toHaveLength(asked);
  });

  it("takes deposit_not_found as final", async () => {
    const { prepares, deps } = refusing(refuse(422, "deposit_not_found"));
    expect(await quoteCashout(row, withdraw, keys, deps)).toMatchObject({
      refusal: "deposit_not_found",
    });
    expect(prepares).toHaveLength(1);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it("stops a sale at the live rate when its price is gone, unless it may be out", async () => {
    const market = {
      ...CASHOUT_MARKETS[8453].feeds.EUR,
      adapter: CASHOUT_MARKETS[8453].adapter,
      spreadBps: 0,
      maxStaleness: 10_800,
    };
    const NO_PRICE = [503, "temporarily_unavailable"] as [number, string];
    const at = async (wanted: SaleTerms, ...served: [number, string][]) => {
      const { stub, deps } = setup(answers(...served));
      const quoted = await quoteCashout(row, { ...open, terms: wanted }, keys, deps);
      if (!quoted.ok) throw new Error("refused");
      const { status } = await sendCashout(quoted.quote, keys, deps);
      return [status, stub.requests.submit.length];
    };
    const live = { ...terms, market };
    expect(await at(live, NO_PRICE)).toEqual(["rate_paused", 1]);
    const submits = async (count: number) => {
      const { stub, deps } = setup({
        serveSubmit: (attempt) => (attempt < count ? UNSEEN : undefined),
      });
      const quoted = await quoteCashout(row, { ...open, terms: live }, keys, deps);
      if (!quoted.ok) throw new Error("refused");
      const { status } = await sendCashout(quoted.quote, keys, deps);
      const { submit } = stub.requests;
      return [status, submit.length, new Set(submit.map((body) => JSON.stringify(body))).size];
    };
    expect(await submits(2)).toEqual(["landed", 3, 1]);
    expect(await submits(9)).toEqual(["rate_paused", 3, 1]);
    const lost = [503, "claim_service_unavailable"] as [number, string];
    expect(await at(live, lost, NO_PRICE, GONE)).toEqual(["pending", 3]);
    expect(await at(terms, NO_PRICE, GONE)).toEqual(["pending", 2]);
  });

  it("reads a sale whose fee does not fit as a high fee", async () => {
    const at = async (field: string) =>
      quoteCashout(row, open, keys, refusing(refuse(422, "sale_invalid", { field })).deps);
    expect(await at("amount")).toMatchObject({ refusal: "fee_too_high" });
    expect(await at("intentMin")).toMatchObject({ refusal: "sale_invalid" });
  });

  it.each([null, undefined])("refuses an open whose validUntil is %s", async (validUntil) => {
    const { stub, deps } = setup({ serve: (body) => ({ ...body, validUntil }) });
    expect((await quoteCashout(row, open, keys, deps)).ok).toBe(false);
    expect((await quoteCashout(row, withdraw, keys, deps)).ok).toBe(true);
    expect(stub.requests.submit).toEqual([]);
  });

  it("leaves room for the fee and the reserve, and keeps buyers' parts to the served limits", () => {
    const fee = { maxFeeBps: 500, openMaxFee: 250_000n, reserve: 100_000n };
    expect(sellable(20_000_000n, fee)).toBe(19_650_000n);
    expect(sellable(2_000_000n, fee)).toBe(1_800_000n);
    expect(sellable(100_000n, fee)).toBe(0n);
    const dearer = { maxFeeBps: 1_000, openMaxFee: 700_000n, reserve: 0n };
    expect(sellable(20_000_000n, dearer)).toBe(19_300_000n);
    expect(sellable(2_000_000n, dearer)).toBe(1_800_000n);
    const limits = { minAmount: 1_000_000n, maxParts: 20 };
    expect(intentRange(19_650_000n, { min: 100_000n, max: 5_000_000n }, limits)).toEqual({
      intentMin: 1_000_000n,
      intentMax: 5_000_000n,
    });
    expect(intentRange(200_000_001n, { min: 1n, max: 5_000_000n }, limits)).toEqual({
      intentMin: 10_000_001n,
      intentMax: 10_000_001n,
    });
    const other = { minAmount: 3_000_000n, maxParts: 4 };
    expect(intentRange(8_000_000n, { min: 1n, max: 5_000_000n }, other).intentMin).toBe(3_000_000n);
    expect(intentRange(40_000_001n, { min: 1n, max: 1n }, other).intentMin).toBe(10_000_001n);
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
    ["a withdraw", withdraw, [GONE], "expired"],
    ["a withdraw maybe sent", withdraw, [[503, "claim_service_unavailable"], GONE], "expired"],
  ] as const)("reads a 410 on %s as %s", async (_name, action, served, status) => {
    const { deps } = setup(answers(...(served as unknown as [number, string][])));
    const quoted = await quoteCashout(row, action, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendCashout(quoted.quote, keys, deps)).toEqual({ status });
  });

  it.each([
    ["an open", open, false, "failed"],
    ["a withdraw", withdraw, false, "expired"],
    ["an open", open, true, "pending"],
  ] as const)("reads a 410 on %s (%o) with sent: %s as %s", async (_name, action, sent, status) => {
    const lost = { status: 503, body: { error_category: "claim_service_unavailable" } };
    const gone = { status: 410, body: { error_category: "prepare_expired", details: { sent } } };
    // Whatever an earlier answer left open, `sent: false` covers it.
    const { deps } = setup({ serveSubmit: (attempt) => [lost, gone][attempt]! });
    const quoted = await quoteCashout(row, action, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendCashout(quoted.quote, keys, deps)).toEqual({ status });
  });

  it("reads a Withdraw over its ceiling as a high fee, and an open's costly gas as it is", async () => {
    const at = async (action: typeof open | typeof withdraw) => {
      const costly = refuse(503, "move_too_costly", { retryAfter: 60 });
      const { prepares, deps } = refusing(costly);
      const answer = await quoteCashout(row, action, keys, deps);
      return [answer.ok || answer.refusal, prepares.length];
    };
    expect(await at(withdraw)).toEqual(["fee_too_high", 1]);
    expect(await at(open)).toEqual(["move_too_costly", 1]);
  });

  // Riddler checks an open again before it sends it, and says so only when nothing went out.
  it.each([
    [422, "cashout_not_enabled", open],
    [422, "amount_below_minimum", open],
    [422, "amount_over_cap", open],
    [422, "rate_out_of_band", open],
    [503, "sale_paused", open],
    [503, "active_intent_blocks_withdrawal", withdraw],
  ] as const)("reads a submit's %i %s as never sent, and stops", async (status, code, action) => {
    const { stub, deps } = setup(answers([status, code]));
    const quoted = await quoteCashout(row, action, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendCashout(quoted.quote, keys, deps)).toEqual({ status: "failed" });
    expect(stub.requests.submit).toHaveLength(1);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it.each([
    // Riddler's defaults: a share of what comes back, between the reserve and the ceiling.
    [0n, {}, 100_000n],
    [3_000_000n, {}, 150_000n],
    [15_000_000n, {}, 250_000n],
    [0n, { reserve: 0n }, 50_000n],
    [15_000_000n, { maxFee: 600_000n }, 600_000n],
    [3_000_000n, { maxFeeBps: 700 }, 210_000n],
  ])("lets a Withdraw of %i with %o cost %i at most", async (returnable, change, most) => {
    const served = { maxFeeBps: 500, feeFloor: 50_000n, reserve: 100_000n, maxFee: 250_000n };
    const feeMax = withdrawFeeMax(returnable, { ...served, ...change });
    expect(feeMax).toBe(most);
    const at = (feeCap: bigint) =>
      quoteCashout(row, { ...withdraw, feeMax }, keys, setup({ feeCap }).deps);
    const quoted = await at(most);
    if (!quoted.ok) throw new Error("refused");
    expect(await at(most + 1n)).toMatchObject({ ok: false, refusal: "fee_too_high" });
    // The limit is read again before a fee over it is refused.
    const now = (limit: bigint) =>
      quoteCashout(
        row,
        { ...withdraw, feeMax },
        keys,
        setup({ feeCap: most + 1n }).deps,
        async () => limit,
      );
    expect(await now(most + 1n)).toMatchObject({ ok: true });
    expect(await now(most)).toMatchObject({ ok: false, refusal: "fee_too_high" });
    const lower = { ...quoted.quote, action: { ...withdraw, feeMax: most - 1n } };
    expect(verifyCashout(lower, setup().deps).ok).toBe(false);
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
  });
});
