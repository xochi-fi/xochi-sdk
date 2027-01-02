/**
 * Whether a served held move is safe for `P''` to sign. Every call the op makes is rebuilt
 * here from what the user saw and compared byte for byte: the transfer to the shown
 * destination for `amountOut`, the approve to a pinned paymaster for exactly `feeCap`
 * (self-pay), and with a one-time address, the announce of (Q, R, view tag, token,
 * amount). The hash is recomputed under the pinned EntryPoint, and an authorization may
 * only name a trusted delegate on this chain.
 */

import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import {
  computeUserOpHash,
  encodeStandardAnnouncementMetadata,
  ENTRYPOINT_V08_ADDRESS,
  ERC5564_ANNOUNCER,
  ERC5564_NATIVE_TOKEN,
  isEip7702FactoryMarker,
  type Eip7702AuthorizationRequest,
  type UserOperationV08,
} from "@xochi/signer";
import type { HeldPrepared } from "./wire.js";

const ACCOUNT_ABI = parseAbi([
  "function execute(address target, uint256 value, bytes data)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);
const ANNOUNCER_ABI = parseAbi([
  "function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)",
]);

export interface HeldCall {
  target: string;
  value: bigint;
  data: string;
}

export interface HeldMoveExpectation {
  chainId: number;
  heldAddress: string;
  token: string;
  /** Live balance of `token` at `P''`: the whole of it moves. */
  balance: bigint;
  /** Where the funds land: Q for a recipient's one-time address. */
  destination: string;
  announcement?: { ephemeralPubKey: string; viewTag: number };
  trustedDelegates: readonly string[];
  paymasters: readonly string[];
}

/** What every op a held address signs is held to, whatever its calls do. */
export type HeldOpExpectation = Pick<
  HeldMoveExpectation,
  "chainId" | "heldAddress" | "trustedDelegates" | "paymasters"
>;

export type HeldMoveCheck =
  | { ok: true; authorization: Eip7702AuthorizationRequest | null }
  | { ok: false; reason: string };

const same = (a: unknown, b: string) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const native = (token: string) => token.toLowerCase() === ERC5564_NATIVE_TOKEN;

function decodeCalls(callData: unknown): HeldCall[] | null {
  if (typeof callData !== "string" || !/^0x[0-9a-fA-F]*$/u.test(callData)) return null;
  try {
    const decoded = decodeFunctionData({ abi: ACCOUNT_ABI, data: callData as Hex });
    if (decoded.functionName === "execute") {
      const [target, value, data] = decoded.args;
      return [{ target, value, data }];
    }
    return decoded.args[0].map(({ target, value, data }) => ({ target, value, data }));
  } catch {
    return null;
  }
}

function expectedCalls(prepared: HeldPrepared, expect: HeldMoveExpectation, paymaster: string) {
  const { amountOut, feeCap, mode } = prepared;
  const destination = expect.destination.toLowerCase() as Address;
  const token = expect.token.toLowerCase() as Address;
  const transfer = (to: Address, amount: bigint) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
  const calls: HeldCall[] =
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
                args: [paymaster.toLowerCase() as Address, feeCap],
              }),
            },
            { target: token, value: 0n, data: transfer(destination, amountOut) },
          ]
        : [{ target: token, value: 0n, data: transfer(destination, amountOut) }];
  if (!expect.announcement) return calls;
  const metadata = encodeStandardAnnouncementMetadata({
    viewTag: expect.announcement.viewTag,
    token: expect.token,
    amount: amountOut,
  }) as Hex;
  return [
    ...calls,
    {
      target: ERC5564_ANNOUNCER,
      value: 0n,
      data: encodeFunctionData({
        abi: ANNOUNCER_ABI,
        functionName: "announce",
        args: [1n, destination, expect.announcement.ephemeralPubKey as Hex, metadata],
      }),
    },
  ];
}

function authorizationOf(
  op: UserOperationV08,
  served: unknown,
  expect: HeldOpExpectation,
): Eip7702AuthorizationRequest | null | string {
  const auth = op.eip7702Auth ?? served;
  if (op.factory === undefined || op.factory === null)
    return auth === undefined || auth === null ? null : "unexpected authorization";
  if (!isEip7702FactoryMarker(op.factory)) return "unexpected account code";
  if (op.factoryData !== undefined && op.factoryData !== null && op.factoryData !== "0x")
    return "unexpected account code";
  if (typeof auth !== "object" || auth === null) return "missing authorization";
  const { address, chainId, nonce } = auth as Record<string, unknown>;
  if (!expect.trustedDelegates.some((delegate) => same(address, delegate)))
    return "untrusted delegate";
  if (
    (typeof chainId !== "string" && typeof chainId !== "number") ||
    BigInt(chainId) !== BigInt(expect.chainId)
  )
    return "authorization for another chain";
  if (typeof nonce !== "string" && typeof nonce !== "number" && typeof nonce !== "bigint")
    return "bad authorization nonce";
  return { chainId: expect.chainId, address: address as string, nonce };
}

function amountsHold(prepared: HeldPrepared, expect: HeldMoveExpectation): boolean {
  const { mode, amountOut, feeCap } = prepared;
  if (amountOut <= 0n) return false;
  if (mode === "native") return native(expect.token) && amountOut + feeCap <= expect.balance;
  if (native(expect.token)) return false;
  return mode === "sponsored"
    ? feeCap === 0n && amountOut === expect.balance
    : feeCap > 0n && amountOut + feeCap === expect.balance;
}

export function verifyHeldMove(prepared: HeldPrepared, expect: HeldMoveExpectation): HeldMoveCheck {
  if (prepared.chainId === expect.chainId && !amountsHold(prepared, expect))
    return { ok: false, reason: "amounts do not add up" };
  return verifyHeldOp(prepared, expect, (paymaster) => expectedCalls(prepared, expect, paymaster));
}

/** The op itself: chain, EntryPoint, sender, gas payer, delegate, every call, and the hash. */
export function verifyHeldOp(
  prepared: HeldPrepared,
  expect: HeldOpExpectation,
  callsFor: (paymaster: string) => HeldCall[],
): HeldMoveCheck {
  const refuse = (reason: string): HeldMoveCheck => ({ ok: false, reason });
  const op = prepared.userOperation as UserOperationV08;
  if (prepared.chainId !== expect.chainId) return refuse("wrong chain");
  if (!same(prepared.entryPoint, ENTRYPOINT_V08_ADDRESS)) return refuse("wrong EntryPoint");
  if (!same(op.sender, expect.heldAddress)) return refuse("wrong sender");
  const paymaster = typeof op.paymaster === "string" ? op.paymaster : "";
  if (prepared.mode === "native" ? paymaster !== "" : paymaster === "")
    return refuse("unexpected gas payer");
  if (prepared.mode === "self_pay" && !expect.paymasters.some((pinned) => same(paymaster, pinned)))
    return refuse("paymaster not pinned");
  const authorization = authorizationOf(op, prepared.eip7702Auth, expect);
  if (typeof authorization === "string") return refuse(authorization);
  const calls = decodeCalls(op.callData);
  let expected: HeldCall[];
  try {
    expected = callsFor(paymaster);
  } catch {
    return refuse("unexpected addresses");
  }
  if (
    !calls ||
    calls.length !== expected.length ||
    calls.some(
      (call, index) =>
        !same(call.target, expected[index]!.target) ||
        call.value !== expected[index]!.value ||
        call.data.toLowerCase() !== expected[index]!.data.toLowerCase(),
    )
  )
    return refuse("op does something else");
  let hash: string;
  try {
    hash = computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, expect.chainId);
  } catch {
    return refuse("op does not hash");
  }
  if (hash.toLowerCase() !== prepared.userOpHash.toLowerCase()) return refuse("hash mismatch");
  return { ok: true, authorization };
}
