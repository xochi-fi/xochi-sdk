/**
 * One held move: quote (prepare and verify) when the address is known, then on Send sign
 * and submit what was verified, polling a pending outcome with the same op.
 */

import type { Address, Hex } from "viem";
import { serializeSignature, sign } from "viem/accounts";
import {
  computeEip7702AuthorizationHash,
  type Eip7702AuthorizationRequest,
  type StealthKeys,
} from "@xochi/signer";
import type { StealthRecipient } from "../../pages/send/stealthRecipient.js";
import type { HeldPayment } from "../restealth.js";
import type { HeldMoveClient } from "./client.js";
import { heldPrivateKey } from "./keys.js";
import { oneTimeHolds, wipeOneTime, type OneTimeAddress } from "./oneTime.js";
import { signHeldMoveProof, wireToken } from "./proof.js";
import { verifyHeldMove, type HeldMoveExpectation } from "./verify.js";
import type { HeldCode, HeldPrepared } from "./wire.js";

export interface HeldQuoteInput {
  row: HeldPayment;
  destination: Address;
  oneTime?: { recipient: StealthRecipient; address: OneTimeAddress };
  fundingTxHash?: string;
}

export interface HeldDeps {
  client: HeldMoveClient;
  balance: (row: HeldPayment) => Promise<bigint>;
  blockNumber: (chainId: number) => Promise<bigint>;
  trustedDelegates: (chainId: number) => readonly string[];
  paymasters: (chainId: number) => readonly string[];
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface HeldQuote {
  input: HeldQuoteInput;
  prepared: HeldPrepared;
  expectation: HeldMoveExpectation;
  authorization: Eip7702AuthorizationRequest | null;
}

export type QuoteResult =
  | { ok: true; quote: HeldQuote }
  | { ok: false; refusal: HeldCode; retryAfter?: number }
  | { ok: false; refusal: null; offline: boolean };

export type SendOutcome =
  | { status: "landed"; txHash?: string; depositId?: string }
  | { status: "reverted"; feeCharged: bigint }
  | { status: "pending" }
  | { status: "offline" }
  /** Withdraw only: this op is given up, whether or not it was sent. Prepare again. */
  | { status: "expired" }
  /** A sale at the live rate only: the rate can't be had now, and nothing was sent. */
  | { status: "rate_paused" }
  | { status: "failed" };

const POLL_MS = 6_000;
/**
 * How a held submit answer reads (Riddler 6c33671c2, every answer within 11 s):
 * - 200 `landed` / `reverted` settle it; 200 `pending` means the op may be out: poll the
 *   same op, then wait for the nonce.
 * - 422 (a bundler refusal, or a sale refused by the limits of now) and 500 `internal_error`
 *   are final: never sent. So is a 503 in `UNSENT`, a sale's own refusal: it asks for a new
 *   prepare later, not for the same op again.
 * - 503 and 429 wait `retryAfter` and submit the same op again. Only a 503
 *   `temporarily_unavailable` proves nothing went out; a plain 503 (load shedding), the
 *   Xochi API's `claim_service_unavailable` (Riddler timed out or was unreachable, maybe
 *   after a send) or a 429 says nothing about an earlier submit of the same hash.
 *   A sale at the live rate gives up after `PAUSED_TRIES` of them (`onUnavailable`), at once
 *   if the wait is long: nodes that disagree may soon agree, a price that is gone is not back
 *   within a poll or two.
 * - A 410 with `details.sent: false` is final: Riddler counts every copy of the op it was
 *   given, and says so only when none went out.
 * - 400, 401, 403 and any other 410 (`prepare_expired`) stop, and say nothing about an
 *   earlier submit.
 *   What a 410 means for a cash-out is `sendCashout`'s rule.
 * - Anything else (another 5xx, a body that does not parse) says nothing: pending.
 *
 * "Not sent" needs proof: a final answer, or a stop or running
 * out of polls when every earlier answer was a 503 `temporarily_unavailable`. Otherwise the
 * send stays pending and settles by the nonce or balance.
 */
const STOPS: ReadonlySet<number> = new Set([400, 401, 403, 410]);
const UNSENT: ReadonlySet<HeldCode> = new Set(["sale_paused", "active_intent_blocks_withdrawal"]);
const POLLS = 20;
const PAUSED_TRIES = 3;
/** Seconds; a longer `retryAfter` is left to the user where the tries are few. */
export const LONGEST_WAIT = 10;
const failed = (): QuoteResult => ({ ok: false, refusal: null, offline: false });

export async function quoteHeld(
  input: HeldQuoteInput,
  keys: StealthKeys,
  deps: HeldDeps,
): Promise<QuoteResult> {
  const { row, destination, oneTime } = input;
  if (oneTime && !oneTimeHolds(oneTime.recipient, oneTime.address)) return failed();
  let key: Hex;
  let balance: bigint;
  try {
    key = heldPrivateKey(keys, row);
    balance = await deps.balance(row);
  } catch {
    return failed();
  }
  const proofIssuedAt = Math.floor(deps.now() / 1000);
  const ownershipProof = await signHeldMoveProof(key, {
    chainId: row.chainId,
    heldAddress: row.address,
    token: row.token,
    destination,
    issuedAt: proofIssuedAt,
  });
  const answer = await deps.client.prepare({
    chainId: row.chainId,
    heldAddress: row.address.toLowerCase(),
    token: wireToken(row.token),
    destination: destination.toLowerCase(),
    sourceAddress: row.source.toLowerCase(),
    ownershipProof,
    proofIssuedAt,
    ...(input.fundingTxHash && { fundingTxHash: input.fundingTxHash }),
    ...(oneTime && {
      announcement: {
        schemeId: 1 as const,
        ephemeralPubKey: oneTime.address.ephemeralPubKey,
        viewTag: oneTime.address.viewTag,
      },
    }),
  });
  if (!answer.ok) {
    if (answer.refusal === null) return { ok: false, refusal: null, offline: answer.offline };
    const { refusal, retryAfter } = answer;
    return retryAfter === undefined ? { ok: false, refusal } : { ok: false, refusal, retryAfter };
  }
  const expectation: HeldMoveExpectation = {
    chainId: row.chainId,
    heldAddress: row.address,
    token: row.token,
    balance,
    destination,
    ...(oneTime && {
      announcement: {
        ephemeralPubKey: oneTime.address.ephemeralPubKey,
        viewTag: oneTime.address.viewTag,
      },
    }),
    trustedDelegates: deps.trustedDelegates(row.chainId),
    paymasters: deps.paymasters(row.chainId),
  };
  const check = verifyHeldMove(answer.data, expectation);
  if (!check.ok) return failed();
  return {
    ok: true,
    quote: { input, prepared: answer.data, expectation, authorization: check.authorization },
  };
}

const signHash = async (hash: Hex, privateKey: Hex) =>
  serializeSignature(await sign({ hash, privateKey }));

export async function sendHeld(
  quote: HeldQuote,
  keys: StealthKeys,
  deps: Pick<HeldDeps, "client" | "sleep">,
): Promise<SendOutcome> {
  const { input, prepared, expectation } = quote;
  const oneTime = input.oneTime;
  if (oneTime && !oneTimeHolds(oneTime.recipient, oneTime.address)) return { status: "failed" };
  const check = verifyHeldMove(prepared, expectation);
  if (!check.ok) return { status: "failed" };
  let key: Hex;
  try {
    key = heldPrivateKey(keys, input.row);
  } catch {
    return { status: "failed" };
  }
  return submitSigned(prepared, check.authorization, key, deps, () => {
    if (oneTime) wipeOneTime(oneTime.address);
  });
}

/** Signs an op its caller has just verified, then submits it and polls that same op. */
export async function submitSigned(
  prepared: HeldPrepared,
  authorization: Eip7702AuthorizationRequest | null,
  key: Hex,
  deps: Pick<HeldDeps, "client" | "sleep">,
  onSigned?: () => void,
  /** What to report in place of the rules above. */
  instead: {
    /** On a 410; `unsent` when it says that the op never went out. */
    onExpired?: (unsent: boolean) => SendOutcome;
    /** On a lasting 503 `temporarily_unavailable` while nothing can have been sent. */
    onUnavailable?: SendOutcome;
  } = {},
): Promise<SendOutcome> {
  const signature = await signHash(prepared.userOpHash as Hex, key);
  const authorizationSignature = authorization
    ? await signHash(computeEip7702AuthorizationHash(authorization) as Hex, key)
    : undefined;
  onSigned?.();
  const body = {
    chainId: prepared.chainId,
    userOpHash: prepared.userOpHash,
    signature,
    ...(authorizationSignature && { authorizationSignature }),
  };
  // Whether any answer so far fails to prove the op never went out: a 200 pending, or a
  // 503 or 429 other than a 503 temporarily_unavailable.
  let maybeSent = false;
  for (let attempt = 0; attempt < POLLS; attempt++) {
    const answer = await deps.client.submit(body);
    if (!answer.ok) {
      if (answer.refusal === null && answer.offline) return { status: "offline" };
      const status = "status" in answer ? answer.status : undefined;
      if (status === 422) return { status: "failed" };
      if (status === 500 && answer.refusal === "internal_error") return { status: "failed" };
      if (status === 503 && answer.refusal && UNSENT.has(answer.refusal))
        return { status: "failed" };
      const unsent = status === 410 && "unsent" in answer && answer.unsent === true;
      if (status === 410 && instead.onExpired) return instead.onExpired(unsent);
      if (status !== undefined && STOPS.has(status))
        return maybeSent && !unsent ? { status: "pending" } : { status: "failed" };
      if (status !== 503 && status !== 429) return { status: "pending" };
      const wait = "retryAfter" in answer ? answer.retryAfter : undefined;
      if (status !== 503 || answer.refusal !== "temporarily_unavailable") maybeSent = true;
      else if (instead.onUnavailable && !maybeSent) {
        const last = attempt + 1 >= PAUSED_TRIES || wait === undefined || wait > LONGEST_WAIT;
        if (last) return instead.onUnavailable;
      }
      await deps.sleep(wait === undefined ? POLL_MS : wait * 1000);
      continue;
    }
    const { status, txHash, depositId, feeCharged } = answer.data;
    if (status === "landed")
      return { status, ...(txHash && { txHash }), ...(depositId && { depositId }) };
    if (status === "reverted") return { status, feeCharged: feeCharged ?? 0n };
    maybeSent = true;
    await deps.sleep(POLL_MS);
  }
  return maybeSent ? { status: "pending" } : { status: "failed" };
}
