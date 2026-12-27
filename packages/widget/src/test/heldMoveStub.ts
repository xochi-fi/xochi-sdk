/**
 * A stand-in for Riddler's held-move endpoints (item 633, final wire), building ops the way
 * the wire describes so the client, verifier and screens run against something real. Tests
 * tamper with `serve` to check every refusal path.
 */

import {
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { getContracts } from "@zkp2p/sdk";
import {
  computeUserOpHash,
  EIP7702_FACTORY_MARKER,
  encodeStandardAnnouncementMetadata,
  ENTRYPOINT_V08_ADDRESS,
  ERC5564_ANNOUNCER,
  type UserOperationV08,
} from "@xochi/signer";
import { PIMLICO_ERC20_PAYMASTER_V08, SIMPLE_7702_ACCOUNT } from "@xochi/client";
import type { HeldPost } from "../lib/heldMove/client.js";
import {
  HELD_CASHOUT_PREPARE_PATH,
  HELD_PREPARE_PATH,
  type HeldCashoutRequest,
  type HeldCode,
  HELD_SUBMIT_PATH,
  type HeldPrepareRequest,
  type HeldRefusal,
  type HeldSubmitRequest,
} from "../lib/heldMove/wire.js";

const ACCOUNT_ABI = parseAbi([
  "function execute(address target, uint256 value, bytes data)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);
const ANNOUNCER_ABI = parseAbi([
  "function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)",
]);

export interface StubOptions {
  /** USDC still for sale, for a Withdraw. */
  remaining?: bigint;
  balance: bigint;
  mode?: "self_pay" | "sponsored" | "native";
  feeCap?: bigint;
  firstOp?: boolean;
  refuse?: { code: HeldCode; retryAfter?: number };
  outcomes?: Array<{ status: "landed" | "pending" | "reverted"; feeCharged?: bigint }>;
  /** `true`: every request fails to leave; `"submit"`: only submits do. */
  offline?: boolean | "submit";
  /** Replaces the submit answer. */
  serveSubmit?: (attempt: number) => { status: number; body: unknown } | undefined;
  /** Served `validUntil` (unix seconds); native moves get null. */
  validUntil?: number;
  /** Refuse only prepares that carry an announcement (a one-time address). */
  refuseAnnounced?: HeldRefusal;
  /** Rewrites the served body before it leaves the stub. */
  serve?: (body: Record<string, unknown>) => Record<string, unknown>;
}

const ESCROW_ABI = getContracts(8453, "production").abis.escrowV2 as Abi;
const ZERO = "0x0000000000000000000000000000000000000000";

/** The agreed cash-out calls, encoded with Peer's own ABI rather than the widget's. */
function cashoutCallsFor(request: HeldCashoutRequest, feeCap: bigint): Call[] {
  const token = request.token as Address;
  const approve = (spender: string, amount: bigint): Call => ({
    target: token,
    value: 0n,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [spender as Address, amount],
    }),
  });
  const onEscrow = (escrow: string, functionName: string, arg: unknown): Call => ({
    target: escrow as Address,
    value: 0n,
    data: encodeFunctionData({ abi: ESCROW_ABI, functionName, args: [arg] }),
  });
  const fee = approve(PIMLICO_ERC20_PAYMASTER_V08, feeCap);
  if (request.action === "withdraw")
    return [fee, onEscrow(request.escrow, "withdrawDeposit", BigInt(request.depositId))];
  const { sale } = request;
  const max = BigInt(sale.intentMax);
  const amount = BigInt(sale.amount);
  return [
    fee,
    approve(sale.escrow, amount),
    onEscrow(sale.escrow, "createDeposit", {
      token,
      amount,
      intentAmountRange: { min: BigInt(sale.intentMin), max: max < amount ? max : amount },
      paymentMethods: [sale.paymentMethod],
      paymentMethodData: [
        { intentGatingService: sale.gatingService, payeeDetails: sale.payeeDetails, data: "0x" },
      ],
      currencies: [
        [
          {
            code: sale.currency,
            minConversionRate: BigInt(sale.minConversionRate),
            oracleRateConfig:
              sale.rateMode === "market"
                ? {
                    adapter: sale.oracleAdapter,
                    adapterConfig: encodeAbiParameters(
                      [{ type: "address" }, { type: "bool" }],
                      [sale.oracleFeed as Address, sale.oracleInvert!],
                    ),
                    spreadBps: sale.spreadBps,
                    maxStaleness: sale.maxStaleness,
                  }
                : { adapter: ZERO, adapterConfig: "0x", spreadBps: 0, maxStaleness: 0 },
          },
        ],
      ],
      delegate: ZERO,
      intentGuardian: sale.intentGuardian,
      retainOnEmpty: false,
    }),
  ];
}

interface Call {
  target: Address;
  value: bigint;
  data: Hex;
}

function callsFor(request: HeldPrepareRequest, mode: string, amountOut: bigint, feeCap: bigint) {
  const destination = request.destination as Address;
  const token = request.token as Address;
  const transfer = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [destination, amountOut],
  });
  const calls: Call[] =
    mode === "native"
      ? [{ target: destination, value: amountOut, data: "0x" }]
      : mode === "self_pay"
        ? [
            {
              target: token,
              value: 0n,
              data: encodeFunctionData({
                abi: erc20Abi,
                functionName: "approve",
                args: [PIMLICO_ERC20_PAYMASTER_V08, feeCap],
              }),
            },
            { target: token, value: 0n, data: transfer },
          ]
        : [{ target: token, value: 0n, data: transfer }];
  if (!request.announcement) return calls;
  const metadata = encodeStandardAnnouncementMetadata({
    viewTag: request.announcement.viewTag,
    token:
      request.token === "native" ? "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" : request.token,
    amount: amountOut,
  }) as Hex;
  return [
    ...calls,
    {
      target: ERC5564_ANNOUNCER as Address,
      value: 0n,
      data: encodeFunctionData({
        abi: ANNOUNCER_ABI,
        functionName: "announce",
        args: [1n, destination, request.announcement.ephemeralPubKey as Hex, metadata],
      }),
    },
  ];
}

const callData = (calls: Call[]) =>
  calls.length === 1
    ? encodeFunctionData({
        abi: ACCOUNT_ABI,
        functionName: "execute",
        args: [calls[0]!.target, calls[0]!.value, calls[0]!.data],
      })
    : encodeFunctionData({ abi: ACCOUNT_ABI, functionName: "executeBatch", args: [calls] });

export function heldMoveStub(options: StubOptions) {
  const requests: {
    cashout: HeldCashoutRequest[];
    prepare: HeldPrepareRequest[];
    submit: HeldSubmitRequest[];
  } = {
    cashout: [],
    prepare: [],
    submit: [],
  };
  const outcomes = [...(options.outcomes ?? [{ status: "landed" as const }])];
  const post: HeldPost = async (path, body) => {
    if (options.offline === true || (options.offline === "submit" && path === HELD_SUBMIT_PATH))
      throw new TypeError("Failed to fetch");
    if (path === HELD_PREPARE_PATH || path === HELD_CASHOUT_PREPARE_PATH) {
      const cashout = path === HELD_CASHOUT_PREPARE_PATH ? (body as HeldCashoutRequest) : null;
      const request = body as HeldPrepareRequest;
      if (cashout) requests.cashout.push(cashout);
      else requests.prepare.push(request);
      // The Xochi API's refusal shape (xochi PR 1098).
      if (options.refuse) {
        const { code, retryAfter } = options.refuse;
        return {
          status: 422,
          body: {
            success: false,
            error: "refused",
            error_category: code,
            ...(retryAfter !== undefined && { retryAfter }),
          },
        };
      }
      if (options.refuseAnnounced && request.announcement)
        return {
          status: 422,
          body: { success: false, error: "refused", error_category: options.refuseAnnounced },
        };
      const mode = options.mode ?? "self_pay";
      const feeCap = mode === "sponsored" ? 0n : (options.feeCap ?? 10_000n);
      const amountOut =
        cashout?.action === "open"
          ? BigInt(cashout.sale.amount)
          : (cashout ? (options.remaining ?? 0n) : options.balance) - feeCap;
      const op: UserOperationV08 = {
        sender: request.heldAddress,
        nonce: "0x0",
        callData: callData(
          cashout ? cashoutCallsFor(cashout, feeCap) : callsFor(request, mode, amountOut, feeCap),
        ),
        callGasLimit: "0x30000",
        verificationGasLimit: "0x30000",
        preVerificationGas: "0x10000",
        maxFeePerGas: "0x3b9aca00",
        maxPriorityFeePerGas: "0x100000",
        signature: "0x",
        ...(mode !== "native" && {
          paymaster: PIMLICO_ERC20_PAYMASTER_V08,
          paymasterVerificationGasLimit: "0x20000",
          paymasterPostOpGasLimit: "0x10000",
          paymasterData: "0x",
        }),
        ...(options.firstOp !== false && {
          factory: EIP7702_FACTORY_MARKER,
          factoryData: "0x",
          eip7702Auth: { address: SIMPLE_7702_ACCOUNT, chainId: request.chainId, nonce: "0x0" },
        }),
      };
      const served = {
        userOpHash: computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, request.chainId),
        chainId: request.chainId,
        entryPoint: ENTRYPOINT_V08_ADDRESS,
        userOperation: op,
        mode,
        amountOut: amountOut.toString(),
        feeCap: feeCap.toString(),
        carriesRecipientCredit: false,
        validUntil: mode === "native" ? null : String(options.validUntil ?? 1_766_000_300),
      };
      return { status: 200, body: options.serve ? options.serve(served) : served };
    }
    if (path === HELD_SUBMIT_PATH) {
      requests.submit.push(body as HeldSubmitRequest);
      const served = options.serveSubmit?.(requests.submit.length - 1);
      if (served) return served;
      const next = outcomes.length > 1 ? outcomes.shift()! : outcomes[0]!;
      return {
        status: 200,
        body: {
          status: next.status,
          txHash: `0x${"ab".repeat(32)}`,
          opHash: `0x${"cd".repeat(32)}`,
          feeCharged: (next.feeCharged ?? 0n).toString(),
          announced: "not_applicable",
        },
      };
    }
    return { status: 404, body: {} };
  };
  return { post, requests };
}
