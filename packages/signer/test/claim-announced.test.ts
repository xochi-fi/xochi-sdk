/**
 * An announced claim (Riddler item 633): `/claim/prepare` with an `announcement` pays a
 * one-time stealth recipient and logs its ERC-5564 announcement in the same op, so
 * `callData` is `executeBatch([payout, announce])`. The expected batch is built here with
 * ethers' `Interface`, independently of the verifier's own encoder.
 */

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { ethers } from "ethers";
import {
  ERC5564_ANNOUNCER,
  ERC5564_NATIVE_TOKEN,
  computeUserOpHash,
  verifyAnnouncedEip7702ClaimUserOp,
  verifyEip7702ClaimUserOp,
  type AnnouncedClaimParams,
  type UserOperationV08,
  type VerifyEip7702ClaimUserOpParams,
} from "@xochi/signer";

interface Vector {
  name: string;
  chain_id: number;
  stealth_address: string;
  recipient: string;
  token: string;
  amount: string;
  user_operation: UserOperationV08;
  user_op_hash: string;
}

const file = JSON.parse(
  readFileSync(new URL("./vectors/eip7702-claim-vectors.json", import.meta.url), "utf8"),
) as { entry_point: string; delegate: string; vectors: Vector[] };
const { entry_point: ENTRY_POINT, delegate: DELEGATE } = file;
const v = file.vectors.find((x) => x.name === "first-claim-mainnet")!;

const account = new ethers.Interface([
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);
const erc20 = new ethers.Interface(["function transfer(address to, uint256 amount)"]);
const announcer = new ethers.Interface([
  "function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)",
]);

const R = "0x02" + "ab".repeat(32);
const VIEW_TAG = 0x5c;
const announcement = { ephemeralPubKey: R, viewTag: VIEW_TAG };

type Call = [string, bigint, string];

function metadata(viewTag: number, token: string, amount: bigint): string {
  const selector = token === ERC5564_NATIVE_TOKEN ? "0xeeeeeeee" : "0xa9059cbb";
  return ethers.concat([ethers.toBeHex(viewTag, 1), selector, token, ethers.toBeHex(amount, 32)]);
}

function announceCall(
  opts: { to?: string; viewTag?: number; key?: string; token?: string; amount?: bigint } = {},
): Call {
  const token = opts.token ?? v.token;
  const amount = opts.amount ?? BigInt(v.amount);
  return [
    ERC5564_ANNOUNCER,
    0n,
    announcer.encodeFunctionData("announce", [
      1,
      opts.to ?? v.recipient,
      opts.key ?? R,
      metadata(opts.viewTag ?? VIEW_TAG, token, amount),
    ]),
  ];
}

const payCall = (to = v.recipient, amount = BigInt(v.amount)): Call => [
  v.token,
  0n,
  erc20.encodeFunctionData("transfer", [to, amount]),
];

type Params = VerifyEip7702ClaimUserOpParams & AnnouncedClaimParams;

function params(calls: Call[], overrides: Partial<Params> = {}): Params {
  const op = {
    ...v.user_operation,
    callData: account.encodeFunctionData("executeBatch", [calls]),
  };
  return {
    userOperation: op,
    entryPoint: ENTRY_POINT,
    servedUserOpHash: computeUserOpHash(op, ENTRY_POINT, v.chain_id),
    servedChainId: v.chain_id,
    expectedChainId: v.chain_id,
    stealthAddress: v.stealth_address,
    recipientAddress: v.recipient,
    expectedOwner: v.stealth_address,
    trustedDelegates: [DELEGATE],
    announced: { token: v.token.toLowerCase() },
    recipientAnnouncement: announcement,
    fullBalance: null,
    ...overrides,
  };
}

const refused = (p: Params) => {
  const result = verifyAnnouncedEip7702ClaimUserOp(p);
  expect(result.ok).toBe(false);
  return result.ok ? "" : result.reason;
};

describe("announced claim", () => {
  it("verifies executeBatch([transfer, announce]) built from the client's R and view tag", () => {
    const result = verifyAnnouncedEip7702ClaimUserOp(params([payCall(), announceCall()]));
    expect(result.ok && result.decoded).toEqual({ token: v.token, amount: BigInt(v.amount) });
  });

  it("verifies a native payout and its 0xeeeeeeee metadata", () => {
    const amount = 10n ** 15n;
    const calls: Call[] = [
      [v.recipient, amount, "0x"],
      announceCall({ token: ERC5564_NATIVE_TOKEN, amount }),
    ];
    const result = verifyAnnouncedEip7702ClaimUserOp(
      params(calls, { announced: { token: ERC5564_NATIVE_TOKEN } }),
    );
    expect(result.ok && result.decoded).toEqual({ token: ERC5564_NATIVE_TOKEN, amount });
  });

  it("holds a full-balance announced claim to the live balance", () => {
    const amount = BigInt(v.amount);
    const base = params([payCall(), announceCall()]);
    const ok = verifyAnnouncedEip7702ClaimUserOp({
      ...base,
      fullBalance: {
        servedPayoutAmount: String(amount),
        fullBalance: { announcedAmount: amount, liveBalance: amount },
      },
    });
    expect(ok.ok).toBe(true);
    const short = verifyAnnouncedEip7702ClaimUserOp({
      ...base,
      fullBalance: {
        servedPayoutAmount: String(amount),
        fullBalance: { announcedAmount: amount, liveBalance: amount + 1n },
      },
    });
    expect(short.ok).toBe(false);
  });

  it("refuses a plain transfer when an announcement was sent", () => {
    const op = v.user_operation;
    expect(refused(params([], { userOperation: op, servedUserOpHash: v.user_op_hash }))).toMatch(
      /executeBatch/,
    );
  });

  it("refuses the batch when no announcement was sent", () => {
    const result = verifyEip7702ClaimUserOp(params([payCall(), announceCall()]));
    expect(result.ok ? "" : result.reason).toMatch(/execute/);
  });

  const tampered: [string, Call[]][] = [
    ["a different view tag", [payCall(), announceCall({ viewTag: VIEW_TAG ^ 1 })]],
    ["a different ephemeral key", [payCall(), announceCall({ key: "0x03" + "ab".repeat(32) })]],
    ["another stealth address", [payCall(), announceCall({ to: "0x" + "77".repeat(20) })]],
    ["an amount other than the payout", [payCall(), announceCall({ amount: 1n })]],
    ["another announcer", [payCall(), ["0x" + "55".repeat(20), 0n, announceCall()[2]]]],
    ["value on the announce", [payCall(), [ERC5564_ANNOUNCER, 1n, announceCall()[2]]]],
    ["the announce first", [announceCall(), payCall()]],
    ["a third call", [payCall(), announceCall(), payCall()]],
    ["no announce", [payCall()]],
  ];
  for (const [name, calls] of tampered) {
    it(`refuses ${name}`, () => {
      refused(params(calls));
    });
  }

  it("refuses a payout to another address, even announced to it", () => {
    const other = "0x" + "77".repeat(20);
    expect(refused(params([payCall(other), announceCall({ to: other })]))).toMatch(/transfers to/);
  });
});
