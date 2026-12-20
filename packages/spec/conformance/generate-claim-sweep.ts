#!/usr/bin/env node
// Generates `claim-sweep.json`: the full stealth sweep and the full-balance claim (Riddler
// item 535), as a client must verify them before signing.
//
//   - `proofs`: the `action: "sweep"` ownership proof, the v2 claim-prepare challenge
//     `xochi-claim-prepare-v2:{chain_id}:{counterfactual}:sweep:{recipient}:{issued_at}`
//     signed raw (no EIP-191) with the stealth key. PROVISIONAL: Riddler is the authority for
//     the challenge (it verifies it) and adds these cases to
//     `/xochi/vectors/claim-prepare-proof.json`; until that copy is vendored into
//     `@xochi/signer`'s `test/vectors/claim_prepare_proof.json`, these are the pin, and they must
//     agree with it once it is.
//   - `sweep_userops`: `executeBatch` sweeps against the prepare response's `sweep.calls` and
//     the client's own live balances, with the verdict (`ok`, or the refusal `code`) a client
//     verifier returns.
//   - `full_balance_userops`: `fullBalance: true` claims (ERC-20 and native), with the
//     announced amount, the live balance and the served `payoutAmount`, and the verdict.
//
// INDEPENDENT OF @xochi/signer: callData is ethers' ABI encoder, every userOpHash is viem's
// `getUserOperationHash` (EntryPoint v0.8), signatures are ethers' SigningKey. Every key is a
// public TEST key and must never hold funds.
//
// Run: npm run generate:claim-sweep -w @xochi/spec   (SPEC_VECTORS_DIR overrides the output dir)

import { ethers } from "ethers";
import { entryPoint08Address, getUserOperationHash } from "viem/account-abstraction";

import {
  ADDR,
  HARDHAT_TEST_KEYS,
  HEX32,
  SIG_ECDSA,
  STR,
  UINT,
  arr,
  obj,
  writeVectors,
} from "./_lib.js";

// --- Literals ----------------------------------------------------------------------------

const CHAIN_ID = 8453;
const ENTRY_POINT = entryPoint08Address.toLowerCase();
const OTHER_ENTRY_POINT = "0x0000000071727de22e5e9d8baf0edac6f37da032"; // v0.7
const SENDER = "0xb2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
const RECIPIENT = "0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const HOSTILE = "0x9999999999999999999999999999999999999999";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const OTHER_TOKEN = "0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
const ZERO = "0x0000000000000000000000000000000000000000";
const NATIVE_SWEEP = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"; // sweep.calls native token, as to_token
const NATIVE_ANNOUNCED = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"; // ERC-5564 native token
const SIMPLE_ACCOUNT_FACTORY = "0x13e9ed32155810fdbd067d4522c492d6f68e5944";
const PAYMASTER = "0x3333333333333333333333333333333333333333";
const PRIVATE_KEY = HARDHAT_TEST_KEYS[0];
const SIGNER = new ethers.Wallet(PRIVATE_KEY).address.toLowerCase();

const ABI = new ethers.Interface([
  "function execute(address dest, uint256 value, bytes func)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
  "function transfer(address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function createAccount(address owner, uint256 salt)",
]);

const transfer = (to: string, amount: bigint) => ABI.encodeFunctionData("transfer", [to, amount]);

type Call = { target: string; value: bigint; data: string };
const erc20Call = (token: string, to: string, amount: bigint): Call => ({
  target: token,
  value: 0n,
  data: transfer(to, amount),
});
const nativeCall = (to: string, amount: bigint): Call => ({
  target: to,
  value: amount,
  data: "0x",
});
const batch = (calls: Call[]) =>
  ABI.encodeFunctionData("executeBatch", [calls.map((c) => [c.target, c.value, c.data])]);

const q = (n: bigint) => "0x" + n.toString(16);

// --- UserOperations -------------------------------------------------------------------------

type Op = Record<string, string | null>;

function op(callData: string, over: Partial<Op> = {}): Op {
  return {
    sender: SENDER,
    nonce: "0x1",
    factory: null,
    factoryData: "0x",
    callData,
    callGasLimit: q(0x50000n),
    verificationGasLimit: q(0x30000n),
    preVerificationGas: q(0x10000n),
    maxFeePerGas: q(0x3b9aca00n),
    maxPriorityFeePerGas: q(0x5f5e100n),
    paymaster: PAYMASTER,
    paymasterVerificationGasLimit: q(0x8000n),
    paymasterPostOpGasLimit: q(0x1n),
    paymasterData: "0xdeadbeef",
    signature: "0x",
    ...over,
  };
}

function hashOf(userOperation: Op, chainId = CHAIN_ID, entryPoint = ENTRY_POINT): string {
  const big = (k: string) => BigInt(userOperation[k] as string);
  const viemOp = {
    sender: userOperation.sender,
    nonce: big("nonce"),
    factory: userOperation.factory ?? undefined,
    factoryData: userOperation.factory ? userOperation.factoryData : undefined,
    callData: userOperation.callData,
    callGasLimit: big("callGasLimit"),
    verificationGasLimit: big("verificationGasLimit"),
    preVerificationGas: big("preVerificationGas"),
    maxFeePerGas: big("maxFeePerGas"),
    maxPriorityFeePerGas: big("maxPriorityFeePerGas"),
    paymaster: userOperation.paymaster ?? undefined,
    paymasterVerificationGasLimit: userOperation.paymaster
      ? big("paymasterVerificationGasLimit")
      : undefined,
    paymasterPostOpGasLimit: userOperation.paymaster ? big("paymasterPostOpGasLimit") : undefined,
    paymasterData: userOperation.paymaster ? userOperation.paymasterData : undefined,
    signature: "0x",
  };
  return getUserOperationHash({
    chainId,
    entryPointAddress: entryPoint as `0x${string}`,
    entryPointVersion: "0.8",
    userOperation: viemOp as never,
  });
}

// --- proofs ---------------------------------------------------------------------------------

function proof(name: string, note: string, inputs: Record<string, string | number>) {
  const challenge = [
    "xochi-claim-prepare-v2",
    String(inputs.chain_id),
    String(inputs.counterfactual).toLowerCase(),
    "sweep",
    String(inputs.recipient).toLowerCase(),
    String(inputs.issued_at),
  ].join(":");
  const digest = ethers.keccak256(ethers.toUtf8Bytes(challenge));
  const signature = new ethers.SigningKey(PRIVATE_KEY).sign(digest).serialized;
  return {
    name,
    note,
    inputs: { action: "sweep", ...inputs },
    challenge,
    digest,
    signature,
    signer: SIGNER,
    private_key: PRIVATE_KEY,
  };
}

const proofs = [
  proof(
    "sweep_binds_action_v2",
    "The plain case on Base. A sweep signs the v2 challenge with `sweep` between the counterfactual and the recipient; with the inputs of Riddler's base_chain_lowercase_inputs its digest differs from both the v1 transfer and the approve_permit2 proof, so neither authorises a sweep. Challenge, digest and signature are byte-identical to Riddler's vector of the same name.",
    { chain_id: CHAIN_ID, counterfactual: SENDER, recipient: RECIPIENT, issued_at: 1788400000 },
  ),
  proof(
    "sweep_mainnet_chain_id",
    "Same inputs on Ethereum L1: the claim chain is inside the signed string.",
    { chain_id: 1, counterfactual: SENDER, recipient: RECIPIENT, issued_at: 1788400000 },
  ),
  proof(
    "sweep_checksummed_inputs_are_lowercased",
    "Checksummed request addresses are lowercased into the challenge; the digest equals sweep_binds_action_v2.",
    {
      chain_id: CHAIN_ID,
      counterfactual: SENDER.toUpperCase().replace("0X", "0x"),
      recipient: ethers.getAddress(RECIPIENT),
      issued_at: 1788400000,
    },
  ),
  proof(
    "sweep_recipient_is_bound",
    "Only the recipient differs from sweep_binds_action_v2: the proof binds where every balance goes.",
    { chain_id: CHAIN_ID, counterfactual: SENDER, recipient: HOSTILE, issued_at: 1788400000 },
  ),
];

// --- sweep_userops ----------------------------------------------------------------------------

const USDC_BAL = 1_250_000n;
const WETH_BAL = 3_000_000_000_000_000n;
const ETH_BAL = 420_000_000_000_000n;

const SWEEP_CALLS: Call[] = [
  erc20Call(USDC, RECIPIENT, USDC_BAL),
  erc20Call(WETH, RECIPIENT, WETH_BAL),
  nativeCall(RECIPIENT, ETH_BAL),
];
const SWEEP = {
  calls: [
    { token: USDC, amount: String(USDC_BAL) },
    { token: WETH, amount: String(WETH_BAL) },
    { token: NATIVE_SWEEP, amount: String(ETH_BAL) },
  ],
  valueUsd: "4.27",
};
const LIVE = [
  { token: USDC, balance: String(USDC_BAL) },
  { token: WETH, balance: String(WETH_BAL) },
  { token: NATIVE_SWEEP, balance: String(ETH_BAL) },
];

const tokenN = (i: number) => "0x" + (0x10 + i).toString(16).repeat(20);
const ELEVEN = Array.from({ length: 11 }, (_, i) => tokenN(i));
const TEN = ELEVEN.slice(0, 10);

type SweepCaseOpts = {
  calls?: Call[];
  callData?: string;
  opOver?: Partial<Op>;
  sweep?: unknown;
  liveBalances?: { token: string; balance: string }[];
  recipient?: string;
  servedChainId?: number;
  entryPoint?: string;
  hashOverride?: string;
};

function sweepCase(name: string, note: string, expect: object, o: SweepCaseOpts = {}) {
  const userOperation = op(o.callData ?? batch(o.calls ?? SWEEP_CALLS), o.opOver);
  const servedChainId = o.servedChainId ?? CHAIN_ID;
  const entryPoint = o.entryPoint ?? ENTRY_POINT;
  return {
    name,
    note,
    chain_id: CHAIN_ID,
    served_chain_id: servedChainId,
    entry_point: entryPoint,
    sender: SENDER,
    recipient: o.recipient ?? RECIPIENT,
    user_operation: userOperation,
    user_op_hash: o.hashOverride ?? hashOf(userOperation, servedChainId, entryPoint),
    sweep: o.sweep ?? SWEEP,
    live_balances: o.liveBalances ?? LIVE,
    expect,
  };
}

const ok = (calls: { token: string; amount: string }[]) => ({ ok: true, calls });
const refuse = (code: string) => ({ ok: false, code });

const sweepCases = [
  sweepCase(
    "accept_two_tokens_and_native",
    "Two ERC-20 transfers and one native Call to the recipient, each the client's live balance, in sweep.calls order.",
    ok(SWEEP.calls),
  ),
  sweepCase("accept_single_token", "One token, no native entry.", ok([SWEEP.calls[0]!]), {
    calls: [SWEEP_CALLS[0]!],
    sweep: { calls: [SWEEP.calls[0]], valueUsd: "1.25" },
  }),
  sweepCase("refuse_no_op", "The server served no userOperation (null).", refuse("no_op"), {}),
  sweepCase(
    "refuse_wrong_chain",
    "The server says the hash is over another chain than the client read balances on.",
    refuse("wrong_chain"),
    { servedChainId: 1 },
  ),
  sweepCase(
    "refuse_unpinned_entry_point",
    "Hash recomputes under the served EntryPoint, which is not v0.8.",
    refuse("entry_point"),
    { entryPoint: OTHER_ENTRY_POINT },
  ),
  sweepCase(
    "refuse_hash_mismatch",
    "The served digest is not this op's hash.",
    refuse("hash_mismatch"),
    { hashOverride: "0x" + "11".repeat(32) },
  ),
  sweepCase("refuse_wrong_sender", "The op spends from another account.", refuse("wrong_sender"), {
    opOver: { sender: HOSTILE },
  }),
  sweepCase(
    "refuse_initcode",
    "A sweep runs after a claim, so the account exists; an op that deploys one is refused.",
    refuse("account_code"),
    {
      opOver: {
        factory: SIMPLE_ACCOUNT_FACTORY,
        factoryData: ABI.encodeFunctionData("createAccount", [HOSTILE, 0n]),
      },
    },
  ),
  sweepCase(
    "refuse_unsponsored",
    "No paymaster: the account would pay gas out of the balance being swept.",
    refuse("no_paymaster"),
    {
      opOver: {
        paymaster: null,
        paymasterVerificationGasLimit: "0x0",
        paymasterPostOpGasLimit: "0x0",
        paymasterData: "0x",
      },
    },
  ),
  sweepCase(
    "refuse_recipient_zero",
    "The proof-bound recipient is the zero address.",
    refuse("bad_recipient"),
    {
      recipient: ZERO,
      calls: [erc20Call(USDC, ZERO, USDC_BAL)],
      sweep: { calls: [SWEEP.calls[0]], valueUsd: "1.25" },
    },
  ),
  sweepCase(
    "refuse_recipient_is_sender",
    "The proof-bound recipient is the swept account itself.",
    refuse("bad_recipient"),
    {
      recipient: SENDER,
      calls: [erc20Call(USDC, SENDER, USDC_BAL)],
      sweep: { calls: [SWEEP.calls[0]], valueUsd: "1.25" },
    },
  ),
  sweepCase("refuse_empty_sweep", "sweep.calls is empty.", refuse("bad_sweep"), {
    calls: [],
    sweep: { calls: [], valueUsd: "0" },
  }),
  sweepCase("refuse_duplicate_token", "The same token listed twice.", refuse("bad_sweep"), {
    calls: [SWEEP_CALLS[0]!, SWEEP_CALLS[0]!],
    sweep: { calls: [SWEEP.calls[0], SWEEP.calls[0]], valueUsd: "2.5" },
  }),
  sweepCase(
    "refuse_zero_amount",
    "A zero-amount entry moves nothing; the server answers sweep_nothing_to_move rather than list one.",
    refuse("bad_sweep"),
    {
      calls: [erc20Call(USDC, RECIPIENT, 0n)],
      sweep: { calls: [{ token: USDC, amount: "0" }], valueUsd: "0" },
      liveBalances: [{ token: USDC, balance: "0" }],
    },
  ),
  sweepCase(
    "refuse_not_execute_batch",
    "A single execute(token, 0, transfer(...)) is not a sweep.",
    refuse("not_execute_batch"),
    {
      callData: ABI.encodeFunctionData("execute", [USDC, 0n, transfer(RECIPIENT, USDC_BAL)]),
      sweep: { calls: [SWEEP.calls[0]], valueUsd: "1.25" },
    },
  ),
  sweepCase(
    "refuse_extra_call",
    "The op carries one more call than sweep.calls lists.",
    refuse("call_count"),
    { calls: [...SWEEP_CALLS, erc20Call(OTHER_TOKEN, HOSTILE, 1n)] },
  ),
  sweepCase(
    "refuse_missing_call",
    "sweep.calls lists a token the op does not move.",
    refuse("call_count"),
    { calls: SWEEP_CALLS.slice(0, 2) },
  ),
  sweepCase(
    "refuse_reordered_calls",
    "Same calls, swapped: matched index by index, the first call is not the first listed token.",
    refuse("token_mismatch"),
    { calls: [SWEEP_CALLS[1]!, SWEEP_CALLS[0]!, SWEEP_CALLS[2]!] },
  ),
  sweepCase(
    "refuse_wrong_token",
    "A call transfers a token the sweep does not list.",
    refuse("token_mismatch"),
    { calls: [erc20Call(OTHER_TOKEN, RECIPIENT, USDC_BAL), SWEEP_CALLS[1]!, SWEEP_CALLS[2]!] },
  ),
  sweepCase(
    "refuse_token_to_other_recipient",
    "One ERC-20 transfer pays someone else.",
    refuse("wrong_recipient"),
    { calls: [SWEEP_CALLS[0]!, erc20Call(WETH, HOSTILE, WETH_BAL), SWEEP_CALLS[2]!] },
  ),
  sweepCase(
    "refuse_native_to_other_recipient",
    "The native Call pays someone else.",
    refuse("wrong_recipient"),
    { calls: [SWEEP_CALLS[0]!, SWEEP_CALLS[1]!, nativeCall(HOSTILE, ETH_BAL)] },
  ),
  sweepCase(
    "refuse_token_call_with_value",
    "An ERC-20 call also sends native value.",
    refuse("call_shape"),
    { calls: [{ ...SWEEP_CALLS[0]!, value: 1n }, SWEEP_CALLS[1]!, SWEEP_CALLS[2]!] },
  ),
  sweepCase(
    "refuse_native_call_with_data",
    "The native Call invokes code at the recipient.",
    refuse("call_shape"),
    { calls: [SWEEP_CALLS[0]!, SWEEP_CALLS[1]!, { ...SWEEP_CALLS[2]!, data: "0xdeadbeef" }] },
  ),
  sweepCase(
    "refuse_approve_not_transfer",
    "A listed token is approved to the recipient instead of transferred.",
    refuse("call_shape"),
    {
      calls: [
        { target: USDC, value: 0n, data: ABI.encodeFunctionData("approve", [RECIPIENT, USDC_BAL]) },
        SWEEP_CALLS[1]!,
        SWEEP_CALLS[2]!,
      ],
    },
  ),
  sweepCase(
    "refuse_transfer_with_trailing_bytes",
    "A transfer carrying bytes past its two words is not the call a sweep builds.",
    refuse("call_shape"),
    {
      calls: [
        { ...SWEEP_CALLS[0]!, data: SWEEP_CALLS[0]!.data + "00".repeat(32) },
        SWEEP_CALLS[1]!,
        SWEEP_CALLS[2]!,
      ],
    },
  ),
  sweepCase(
    "refuse_amount_differs_from_sweep",
    "The op moves less than sweep.calls says (and than the balance).",
    refuse("amount_mismatch"),
    { calls: [erc20Call(USDC, RECIPIENT, USDC_BAL - 1n), SWEEP_CALLS[1]!, SWEEP_CALLS[2]!] },
  ),
  sweepCase(
    "refuse_zero_address_as_native",
    "Native ETH is 0xeeee...eeee in sweep.calls; a zero-address entry is an ERC-20 at 0x0, which the native Call does not target.",
    refuse("token_mismatch"),
    {
      sweep: {
        calls: [SWEEP.calls[0], SWEEP.calls[1], { token: ZERO, amount: String(ETH_BAL) }],
        valueUsd: "4.27",
      },
      liveBalances: [LIVE[0]!, LIVE[1]!, { token: ZERO, balance: String(ETH_BAL) }],
    },
  ),
  sweepCase(
    "accept_ten_entries",
    "Ten tokens, the most a sweep carries.",
    ok(TEN.map((t) => ({ token: t, amount: "1" }))),
    {
      calls: TEN.map((t) => erc20Call(t, RECIPIENT, 1n)),
      sweep: { calls: TEN.map((t) => ({ token: t, amount: "1" })), valueUsd: "10" },
      liveBalances: TEN.map((t) => ({ token: t, balance: "1" })),
    },
  ),
  sweepCase(
    "refuse_eleven_entries",
    "Eleven entries: over the ten a sweep may carry.",
    refuse("bad_sweep"),
    {
      calls: ELEVEN.map((t) => erc20Call(t, RECIPIENT, 1n)),
      sweep: { calls: ELEVEN.map((t) => ({ token: t, amount: "1" })), valueUsd: "11" },
      liveBalances: ELEVEN.map((t) => ({ token: t, balance: "1" })),
    },
  ),
  sweepCase(
    "refuse_balance_not_read",
    "The client read no balance for a listed token, so it cannot tell the op moves all of it.",
    refuse("balance_missing"),
    { liveBalances: LIVE.slice(0, 2) },
  ),
  sweepCase(
    "refuse_partial_token_sweep",
    "Op and sweep.calls agree, but the account holds more USDC than either moves: not a full sweep.",
    refuse("balance_mismatch"),
    { liveBalances: [{ token: USDC, balance: String(USDC_BAL + 1n) }, LIVE[1]!, LIVE[2]!] },
  ),
  sweepCase(
    "refuse_native_more_than_balance",
    "Op and sweep.calls move more ETH than the client read: refuse rather than trust the served figure.",
    refuse("balance_mismatch"),
    { liveBalances: [LIVE[0]!, LIVE[1]!, { token: NATIVE_SWEEP, balance: String(ETH_BAL - 1n) }] },
  ),
];
// `refuse_no_op` serves no op: blank it after building.
for (const c of sweepCases) {
  if (c.name === "refuse_no_op") (c as Record<string, unknown>).user_operation = null;
}

// --- full_balance_userops -------------------------------------------------------------------

const ANNOUNCED = 1_000_000n;

type FullCaseOpts = {
  callData: string;
  expectedToken: string;
  announced?: bigint;
  live: bigint;
  payoutAmount?: string | null;
  fullBalance?: boolean;
};

function fullCase(name: string, note: string, expect: object, o: FullCaseOpts) {
  const userOperation = op(o.callData);
  return {
    name,
    note,
    chain_id: CHAIN_ID,
    entry_point: ENTRY_POINT,
    sender: SENDER,
    recipient: RECIPIENT,
    user_operation: userOperation,
    user_op_hash: hashOf(userOperation),
    payout_amount: o.payoutAmount === undefined ? null : o.payoutAmount,
    expected_token: o.expectedToken,
    full_balance:
      o.fullBalance === false
        ? null
        : { announced_amount: String(o.announced ?? ANNOUNCED), live_balance: String(o.live) },
    expect,
  };
}

const erc20Exec = (amount: bigint, token = USDC) =>
  ABI.encodeFunctionData("execute", [token, 0n, transfer(RECIPIENT, amount)]);
const nativeExec = (amount: bigint, data = "0x", to = RECIPIENT) =>
  ABI.encodeFunctionData("execute", [to, amount, data]);

const fullOk = (token: string, amount: bigint) => ({ ok: true, token, amount: String(amount) });
const fullRefuse = { ok: false };

const fullCases = [
  fullCase(
    "accept_erc20_balance_above_announced",
    "Dust arrived beside the payment: the op moves the whole live balance, above the announced amount.",
    fullOk(USDC, 1_000_123n),
    {
      callData: erc20Exec(1_000_123n),
      expectedToken: USDC,
      live: 1_000_123n,
      payoutAmount: "1000123",
    },
  ),
  fullCase(
    "accept_erc20_balance_equals_announced",
    "Nothing extra arrived: the live balance is the announced amount.",
    fullOk(USDC, ANNOUNCED),
    {
      callData: erc20Exec(ANNOUNCED),
      expectedToken: USDC,
      live: ANNOUNCED,
      payoutAmount: "1000000",
    },
  ),
  fullCase(
    "refuse_erc20_below_announced",
    "Op moves the live balance, but that is less than the announcement paid (server would answer payout_balance_short).",
    fullRefuse,
    { callData: erc20Exec(999_999n), expectedToken: USDC, live: 999_999n, payoutAmount: "999999" },
  ),
  fullCase(
    "refuse_erc20_not_live_balance",
    "Op moves the announced amount while the client reads a larger balance: not a full-balance payout.",
    fullRefuse,
    {
      callData: erc20Exec(ANNOUNCED),
      expectedToken: USDC,
      live: 1_000_123n,
      payoutAmount: "1000000",
    },
  ),
  fullCase(
    "refuse_erc20_payout_amount_missing",
    "A full-balance response without payoutAmount is not one.",
    fullRefuse,
    { callData: erc20Exec(1_000_123n), expectedToken: USDC, live: 1_000_123n },
  ),
  fullCase(
    "refuse_erc20_payout_amount_disagrees",
    "payoutAmount (shown) differs from the decoded amount (signed).",
    fullRefuse,
    {
      callData: erc20Exec(1_000_123n),
      expectedToken: USDC,
      live: 1_000_123n,
      payoutAmount: "1000000",
    },
  ),
  fullCase(
    "accept_native_full_balance",
    'Native payout execute(recipient, balance, "") when the announcement names native ETH.',
    fullOk(NATIVE_ANNOUNCED, 5_000_000_000_000_000n),
    {
      callData: nativeExec(5_000_000_000_000_000n),
      expectedToken: NATIVE_ANNOUNCED,
      announced: 4_000_000_000_000_000n,
      live: 5_000_000_000_000_000n,
      payoutAmount: "5000000000000000",
    },
  ),
  fullCase(
    "refuse_native_with_inner_call",
    "The native payout invokes code at the recipient.",
    fullRefuse,
    {
      callData: nativeExec(5_000_000_000_000_000n, "0xdeadbeef"),
      expectedToken: NATIVE_ANNOUNCED,
      announced: 4_000_000_000_000_000n,
      live: 5_000_000_000_000_000n,
      payoutAmount: "5000000000000000",
    },
  ),
  fullCase("refuse_native_to_other_recipient", "The native payout pays someone else.", fullRefuse, {
    callData: nativeExec(5_000_000_000_000_000n, "0x", HOSTILE),
    expectedToken: NATIVE_ANNOUNCED,
    announced: 4_000_000_000_000_000n,
    live: 5_000_000_000_000_000n,
    payoutAmount: "5000000000000000",
  }),
  fullCase(
    "refuse_native_shape_for_erc20_announcement",
    "The announcement names USDC, the op pays native ETH.",
    fullRefuse,
    {
      callData: nativeExec(1_000_123n),
      expectedToken: USDC,
      live: 1_000_123n,
      payoutAmount: "1000123",
    },
  ),
  fullCase(
    "default_path_accepts_matching_payout_amount",
    "No fullBalance: the amount is not enforced, and a served payoutAmount equal to the decoded amount passes.",
    fullOk(USDC, ANNOUNCED),
    {
      callData: erc20Exec(ANNOUNCED),
      expectedToken: USDC,
      live: 0n,
      payoutAmount: "1000000",
      fullBalance: false,
    },
  ),
  fullCase(
    "default_path_refuses_disagreeing_payout_amount",
    "No fullBalance, but the served payoutAmount disagrees with the op.",
    fullRefuse,
    {
      callData: erc20Exec(ANNOUNCED),
      expectedToken: USDC,
      live: 0n,
      payoutAmount: "2000000",
      fullBalance: false,
    },
  ),
  fullCase(
    "default_path_accepts_native",
    'No fullBalance: a native-ETH payment is the unchanged native claim execute(recipient, to_amount, "").',
    fullOk(NATIVE_ANNOUNCED, ANNOUNCED),
    {
      callData: nativeExec(ANNOUNCED),
      expectedToken: NATIVE_ANNOUNCED,
      live: 0n,
      payoutAmount: "1000000",
      fullBalance: false,
    },
  ),
  fullCase(
    "default_path_refuses_native_with_inner_call",
    "No fullBalance: a native claim that invokes code at the recipient.",
    fullRefuse,
    {
      callData: nativeExec(ANNOUNCED, "0xdeadbeef"),
      expectedToken: NATIVE_ANNOUNCED,
      live: 0n,
      fullBalance: false,
    },
  ),
  fullCase(
    "default_path_refuses_erc20_shape_for_native",
    "The announcement names native ETH, the op transfers an ERC-20.",
    fullRefuse,
    {
      callData: erc20Exec(ANNOUNCED),
      expectedToken: NATIVE_ANNOUNCED,
      live: 0n,
      fullBalance: false,
    },
  ),
];

// --- Output ---------------------------------------------------------------------------------

const HEXB = { type: "string", pattern: "^0x([0-9a-f]{2})*$" };
const HEXQ = { type: "string", pattern: "^0x[0-9a-f]+$" };
const ANYADDR = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const NULLABLE = (s: object) => ({ oneOf: [s, { type: "null" }] });
const USEROP = obj({
  sender: ANYADDR,
  nonce: HEXQ,
  factory: NULLABLE(ANYADDR),
  factoryData: HEXB,
  callData: HEXB,
  callGasLimit: HEXQ,
  verificationGasLimit: HEXQ,
  preVerificationGas: HEXQ,
  maxFeePerGas: HEXQ,
  maxPriorityFeePerGas: HEXQ,
  paymaster: NULLABLE(ANYADDR),
  paymasterVerificationGasLimit: HEXQ,
  paymasterPostOpGasLimit: HEXQ,
  paymasterData: HEXB,
  signature: HEXB,
});
const ENTRY = obj({ token: ADDR, amount: UINT });

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "claim-sweep",
  ...obj({
    description: STR,
    status: STR,
    challenge_version: STR,
    signer: ADDR,
    private_key_note: STR,
    refusal_codes: arr(STR),
    proofs: arr(
      obj({
        name: STR,
        note: STR,
        inputs: obj({
          action: { const: "sweep" },
          chain_id: { type: "integer", minimum: 1 },
          counterfactual: ANYADDR,
          recipient: ANYADDR,
          issued_at: { type: "integer", minimum: 0 },
        }),
        challenge: STR,
        digest: HEX32,
        signature: SIG_ECDSA,
        signer: ADDR,
        private_key: HEX32,
      }),
    ),
    sweep_userops: arr(
      obj({
        name: STR,
        note: STR,
        chain_id: { type: "integer", minimum: 1 },
        served_chain_id: { type: "integer", minimum: 1 },
        entry_point: ADDR,
        sender: ADDR,
        recipient: ADDR,
        user_operation: NULLABLE(USEROP),
        user_op_hash: HEX32,
        sweep: obj({ calls: { type: "array", items: ENTRY }, valueUsd: STR }),
        live_balances: { type: "array", items: obj({ token: ADDR, balance: UINT }) },
        expect: {
          oneOf: [
            obj({ ok: { const: true }, calls: arr(ENTRY) }),
            obj({ ok: { const: false }, code: STR }),
          ],
        },
      }),
    ),
    full_balance_userops: arr(
      obj({
        name: STR,
        note: STR,
        chain_id: { type: "integer", minimum: 1 },
        entry_point: ADDR,
        sender: ADDR,
        recipient: ADDR,
        user_operation: USEROP,
        user_op_hash: HEX32,
        payout_amount: NULLABLE(UINT),
        expected_token: ADDR,
        full_balance: NULLABLE(obj({ announced_amount: UINT, live_balance: UINT })),
        expect: {
          oneOf: [
            obj({ ok: { const: true }, token: ADDR, amount: UINT }),
            obj({ ok: { const: false } }),
          ],
        },
      }),
    ),
  }),
};

const REFUSAL_CODES = [...new Set(sweepCases.map((c) => (c.expect as { code?: string }).code))]
  .filter((c): c is string => typeof c === "string")
  .sort();

writeVectors(
  "claim-sweep.json",
  {
    description:
      "Full stealth sweep and full-balance claim (Riddler item 535): the sweep ownership proof, and the executeBatch / fullBalance UserOperations a client verifies before signing, each with its verdict. Generated by conformance/generate-claim-sweep.ts with ethers and viem, importing nothing from @xochi/signer; never edit by hand. Live balances are the CLIENT's own reads, never served values.",
    status:
      "PROVISIONAL: the wire is Riddler's draft. Riddler is authoritative for the sweep proof challenge and adds these cases to /xochi/vectors/claim-prepare-proof.json; once vendored, both must agree.",
    challenge_version: "xochi-claim-prepare-v2",
    signer: SIGNER,
    private_key_note:
      "The Hardhat/Anvil account-0 test key, published in every tooling README. Not a secret; never fund it.",
    refusal_codes: REFUSAL_CODES,
    proofs,
    sweep_userops: sweepCases,
    full_balance_userops: fullCases,
  },
  {
    schema,
    summary: `wrote ${proofs.length} proofs, ${sweepCases.length} sweep and ${fullCases.length} full-balance cases -> claim-sweep.json`,
  },
);
