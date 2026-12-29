/**
 * Verification of a served stealth-claim UserOperation against what the client
 * independently knows. Network-free: the Xochi Worker forwards `userOperation` /
 * `entryPoint` / `userOpHash` / `chainId` from Riddler verbatim.
 */

import {
  computeUserOpHash,
  decodeCreateAccountCall,
  decodeErc20TransferData,
  decodeErc20TransferExecute,
  decodeExecuteBatch,
  decodeNativeTransferExecute,
  ENTRYPOINT_V08_ADDRESS,
  isEip7702FactoryMarker,
  UserOperationError,
  type DecodedCreateAccountCall,
  type Eip7702AuthorizationRequest,
  type UserOperationV08,
} from "./erc4337";
import { ethers } from "ethers";
import { sameAddressish, sameNumeric } from "./compare";
import { coder } from "./primitives";
import {
  encodeStandardAnnouncementMetadata,
  ERC5564_ANNOUNCER,
  ERC5564_NATIVE_TOKEN,
  STEALTH_SCHEME_ID,
} from "./stealth-receive";

export class XochiClaimMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XochiClaimMismatchError";
  }
}

/** The `/xochi/claim/prepare` response. */
export interface PreparedClaim {
  userOpHash?: string;
  chainId?: number | string;
  stealthAddress?: string;
  counterfactualAddress?: string;
  /** Absent on a deployment predating the inspectable-op response (Riddler#851). */
  entryPoint?: string;
  /** The SPONSORED op: the one the hash was computed over. Absent on the same deployments. */
  userOperation?: UserOperationV08;
  /**
   * Decimal base units the op pays out (Riddler item 535). Display only: the amount signed is
   * the one decoded from `callData`, and a served value that disagrees with it is refused.
   */
  payoutAmount?: string;
  [key: string]: unknown;
}

/**
 * A `fullBalance: true` prepare (Riddler item 535): the op pays out the account's whole
 * balance of the payout token instead of exactly the announced amount. Both numbers are the
 * CLIENT's: the announced amount from the on-chain announcement, the balance from its own
 * `balanceOf(sender)` (`eth_getBalance` for native ETH) on the claim chain. Never pass a
 * balance the server served: the check is that the op moves what the client sees.
 */
export interface FullBalanceExpectation {
  /** Amount the announcement says was paid, in base units. Must be positive. */
  announcedAmount: bigint | string | number;
  /** The account's live balance of the payout token, read by the client. */
  liveBalance: bigint | string | number;
}

/** What the client independently knows a claim should do, from its own request + `/xochi/status`. */
export interface ClaimExpectation {
  /** The `--recipient` the caller asked to sweep to. */
  recipient: string;
  /** `status.counterfactualAddress`, the account holding the settled funds. */
  counterfactualAddress: string;
  /**
   * `status.settlementChainId`, the chain the settlement landed on. Absence is a verification
   * GAP, not a check that quietly does not apply: the counterfactual address is identical on
   * every EVM chain, so an op bound to the wrong one sweeps a different balance. Riddler
   * always populates it (`Xochi.Adapter`), so a settled intent lacking it is anomalous.
   */
  settlementChainId?: number | string | null;
  expectedToken?: string | null;
  expectedAmount?: string | number | bigint | null;
  /**
   * Set exactly when the request sent `fullBalance: true`. Then the op must pay out
   * `liveBalance`, which must be at least `announcedAmount`, the response must carry a
   * matching `payoutAmount`. Absent, the default path is unchanged: the amount is not
   * enforced. On either path a native payout (`expectedToken` is the ERC-5564 native token
   * `0xeeee...eeee`) is `execute(recipient, amount, "")`. Valid only for `action: "transfer"`.
   */
  fullBalance?: FullBalanceExpectation | null;
  /**
   * Set exactly when the request sent an `announcement` (Riddler item 633): the recipient is a
   * one-time stealth address the client derived, and the claim also logs its ERC-5564
   * announcement. Then `callData` must be `executeBatch` of exactly two calls: the payout to
   * `recipient`, then `announce(1, recipient, ephemeralPubKey, metadata)` on the pinned
   * {@link ERC5564_ANNOUNCER}, with the metadata rebuilt here from `viewTag` and the payout's
   * token and amount. Absent, a batch is refused as before.
   */
  recipientAnnouncement?: RecipientAnnouncement | null;
  /** Turn every gap into a refusal instead of a `{verified: false}` report. Opt-in. */
  requireVerified?: boolean;
}

/** The announcement a claim to a one-time stealth recipient carries: the client's own R and view tag. */
export interface RecipientAnnouncement {
  /** Compressed secp256k1 ephemeral public key R, 33 bytes hex. */
  ephemeralPubKey: string;
  /** ERC-5564 view tag, one byte. */
  viewTag: number;
}

/** `announce(uint256,address,bytes,bytes)` on the ERC-5564 announcer. */
const ANNOUNCE_SELECTOR = ethers.id("announce(uint256,address,bytes,bytes)").slice(0, 10);

type DecodedPayout = ReturnType<typeof decodeErc20TransferExecute>;

/**
 * The payout of an announced claim: `executeBatch([payment, announce])`, the announce rebuilt
 * byte for byte from what the client sent and what the payment moves.
 */
function decodeAnnouncedPayout(
  callData: unknown,
  nativePayout: boolean,
  announcement: RecipientAnnouncement,
): DecodedPayout {
  const refuse = (why: string): never => {
    throw new XochiClaimMismatchError(
      `the UserOperation ${why} -- an announced claim is executeBatch([payout, announce]). ` +
        "Refusing to sign.",
    );
  };
  let calls: ReturnType<typeof decodeExecuteBatch>;
  try {
    calls = decodeExecuteBatch(callData);
  } catch (e) {
    if (e instanceof UserOperationError) throw new XochiClaimMismatchError(e.message);
    throw e;
  }
  if (calls.length !== 2) return refuse(`makes ${calls.length} calls`);
  const [payment, announce] = calls as [(typeof calls)[0], (typeof calls)[0]];
  let transfer: DecodedPayout;
  if (nativePayout) {
    if (payment.data !== "0x") return refuse("carries an inner call in its native payout");
    transfer = {
      token: ERC5564_NATIVE_TOKEN,
      value: 0n,
      to: payment.target,
      amount: payment.value,
    };
  } else {
    const inner = decodeErc20TransferData(payment.data);
    if (!inner) return refuse("does not pay out with transfer(recipient, amount)");
    transfer = { token: payment.target, value: payment.value, to: inner.to, amount: inner.amount };
  }
  let expected: string;
  try {
    const metadata = encodeStandardAnnouncementMetadata({
      viewTag: announcement.viewTag,
      token: transfer.token,
      amount: transfer.amount,
    });
    expected =
      ANNOUNCE_SELECTOR +
      coder
        .encode(
          ["uint256", "address", "bytes", "bytes"],
          // Announced to whoever the payment pays; the caller then holds that to the recipient.
          [STEALTH_SCHEME_ID, transfer.to, announcement.ephemeralPubKey, metadata],
        )
        .slice(2);
  } catch {
    return refuse("cannot be checked against this announcement");
  }
  if (
    !sameAddressish(announce.target, ERC5564_ANNOUNCER) ||
    announce.value !== 0n ||
    announce.data !== expected.toLowerCase()
  ) {
    return refuse("does not announce exactly this payment to the recipient");
  }
  return transfer;
}

export interface ClaimVerification {
  /**
   * True only when the served op was recomputed to the served hash AND every check ran and
   * passed, including the chain binding. A check that could not run leaves this false; it
   * does not mean "nothing looked wrong".
   */
  verified: boolean;
  /** Why verification was skipped. Set only when `verified` is false. */
  reason?: string;
  /** What the op actually moves, once decoded. Surfaced so a caller can see what it authorised. */
  token?: string;
  amount?: string;
}

/**
 * Asserts the UserOp `/xochi/claim/prepare` wants signed is the claim that was asked
 * for. Recovering the signature to the derived stealth signer is not an authorization
 * check: it proves the signature matches the key, which is true of any 32 bytes, and at
 * the moment `prepare` is called the counterfactual account holds the settled funds.
 *
 * The checks run in dependency order. Recomputing the hash from `userOperation` +
 * `entryPoint` + `chainId` is load-bearing: until the struct is known to be the digest's
 * preimage, reading fields off it says nothing. Then `sender` must be the counterfactual
 * account from `/xochi/status`, and `callData` must be
 * `execute(token, 0, transfer(recipient, amount))` with the requested recipient, the
 * field that decides where the money goes. Token and amount are compared only when the
 * caller supplied them, `/xochi/status` carrying neither.
 *
 * Absent fields warn rather than refuse, because a server predating Riddler#851 serves
 * no `userOperation` and hard-failing breaks every client pointed at one: this returns
 * `{verified: false, reason}` and the caller warns, while `requireVerified` (CLI:
 * `--require-verified-userop`) turns every gap into a throw. So it does NOT close the gap
 * alone, a malicious server can omit the field too; once every deployment serves the op,
 * absence becomes a refusal.
 */
export function assertPreparedClaimMatchesRequest(
  prepared: PreparedClaim,
  expected: ClaimExpectation,
): ClaimVerification {
  // A gap is something this function could not check, not something it checked and refused.
  // `requireVerified` decides whether a gap is fatal here or reported for the caller to warn
  // about.
  const gap = (reason: string): ClaimVerification => {
    if (expected.requireVerified) {
      throw new XochiClaimMismatchError(`${reason} Refusing to sign (--require-verified-userop).`);
    }
    return { verified: false, reason };
  };

  if (!prepared.userOperation || !prepared.entryPoint) {
    const missing = [
      prepared.userOperation ? null : "userOperation",
      prepared.entryPoint ? null : "entryPoint",
    ]
      .filter(Boolean)
      .join(" and ");
    return gap(
      `claim/prepare served no ${missing}, so the userOpHash cannot be recomputed and this signs a ` +
        "digest that cannot be inspected. Expected from a server predating axol-io/Riddler#851; " +
        "a server that HAS it and omits it anyway looks exactly the same from here.",
    );
  }

  // Pinned, not echoed: the EntryPoint is the EIP-712 verifyingContract for the op, so
  // an attacker-chosen one recomputes cleanly against its own served hash.
  if (String(prepared.entryPoint).toLowerCase() !== ENTRYPOINT_V08_ADDRESS.toLowerCase()) {
    throw new XochiClaimMismatchError(
      `claim/prepare names EntryPoint ${JSON.stringify(prepared.entryPoint)}, but ERC-4337 v0.8 is ` +
        `${ENTRYPOINT_V08_ADDRESS} on every EVM chain -- recomputing the hash against the served ` +
        "address would just agree with whatever was sent. Refusing to sign.",
    );
  }

  if (prepared.chainId === undefined || prepared.chainId === null) {
    throw new XochiClaimMismatchError(
      "claim/prepare served a userOperation but no chainId -- the chain is part of the hash preimage, " +
        "so without it the digest cannot be reproduced. Refusing to sign.",
    );
  }

  let recomputed: string;
  try {
    recomputed = computeUserOpHash(
      prepared.userOperation,
      String(prepared.entryPoint),
      prepared.chainId,
    );
  } catch (e) {
    if (e instanceof UserOperationError) {
      throw new XochiClaimMismatchError(e.message);
    }
    throw e;
  }

  if (recomputed.toLowerCase() !== String(prepared.userOpHash).toLowerCase()) {
    throw new XochiClaimMismatchError(
      `claim/prepare asks for a signature over ${prepared.userOpHash}, but the UserOperation it served ` +
        `hashes to ${recomputed} -- the digest is not this op's. Whatever it IS the hash of is not ` +
        "something this client can see. Refusing to sign.",
    );
  }

  const op = prepared.userOperation;

  if (!sameAddressish(String(op.sender ?? ""), expected.counterfactualAddress)) {
    throw new XochiClaimMismatchError(
      `the UserOperation spends from ${JSON.stringify(op.sender)} but this intent settled to ` +
        `${expected.counterfactualAddress} -- refusing to sign an operation against a different account.`,
    );
  }

  // A stealth settle records the settlement chain (== the intent's to_chain_id), and the
  // account address is identical on every EVM chain, so an op bound to the wrong chain is a
  // claim against a different balance at the same address. No settlement chain is a GAP, not
  // an inapplicable check: reporting `verified` for an op whose chain was never bound would
  // let a hostile server delete this check by omitting one status field. Same warn-or-refuse
  // path as an absent userOperation, never a silent pass.
  if (expected.settlementChainId === undefined || expected.settlementChainId === null) {
    return gap(
      "/xochi/status carried no settlementChainId, so the UserOperation's chain cannot be bound to " +
        "the chain the settlement landed on. The counterfactual account has the same address on every " +
        "EVM chain, so an op built for another chain would sweep a different balance. Riddler always " +
        "populates this field, so its absence is anomalous rather than merely an old deployment.",
    );
  }

  if (!sameNumeric(prepared.chainId, expected.settlementChainId)) {
    throw new XochiClaimMismatchError(
      `claim/prepare built the UserOperation for chain ${prepared.chainId} but the settlement landed ` +
        `on chain ${expected.settlementChainId} -- the counterfactual address is the same on every ` +
        "EVM chain, so this would sweep a different balance. Refusing to sign.",
    );
  }

  // A native payout (Riddler `UserOperation.build_native_transfer/1`) is decoded only when the
  // caller named the native token; without an expected token only the ERC-20 shape is read.
  const nativePayout =
    typeof expected.expectedToken === "string" &&
    expected.expectedToken.toLowerCase() === ERC5564_NATIVE_TOKEN;

  let transfer: DecodedPayout;
  try {
    if (expected.recipientAnnouncement) {
      transfer = decodeAnnouncedPayout(op.callData, nativePayout, expected.recipientAnnouncement);
    } else if (nativePayout) {
      const native = decodeNativeTransferExecute(op.callData);
      // The ETH rides as the call's value; report it as the amount, with no extra value.
      transfer = { token: ERC5564_NATIVE_TOKEN, value: 0n, to: native.to, amount: native.amount };
    } else {
      transfer = decodeErc20TransferExecute(op.callData);
    }
  } catch (e) {
    if (e instanceof UserOperationError) {
      throw new XochiClaimMismatchError(e.message);
    }
    throw e;
  }

  if (!sameAddressish(transfer.to, expected.recipient)) {
    throw new XochiClaimMismatchError(
      `the UserOperation transfers to ${transfer.to} but ${expected.recipient} was requested -- ` +
        "this is the field that decides where the settled funds land. Refusing to sign.",
    );
  }

  if (transfer.value !== 0n) {
    throw new XochiClaimMismatchError(
      `the UserOperation also sends ${transfer.value} wei of the account's native balance alongside the ` +
        "token transfer -- a stealth claim carries no value. Refusing to sign.",
    );
  }

  // Pinning `value` to zero bounds what the CALL spends, not what the op spends on GAS.
  // Without a paymaster the account pays its own prefund from unbounded server-chosen gas
  // fields, so an unsponsored op with maxed fees drains the account's native balance while
  // still delivering the token correctly. A claim is always sponsored, so requiring it costs
  // nothing honest.
  if (op.paymaster === undefined || op.paymaster === null) {
    throw new XochiClaimMismatchError(
      "the UserOperation names no paymaster, so the counterfactual account would pay its own gas at " +
        `maxFeePerGas=${JSON.stringify(op.maxFeePerGas)} -- a stealth claim is always sponsored, and an ` +
        "unsponsored one can drain the account's native balance as gas regardless of the token transfer " +
        "being correct. Refusing to sign.",
    );
  }

  if (expected.expectedToken) {
    if (!sameAddressish(transfer.token, String(expected.expectedToken))) {
      throw new XochiClaimMismatchError(
        `the UserOperation sweeps token ${transfer.token} but ${expected.expectedToken} was expected -- ` +
          "refusing to sign.",
      );
    }
  }

  if (expected.expectedAmount !== undefined && expected.expectedAmount !== null) {
    if (!sameNumeric(transfer.amount, expected.expectedAmount)) {
      throw new XochiClaimMismatchError(
        `the UserOperation sweeps ${transfer.amount} base units but ${expected.expectedAmount} was ` +
          "expected -- refusing to sign.",
      );
    }
  }

  const served = prepared.payoutAmount;
  if (expected.fullBalance != null) {
    const announced = uintOf(expected.fullBalance.announcedAmount);
    const live = uintOf(expected.fullBalance.liveBalance);
    if (announced === null || announced === 0n || live === null) {
      throw new XochiClaimMismatchError(
        "a full-balance claim needs the announced amount and the live balance as non-negative " +
          "integers read by this client (the announced amount positive) -- without them the payout " +
          "cannot be bounded. Refusing to sign.",
      );
    }
    if (transfer.amount < announced) {
      throw new XochiClaimMismatchError(
        `the UserOperation pays out ${transfer.amount} base units, less than the ${announced} the ` +
          "announcement says was paid -- a full-balance claim never pays less. Refusing to sign.",
      );
    }
    if (transfer.amount !== live) {
      throw new XochiClaimMismatchError(
        `the UserOperation pays out ${transfer.amount} base units but the account holds ${live} -- ` +
          "a full-balance claim moves exactly the live balance. Refusing to sign.",
      );
    }
    if (served === undefined || served === null) {
      throw new XochiClaimMismatchError(
        "claim/prepare answered a full-balance request without payoutAmount, so it is not a " +
          "full-balance response. Refusing to sign.",
      );
    }
  }
  if (served !== undefined && served !== null) {
    if (typeof served !== "string" || !/^(0|[1-9][0-9]*)$/.test(served)) {
      throw new XochiClaimMismatchError(
        `claim/prepare served payoutAmount ${JSON.stringify(served)}, which is not a decimal ` +
          "base-unit amount. Refusing to sign.",
      );
    }
    if (BigInt(served) !== transfer.amount) {
      throw new XochiClaimMismatchError(
        `claim/prepare says the payout is ${served} base units but the UserOperation pays out ` +
          `${transfer.amount} -- what would be shown is not what would be signed. Refusing to sign.`,
      );
    }
  }

  return { verified: true, token: transfer.token, amount: String(transfer.amount) };
}

/** A non-negative integer from a bigint, a safe integer or a decimal string; null otherwise. */
function uintOf(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) return BigInt(value);
  return null;
}

// Refusal reasons a UI shows verbatim. Shared by both verifiers, so an EIP-7702
// refusal reads exactly like the SimpleAccount one for the same failure.
const REASON = {
  noOp: "The server did not send the operation to check, so it cannot be verified.",
  noAnnouncement:
    "This payment's announcement does not say which token it is in, so the operation cannot be checked.",
  wrongChain: "The operation was built for a different network.",
  wrongAccountCode: "The operation names an unexpected account factory.",
  wrongOwner: "The operation would hand the account to a different owner.",
} as const;

/**
 * The announcement's decoded ERC-5564 metadata: read off chain during the scan, from bytes
 * the server does not get to choose. Structural, so a caller's own decoded shape (which may
 * carry the view tag, selector and amount too) is accepted and echoed back unchanged.
 */
export interface ClaimAnnouncement {
  /** ERC-20 the payment settled in. */
  token: string;
  /** SimpleAccountFactory the announcement names for the counterfactual account. */
  factory: string;
  /** CREATE2 salt the announcement names. */
  salt: bigint;
}

/** What the verified operation moves, as {@link assertPreparedClaimMatchesRequest} decoded it. */
export interface VerifiedClaimTransfer {
  /** ERC-20 the outer `execute` calls; equal to `announced.token` once verified. */
  token: string;
  /** Payout in token base units. Surfaced, not enforced; see {@link verifyClaimUserOp}. */
  amount: bigint;
}

export interface VerifyClaimUserOpParams<A extends ClaimAnnouncement = ClaimAnnouncement> {
  /** The op the server served, or undefined if it served none. */
  userOperation: UserOperationV08 | undefined;
  /** EntryPoint the hash was computed against, as served. */
  entryPoint: string | undefined;
  /** The digest the client is being asked to sign. */
  servedUserOpHash: string;
  /**
   * Chain the SERVER says the hash was computed over. Checked against `expectedChainId`
   * before recomputing: recomputing with a server-chosen chain reproduces the served digest
   * for any chain and proves only that the server is self-consistent.
   */
  servedChainId: number;
  /** Chain the client actually scanned. The op has to be built for this one. */
  expectedChainId: number;
  /** Counterfactual account the client asked about. */
  counterfactualAddress: string;
  /** Recipient the client asked for. The field an attacker would swap. */
  recipientAddress: string;
  /**
   * Address of the key about to sign, which must be the deployed account's owner. Derived
   * from the per-payment spending key, never taken from the server.
   */
  expectedOwner: string;
  /**
   * The announcement's decoded metadata, or null when the blob was too short to carry any.
   * Null REFUSES: with no announcement there is nothing server-independent to compare the
   * token, factory and salt against.
   */
  announced: A | null;
}

export type VerifyClaimUserOpResult<A extends ClaimAnnouncement = ClaimAnnouncement> =
  /** `announced` is echoed back non-null, so a caller showing the payout need not re-narrow it. */
  { ok: true; decoded: VerifiedClaimTransfer; announced: A } | { ok: false; reason: string };

/**
 * Decides whether a prepared stealth claim is safe to sign, binding it to the announcement.
 * Ported from `@xochi-fi/shared` 0.2.1's `verifyClaimUserOp` with the same branch order and
 * refusal text, so a UI showing `reason` verbatim reads the same.
 *
 * The protocol half is {@link assertPreparedClaimMatchesRequest} with `requireVerified`
 * forced on (what `@xochi/client`'s `checkPreparedClaim` runs): the hash recomputed under the
 * pinned v0.8 EntryPoint, `sender` == the counterfactual, the settlement chain, `callData` ==
 * `execute(token, 0, transfer(recipient, amount))`, zero native value, a paymaster, and the
 * token against the announced one. Its refusal message is returned as `reason` unchanged.
 *
 * What this adds is what only the claiming client can supply: the on-chain ERC-5564
 * announcement and the signing key. The factory and salt are read off the announcement, and
 * the owner `factoryData` deploys the account to is held to the key about to sign.
 *
 * In order: the op and EntryPoint are present, the announcement decoded, the served chain is
 * the scanned one (before hashing, since recomputing with a server-chosen chain proves only
 * self-consistency), the protocol half, the factory, a readable `createAccount(owner, salt)`,
 * the owner, the salt. Every input is required: an optional input on a fail-closed verifier
 * is a check with an off switch.
 *
 * A native-ETH payment (the announcement names `0xeeee...eeee`) is the native payout
 * `execute(recipient, amount, "")` instead of the ERC-20 transfer.
 *
 * NOT checked: the payout amount. The caller gets `decoded.amount` and `announced` back to
 * show the user. A `fullBalance: true` prepare is verified by
 * {@link verifyFullBalanceClaimUserOp} instead, which does check it.
 */
export function verifyClaimUserOp<A extends ClaimAnnouncement>(
  params: VerifyClaimUserOpParams<A>,
): VerifyClaimUserOpResult<A> {
  return verifySimpleAccountClaim(params, null, null);
}

/** The inputs a `fullBalance: true` claim adds (Riddler item 535). Both are required. */
export interface FullBalanceClaimParams {
  /**
   * The response's `payoutAmount`, as served. Required to be a decimal equal to the decoded
   * amount: a full-balance response without it is not one.
   */
  servedPayoutAmount: unknown;
  /** The client's own announced amount and live balance; see {@link FullBalanceExpectation}. */
  fullBalance: FullBalanceExpectation;
}

/**
 * {@link verifyClaimUserOp} for a prepare that sent `fullBalance: true` (Riddler item 535):
 * every check it runs, then the payout is held to the client's numbers. The decoded amount
 * must equal `fullBalance.liveBalance` (the client's own `balanceOf(sender)`, or
 * `eth_getBalance` for native) and be at least `fullBalance.announcedAmount`, and
 * `servedPayoutAmount` must be present and equal to it. When the announcement names native
 * ETH, the op must be `execute(recipient, amount, "")`.
 */
export function verifyFullBalanceClaimUserOp<A extends ClaimAnnouncement>(
  params: VerifyClaimUserOpParams<A> & FullBalanceClaimParams,
): VerifyClaimUserOpResult<A> {
  return verifySimpleAccountClaim(params, params, null);
}

/**
 * What a prepare that sent an `announcement` (Riddler item 633) adds: the claim pays a
 * one-time stealth recipient and logs its ERC-5564 announcement in the same op. Both fields
 * are required; `fullBalance` is null unless the request also sent `fullBalance: true`.
 */
export interface AnnouncedClaimParams {
  /** The R and view tag the client sent; see {@link ClaimExpectation.recipientAnnouncement}. */
  recipientAnnouncement: RecipientAnnouncement;
  /** The full-balance inputs, or null for an exact-amount claim. */
  fullBalance: FullBalanceClaimParams | null;
}

/**
 * {@link verifyClaimUserOp} (or, with `fullBalance`, {@link verifyFullBalanceClaimUserOp}) for
 * a prepare that sent an announcement: every check they run, with `callData` held to
 * `executeBatch([payout, announce])` as {@link ClaimExpectation.recipientAnnouncement} says.
 */
export function verifyAnnouncedClaimUserOp<A extends ClaimAnnouncement>(
  params: VerifyClaimUserOpParams<A> & AnnouncedClaimParams,
): VerifyClaimUserOpResult<A> {
  return verifySimpleAccountClaim(params, params.fullBalance, params.recipientAnnouncement);
}

function verifySimpleAccountClaim<A extends ClaimAnnouncement>(
  params: VerifyClaimUserOpParams<A>,
  full: FullBalanceClaimParams | null,
  announceTo: RecipientAnnouncement | null,
): VerifyClaimUserOpResult<A> {
  const { userOperation: op, entryPoint, servedChainId, expectedChainId, announced } = params;
  const refuse = (reason: string): VerifyClaimUserOpResult<A> => ({ ok: false, reason });

  if (!op || !entryPoint) {
    return refuse(REASON.noOp);
  }

  if (!announced) {
    return refuse(REASON.noAnnouncement);
  }

  if (servedChainId !== expectedChainId) {
    return refuse(REASON.wrongChain);
  }

  // `@xochi/client`'s `checkPreparedClaim`, inlined because the client depends on this
  // package: every gap throws under `requireVerified`, and the thrown message is the reason.
  let transfer: VerifiedClaimTransfer;
  try {
    const verification = assertPreparedClaimMatchesRequest(
      {
        userOpHash: params.servedUserOpHash,
        chainId: servedChainId,
        entryPoint,
        userOperation: op,
        payoutAmount: full?.servedPayoutAmount as string | undefined,
      },
      {
        recipient: params.recipientAddress,
        counterfactualAddress: params.counterfactualAddress,
        settlementChainId: expectedChainId,
        // The recipient check reads the INNER transfer, which decodes the same against any
        // target, so the outer call is bound to the token the announcement names.
        expectedToken: announced.token,
        fullBalance: full?.fullBalance ?? null,
        recipientAnnouncement: announceTo,
        requireVerified: true,
      },
    );
    if (!verification.verified || !verification.token || !verification.amount) {
      return refuse(verification.reason ?? "the claim operation could not be verified");
    }
    transfer = { token: verification.token, amount: BigInt(verification.amount) };
  } catch (err) {
    return refuse(
      err instanceof XochiClaimMismatchError
        ? err.message
        : `claim verification failed unexpectedly: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (
    typeof op.factory !== "string" ||
    op.factory.toLowerCase() !== announced.factory.toLowerCase()
  ) {
    return refuse(REASON.wrongAccountCode);
  }

  let deployment: DecodedCreateAccountCall;
  try {
    deployment = decodeCreateAccountCall(op.factoryData);
  } catch (e) {
    if (e instanceof UserOperationError) {
      return refuse("The operation does not say who would own the account, so it was not signed.");
    }
    throw e;
  }

  if (deployment.owner.toLowerCase() !== params.expectedOwner.toLowerCase()) {
    return refuse(REASON.wrongOwner);
  }

  if (deployment.salt !== announced.salt) {
    return refuse("The operation is for a different payment.");
  }

  return { ok: true, decoded: transfer, announced };
}

/** The announcement's token, read off chain with the standard 57-byte layout. */
export interface Eip7702ClaimAnnouncement {
  /** ERC-20 the payment settled in. */
  token: string;
}

export interface VerifyEip7702ClaimUserOpParams<
  A extends Eip7702ClaimAnnouncement = Eip7702ClaimAnnouncement,
> {
  /** The op the server served, or undefined if it served none. */
  userOperation: UserOperationV08 | undefined;
  /** EntryPoint the hash was computed against, as served. */
  entryPoint: string | undefined;
  /** The digest the client is being asked to sign. */
  servedUserOpHash: string;
  /** Chain the SERVER says the hash was computed over; checked before recomputing. */
  servedChainId: number;
  /** Chain the client actually scanned. */
  expectedChainId: number;
  /** The announced `address(P')`, which holds the funds and is the op's `sender`. */
  stealthAddress: string;
  /** Recipient the client asked for. */
  recipientAddress: string;
  /**
   * Address of the key about to sign, derived from the per-payment spending key. Must be
   * the sender: Simple7702Account accepts a signature from `address(this)` only.
   */
  expectedOwner: string;
  /**
   * Delegates this client lets `address(P')` be pointed at on `expectedChainId`
   * (`@xochi/client` `TRUSTED_7702_DELEGATES`). Signing an authorization to any other
   * contract hands it the account. Empty refuses every authorizing op.
   */
  trustedDelegates: readonly string[];
  /** The announcement's decoded metadata; null refuses. */
  announced: A | null;
}

export type VerifyEip7702ClaimUserOpResult<
  A extends Eip7702ClaimAnnouncement = Eip7702ClaimAnnouncement,
> =
  | {
      ok: true;
      decoded: VerifiedClaimTransfer;
      announced: A;
      /**
       * The EIP-7702 authorization to sign with the stealth key alongside the userOpHash,
       * or null when the op carries none (`address(P')` already delegated). Built from
       * checked fields only: a pinned delegate and the scanned chain.
       */
      authorization: Eip7702AuthorizationRequest | null;
    }
  | { ok: false; reason: string };

/**
 * Decides whether a prepared EIP-7702 stealth claim is safe to sign: a sponsored
 * EntryPoint v0.8 op whose `sender` is the stealth EOA `address(P')` itself, delegated to
 * Simple7702Account (same `execute` ABI as SimpleAccount) by an authorization the stealth
 * key signs. The counterpart of {@link verifyClaimUserOp} for `eip7702` payments.
 *
 * In order: the op and EntryPoint are present, the announcement decoded, the served chain
 * is the scanned one, `sender` is both the announced address and the signing key's
 * address, then the initCode. With a `factory` it must be the EIP-7702 marker with empty
 * `factoryData` and an `eip7702Auth` naming a trusted delegate on the scanned chain (the
 * hash commits to that delegate); without one the op must carry no authorization. Then
 * the protocol half, {@link assertPreparedClaimMatchesRequest} under `requireVerified`:
 * the hash recomputed under the pinned v0.8 EntryPoint, `callData` ==
 * `execute(token, 0, transfer(recipient, amount))` with the announced token, zero native
 * value and a paymaster.
 *
 * The authorization's nonce is taken from the op: a wrong one only makes the
 * authorization inert, never valid elsewhere, because the chain and delegate are pinned.
 *
 * NOT checked: the payout amount, as in {@link verifyClaimUserOp}. A `fullBalance: true`
 * prepare is verified by {@link verifyFullBalanceEip7702ClaimUserOp}.
 */
export function verifyEip7702ClaimUserOp<A extends Eip7702ClaimAnnouncement>(
  params: VerifyEip7702ClaimUserOpParams<A>,
): VerifyEip7702ClaimUserOpResult<A> {
  return verifyEip7702Claim(params, null, null);
}

/**
 * {@link verifyEip7702ClaimUserOp} for a prepare that sent `fullBalance: true`, with the
 * payout checks of {@link verifyFullBalanceClaimUserOp}.
 */
export function verifyFullBalanceEip7702ClaimUserOp<A extends Eip7702ClaimAnnouncement>(
  params: VerifyEip7702ClaimUserOpParams<A> & FullBalanceClaimParams,
): VerifyEip7702ClaimUserOpResult<A> {
  return verifyEip7702Claim(params, params, null);
}

/** {@link verifyAnnouncedClaimUserOp} for an `eip7702` payment. */
export function verifyAnnouncedEip7702ClaimUserOp<A extends Eip7702ClaimAnnouncement>(
  params: VerifyEip7702ClaimUserOpParams<A> & AnnouncedClaimParams,
): VerifyEip7702ClaimUserOpResult<A> {
  return verifyEip7702Claim(params, params.fullBalance, params.recipientAnnouncement);
}

function verifyEip7702Claim<A extends Eip7702ClaimAnnouncement>(
  params: VerifyEip7702ClaimUserOpParams<A>,
  full: FullBalanceClaimParams | null,
  announceTo: RecipientAnnouncement | null,
): VerifyEip7702ClaimUserOpResult<A> {
  const { userOperation: op, entryPoint, servedChainId, expectedChainId, announced } = params;
  const refuse = (reason: string): VerifyEip7702ClaimUserOpResult<A> => ({ ok: false, reason });

  if (!op || !entryPoint) return refuse(REASON.noOp);
  if (!announced) return refuse(REASON.noAnnouncement);
  if (servedChainId !== expectedChainId) return refuse(REASON.wrongChain);

  const sender = typeof op.sender === "string" ? op.sender : "";
  if (
    !sameAddressish(sender, params.stealthAddress) ||
    !sameAddressish(sender, params.expectedOwner)
  ) {
    return refuse(REASON.wrongOwner);
  }

  let authorization: Eip7702AuthorizationRequest | null = null;
  const auth = op.eip7702Auth;
  if (op.factory === undefined || op.factory === null) {
    if (auth !== undefined && auth !== null) return refuse(REASON.wrongAccountCode);
  } else {
    if (!isEip7702FactoryMarker(op.factory)) return refuse(REASON.wrongAccountCode);
    if (op.factoryData !== undefined && op.factoryData !== null && op.factoryData !== "0x") {
      return refuse(REASON.wrongAccountCode);
    }
    if (typeof auth !== "object" || auth === null) return refuse(REASON.wrongAccountCode);
    const { address, chainId, nonce } = auth as Record<string, unknown>;
    if (
      typeof address !== "string" ||
      !params.trustedDelegates.some((delegate) => sameAddressish(delegate, address))
    ) {
      return refuse(REASON.wrongAccountCode);
    }
    if (
      (typeof chainId !== "string" && typeof chainId !== "number") ||
      !sameNumeric(chainId, expectedChainId)
    ) {
      return refuse(REASON.wrongChain);
    }
    if (typeof nonce !== "string" && typeof nonce !== "number" && typeof nonce !== "bigint") {
      return refuse(REASON.wrongAccountCode);
    }
    authorization = { chainId: expectedChainId, address, nonce };
  }

  try {
    const verification = assertPreparedClaimMatchesRequest(
      {
        userOpHash: params.servedUserOpHash,
        chainId: servedChainId,
        entryPoint,
        userOperation: op,
        payoutAmount: full?.servedPayoutAmount as string | undefined,
      },
      {
        recipient: params.recipientAddress,
        counterfactualAddress: params.stealthAddress,
        settlementChainId: expectedChainId,
        expectedToken: announced.token,
        fullBalance: full?.fullBalance ?? null,
        recipientAnnouncement: announceTo,
        requireVerified: true,
      },
    );
    if (!verification.verified || !verification.token || !verification.amount) {
      return refuse(verification.reason ?? "the claim operation could not be verified");
    }
    return {
      ok: true,
      decoded: { token: verification.token, amount: BigInt(verification.amount) },
      announced,
      authorization,
    };
  } catch (err) {
    return refuse(
      err instanceof XochiClaimMismatchError
        ? err.message
        : `claim verification failed unexpectedly: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// ---------------------------------------------------------------------------------------
// Full sweep (Riddler item 535)
// ---------------------------------------------------------------------------------------

/** `sweep.calls[i].token` for the account's native ETH. */
export const SWEEP_NATIVE_TOKEN = ERC5564_NATIVE_TOKEN;

/** Most entries a sweep's `sweep.calls` (and so its `executeBatch`) may carry. */
export const MAX_SWEEP_CALLS = 10;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** One entry of the prepare response's `sweep.calls`. */
export interface SweepCallEntry {
  /** ERC-20 contract, or {@link SWEEP_NATIVE_TOKEN} for native ETH. */
  token: string;
  /** Decimal base units. */
  amount: string;
}

/** The `/claim/prepare` response's `sweep` object for `action: "sweep"`. */
export interface PreparedSweep {
  calls: SweepCallEntry[];
  /** The server's USD estimate of the whole sweep. Display only; never checked. */
  valueUsd?: unknown;
}

/** One live balance the client read itself on the claim chain. */
export interface SweepLiveBalance {
  /** ERC-20 contract, or {@link SWEEP_NATIVE_TOKEN} for native ETH. */
  token: string;
  /** `balanceOf(account)`, or `eth_getBalance(account)` for native. */
  balance: bigint;
}

/** Stable refusal codes of {@link verifySweepUserOp}, named by the `claim-sweep.json` vectors. */
export type SweepRefusalCode =
  | "no_op"
  | "wrong_chain"
  | "entry_point"
  | "hash_mismatch"
  | "wrong_sender"
  | "account_code"
  | "no_paymaster"
  | "bad_recipient"
  | "bad_sweep"
  | "bad_balances"
  | "not_execute_batch"
  | "call_count"
  | "token_mismatch"
  | "wrong_recipient"
  | "call_shape"
  | "amount_mismatch"
  | "balance_missing"
  | "balance_mismatch";

export interface VerifySweepUserOpParams {
  /** The op the server served, or undefined if it served none. */
  userOperation: UserOperationV08 | undefined;
  /** EntryPoint the hash was computed against, as served. */
  entryPoint: string | undefined;
  /** The digest the client is being asked to sign. */
  servedUserOpHash: string;
  /** Chain the SERVER says the hash was computed over; checked before recomputing. */
  servedChainId: number;
  /** Chain the client read the balances on. */
  expectedChainId: number;
  /**
   * The account being swept, as the client knows it: the counterfactual SimpleAccount, or
   * `address(P')` for an `eip7702` payment. The op's `sender`.
   */
  senderAddress: string;
  /** The recipient the ownership proof was signed over. Every call must pay it. */
  recipientAddress: string;
  /** The response's `sweep` object, as served (validated here). */
  sweep: unknown;
  /**
   * Every balance the client read itself on `expectedChainId`, one entry per token in
   * `sweep.calls` (the server's choice of tokens). Never served values: each verified amount
   * must equal the entry for its token here.
   */
  liveBalances: readonly SweepLiveBalance[];
}

export type VerifySweepUserOpResult =
  | {
      ok: true;
      /** What the op moves, in `sweep.calls` order. Native ETH is {@link SWEEP_NATIVE_TOKEN}. */
      calls: { token: string; amount: bigint }[];
      /** The served USD estimate, echoed unchecked for display. */
      valueUsd: unknown;
    }
  | { ok: false; code: SweepRefusalCode; reason: string };

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL_RE = /^(0|[1-9][0-9]*)$/;

/**
 * Decides whether a prepared full sweep (`action: "sweep"`, Riddler item 535) is safe to sign.
 * The op is one `executeBatch` that moves the account's whole balance of every token in
 * `sweep.calls` to the recipient: `transfer(recipient, balance)` per ERC-20, plus at most one
 * `Call{recipient, balance, ""}` for native ETH.
 *
 * In order: the op and EntryPoint are present; the served chain is the one the client read
 * balances on; the EntryPoint is the pinned v0.8 one; the op recomputes to the served hash;
 * `sender` is the swept account; the op carries no initCode or authorization (a sweep runs
 * only after a claim, so the account already exists or is already delegated); a paymaster
 * sponsors it; the recipient is an address that is neither zero nor the sender; `sweep` is
 * well formed (1 to {@link MAX_SWEEP_CALLS} entries, positive decimal amounts, no token
 * twice; native ETH is {@link SWEEP_NATIVE_TOKEN}, `0xeeee...eeee`); and then, call by call in
 * `sweep.calls` order, the call pays the recipient exactly that entry's token and amount, and
 * the amount is the client's own live balance of the token. No other call, no value except
 * the single native entry.
 *
 * The SERVER chooses which tokens to sweep (Riddler counts entries worth over $0.10, at most
 * {@link MAX_SWEEP_CALLS}). So `ok` means every listed token moves its whole live balance to
 * the recipient and nothing else moves; it does not mean the account is left empty. A token
 * the server left out stays in the account, and a listed "token" is only ever called with
 * `transfer(recipient, balance)`. Read each listed token's balance yourself (`balanceOf`, or
 * `eth_getBalance` for `0xeeee...eeee`) on `expectedChainId`; an entry with no read refuses.
 *
 * Every input is required. Returns a stable `code` beside the prose `reason`.
 */
export function verifySweepUserOp(params: VerifySweepUserOpParams): VerifySweepUserOpResult {
  const { userOperation: op, entryPoint, servedChainId, expectedChainId } = params;
  const refuse = (code: SweepRefusalCode, reason: string): VerifySweepUserOpResult => ({
    ok: false,
    code,
    reason,
  });

  if (!op || !entryPoint) return refuse("no_op", REASON.noOp);
  if (servedChainId !== expectedChainId) return refuse("wrong_chain", REASON.wrongChain);
  if (String(entryPoint).toLowerCase() !== ENTRYPOINT_V08_ADDRESS.toLowerCase()) {
    return refuse("entry_point", "The operation names an unexpected EntryPoint.");
  }

  let recomputed: string;
  try {
    recomputed = computeUserOpHash(op, entryPoint, servedChainId);
  } catch (e) {
    if (e instanceof UserOperationError) return refuse("hash_mismatch", e.message);
    throw e;
  }
  if (recomputed.toLowerCase() !== String(params.servedUserOpHash).toLowerCase()) {
    return refuse("hash_mismatch", "The digest to sign is not the hash of the operation served.");
  }

  const sender = typeof op.sender === "string" ? op.sender : "";
  if (!EVM_ADDRESS_RE.test(sender) || !sameAddressish(sender, params.senderAddress)) {
    return refuse("wrong_sender", "The operation spends from a different account.");
  }

  const empty = (v: unknown) => v === undefined || v === null || v === "0x";
  if (!empty(op.factory) || !empty(op.factoryData) || !empty(op.eip7702Auth)) {
    return refuse("account_code", REASON.wrongAccountCode);
  }

  // A non-address paymaster ("0x") already failed the hash recompute above.
  if (op.paymaster === undefined || op.paymaster === null) {
    return refuse(
      "no_paymaster",
      "The operation is not sponsored, so the account would pay its own gas from the balance being swept.",
    );
  }

  const recipient = params.recipientAddress;
  if (
    !EVM_ADDRESS_RE.test(recipient) ||
    recipient.toLowerCase() === ZERO_ADDRESS ||
    sameAddressish(recipient, sender)
  ) {
    return refuse("bad_recipient", "The sweep recipient is not a payable address.");
  }

  const entries = sweepEntries(params.sweep);
  if (!entries) return refuse("bad_sweep", "The server's sweep summary is malformed.");

  const live = new Map<string, bigint>();
  for (const b of params.liveBalances) {
    const token = typeof b?.token === "string" ? b.token.toLowerCase() : "";
    if (
      !EVM_ADDRESS_RE.test(token) ||
      typeof b.balance !== "bigint" ||
      b.balance < 0n ||
      live.has(token)
    ) {
      return refuse("bad_balances", "The balances read for this account are malformed.");
    }
    live.set(token, b.balance);
  }

  let calls: ReturnType<typeof decodeExecuteBatch>;
  try {
    calls = decodeExecuteBatch(op.callData);
  } catch (e) {
    if (e instanceof UserOperationError) return refuse("not_execute_batch", e.message);
    throw e;
  }
  if (calls.length !== entries.length) {
    return refuse(
      "call_count",
      "The operation makes a different number of transfers than the sweep lists.",
    );
  }

  for (const [i, entry] of entries.entries()) {
    const call = calls[i]!;
    let to: string;
    let amount: bigint;
    if (entry.token === SWEEP_NATIVE_TOKEN) {
      if (call.data !== "0x") {
        return refuse("call_shape", "The native transfer carries a contract call.");
      }
      to = call.target;
      amount = call.value;
    } else {
      if (!sameAddressish(call.target, entry.token)) {
        return refuse(
          "token_mismatch",
          "The operation moves a different token than the sweep lists.",
        );
      }
      if (call.value !== 0n) {
        return refuse("call_shape", "A token transfer also sends native value.");
      }
      const transfer = decodeErc20TransferData(call.data);
      if (!transfer) return refuse("call_shape", "A call is not a plain token transfer.");
      to = transfer.to;
      amount = transfer.amount;
    }
    if (!sameAddressish(to, recipient)) {
      return refuse(
        "wrong_recipient",
        "The operation pays someone other than the requested recipient.",
      );
    }
    if (amount !== entry.amount) {
      return refuse(
        "amount_mismatch",
        "The operation moves a different amount than the sweep lists.",
      );
    }
    const balance = live.get(entry.token);
    if (balance === undefined) {
      return refuse("balance_missing", "No balance was read for a token the sweep moves.");
    }
    if (amount !== balance) {
      return refuse(
        "balance_mismatch",
        "The operation does not move the account's whole balance of a token.",
      );
    }
  }

  const sweep = params.sweep as PreparedSweep;
  return {
    ok: true,
    calls: entries.map((e) => ({ token: e.token, amount: e.amount })),
    valueUsd: sweep.valueUsd,
  };
}

/** `sweep.calls`, normalised; null when malformed. Lowercase tokens, positive amounts. */
function sweepEntries(sweep: unknown): { token: string; amount: bigint }[] | null {
  if (typeof sweep !== "object" || sweep === null) return null;
  const calls = (sweep as Record<string, unknown>).calls;
  if (!Array.isArray(calls) || calls.length === 0 || calls.length > MAX_SWEEP_CALLS) return null;
  const seen = new Set<string>();
  const out: { token: string; amount: bigint }[] = [];
  for (const c of calls) {
    if (typeof c !== "object" || c === null) return null;
    const { token, amount } = c as Record<string, unknown>;
    if (typeof token !== "string" || !EVM_ADDRESS_RE.test(token)) return null;
    if (typeof amount !== "string" || !DECIMAL_RE.test(amount)) return null;
    const t = token.toLowerCase();
    const a = BigInt(amount);
    if (a === 0n || seen.has(t)) return null;
    seen.add(t);
    out.push({ token: t, amount: a });
  }
  return out;
}
