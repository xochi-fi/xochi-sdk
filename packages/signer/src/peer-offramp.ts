/**
 * Stealth cash-out through Peer (`settlement_type: "peer_offramp"`, Riddler cash-out API v1
 * plus its Worker clarifications): the proof that opens a prepare, the checks a client runs on
 * the prepare response before the stealth key signs anything, and the signing that follows.
 * Network-free.
 *
 * Riddler is the Peer maker. Only the stealth key P' signs; the connected wallet is never a
 * source and never signs. The funded account (`stealthAddress`) is P' itself for an `eip7702`
 * payout and the counterfactual SimpleAccount P' owns for a legacy one; it is the Permit2
 * owner and the UserOp sender, while every Xochi Peer Offramp signature recovers to P'.
 *
 * Signatures, never assumed to share one: `PrepareCashout` (opens the prepare), the sponsored
 * `approve_permit2` UserOp and its EIP-7702 authorization (when served), the Permit2 origin
 * pull (`OriginPullWitnessV2`), `ExecuteCashout`, and `CancelCashout` (only on cancel).
 *
 * Trust anchors come from the caller's {@link PeerOfframpPin}: per deployment, from host
 * environment configuration, never from capabilities, discovery or a response. Every served
 * envelope is compared to the pinned types and domain and rehashed under the pinned ones.
 *
 * Interop vectors: `@xochi/spec` `conformance/peer-offramp-v1.json` (Riddler's fixture,
 * vendored byte-for-byte).
 */

import { ethers } from "ethers";
import { coder } from "./primitives";
import { sameAddressish, sameNumeric } from "./compare";
import { checkEip7702InitCode } from "./eip7702-initcode";
import {
  computeUserOpHash,
  decodeCreateAccountCall,
  decodeErc20ApproveExecute,
  ENTRYPOINT_V08_ADDRESS,
  UserOperationError,
  computeEip7702AuthorizationHash,
  type Eip7702AuthorizationRequest,
  type UserOperationV08,
} from "./erc4337";
import { assertValidPrivateKey } from "./private-key";
import { signUserOpHash } from "./stealth";

export const PEER_OFFRAMP_SETTLEMENT_TYPE = "peer_offramp";
export const PEER_OFFRAMP_DOMAIN_NAME = "Xochi Peer Offramp";
export const PEER_OFFRAMP_DOMAIN_VERSION = "1";
/** Peer runs on Base only; every quote's `destinationChainId`. */
export const PEER_OFFRAMP_DESTINATION_CHAIN_ID = 8453;
/** The longest a quote lives from issuance: Riddler's cap, on Riddler's clock. */
export const MAX_CASHOUT_QUOTE_LIFETIME_SECONDS = 900;
/**
 * Slack for a client clock behind Riddler's. The lifetime guard is measured from the client
 * clock, so without it a client 1 s slow refuses every full-lifetime quote, after its prepare
 * proof is spent and the payee registered. Also caps a renewed cancel challenge.
 */
export const CASHOUT_CLOCK_SKEW_SECONDS = 120;
const MAX_AHEAD_SECONDS = MAX_CASHOUT_QUOTE_LIFETIME_SECONDS + CASHOUT_CLOCK_SKEW_SECONDS;
/**
 * The largest fee a client accepts, in basis points of `originAmount` (5%). Client policy, not
 * Riddler's: well above an honest Peer cash-out fee, low enough that a bad or compromised quote
 * signer cannot take most of the payout.
 */
export const MAX_CASHOUT_FEE_BPS = 500;
/** `prepare_proof.expires_at` is at most this far ahead of now. */
export const MAX_PREPARE_PROOF_LIFETIME_SECONDS = 300;
/** `payee_setup.account`: at most this many Unicode scalar values. */
export const MAX_PAYEE_ACCOUNT_LENGTH = 256;
/** `pullV2(address,((address,uint256),uint256,uint256),bytes32,address,bytes)`. */
export const ORIGIN_PULL_V2_SELECTOR = "0x9b937b1f";

type Field = { name: string; type: string };

export const PEER_OFFRAMP_DOMAIN_TYPE: readonly Field[] = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "salt", type: "bytes32" },
];

export const PEER_OFFRAMP_TYPES = {
  PrepareCashout: [
    { name: "stealthAddress", type: "address" },
    { name: "originToken", type: "address" },
    { name: "originAmount", type: "uint256" },
    { name: "rail", type: "string" },
    { name: "currency", type: "string" },
    { name: "minRate", type: "uint256" },
    { name: "refundMetaAddressHash", type: "bytes32" },
    { name: "payeeSetupHash", type: "bytes32" },
    { name: "nonce", type: "bytes32" },
    { name: "expiresAt", type: "uint256" },
  ],
  CashoutQuote: [
    { name: "quoteId", type: "bytes32" },
    { name: "orderId", type: "bytes32" },
    { name: "stealthAddress", type: "address" },
    { name: "originToken", type: "address" },
    { name: "originAmount", type: "uint256" },
    { name: "permit2", type: "address" },
    { name: "spender", type: "address" },
    { name: "originRecipient", type: "address" },
    { name: "permitNonce", type: "uint256" },
    { name: "destinationChainId", type: "uint256" },
    { name: "destinationToken", type: "address" },
    { name: "maker", type: "address" },
    { name: "baseAmount", type: "uint256" },
    { name: "fee", type: "uint256" },
    { name: "remainder", type: "uint256" },
    { name: "buckets", type: "uint256[]" },
    { name: "payeeHash", type: "bytes32" },
    { name: "payeeSetupHash", type: "bytes32" },
    { name: "rail", type: "string" },
    { name: "currency", type: "string" },
    { name: "minRate", type: "uint256" },
    { name: "refundMetaAddressHash", type: "bytes32" },
    { name: "expiresAt", type: "uint256" },
  ],
  ExecuteCashout: [
    { name: "orderId", type: "bytes32" },
    { name: "quoteHash", type: "bytes32" },
    { name: "permitDigest", type: "bytes32" },
    { name: "expiresAt", type: "uint256" },
  ],
  CancelCashout: [
    { name: "orderId", type: "bytes32" },
    { name: "quoteHash", type: "bytes32" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const satisfies Record<string, readonly Field[]>;

export type CashoutPrimaryType = keyof typeof PEER_OFFRAMP_TYPES;

/** The Permit2 domain type and the origin pull's witness types. */
export const PERMIT2_DOMAIN_TYPE: readonly Field[] = [
  { name: "name", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];

export const ORIGIN_PULL_V2_TYPES = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "OriginPullWitnessV2" },
  ],
  TokenPermissions: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  OriginPullWitnessV2: [
    { name: "orderId", type: "bytes32" },
    { name: "recipient", type: "address" },
  ],
} as const satisfies Record<string, readonly Field[]>;

/** Typed data as it crosses the wire: numbers as decimal strings. */
export interface CashoutTypedData {
  domain: Record<string, unknown>;
  types: Record<string, unknown>;
  primaryType: string;
  message: Record<string, unknown>;
}

/**
 * One deployment's trust anchors, from host environment configuration. Never from
 * capabilities, discovery or a response. An empty list refuses everything it gates.
 */
export interface PeerOfframpPin {
  /** The domain `salt`: the deployment ID, bytes32. */
  salt: string;
  /** Addresses whose signature a quote may carry. */
  quoteSigners: readonly string[];
  /** The Permit2 a quote may name (canonical `PERMIT2_ADDRESS` outside fixtures). */
  permit2: string;
  /** Riddler's Base maker addresses: the Peer deposit owner. */
  makers: readonly string[];
  /** The versioned pull proxy (Permit2 `spender`), per origin chain. */
  spenders: Readonly<Record<number, readonly string[]>>;
  /** Where the origin pull may land (`originRecipient`), per origin chain. */
  originRecipients: Readonly<Record<number, readonly string[]>>;
  /** The USDC a cash-out may spend, per origin chain. */
  originTokens: Readonly<Record<number, string>>;
  /** Base USDC. */
  destinationToken: string;
}

/** What the client asked for, independent of any response. */
export interface CashoutExpectation {
  originChainId: number;
  /** The announced funded account. */
  stealthAddress: string;
  /** address(P'), the key that signs. Equal to `stealthAddress` for an `eip7702` payout. */
  signerAddress: string;
  originAmount: bigint | string;
  rail: string;
  currency: string;
  /** Fiat major units per USDC x 10^8. */
  minRate: bigint | string;
  /** The user's own 66-byte meta-address: compressed spending ++ compressed viewing pubkey. */
  refundMetaAddress: string;
  /** `payee_setup.account`, exactly as sent. */
  payeeAccount: string;
}

/**
 * How the funded account is controlled, read from the scan, never from a response:
 * `eip7702` (P' delegated to a trusted Simple7702Account) or `simple_account` (the
 * counterfactual SimpleAccount the announcement names).
 */
export type CashoutAccount =
  | { kind: "eip7702"; trustedDelegates: readonly string[] }
  | { kind: "simple_account"; factory: string; salt: bigint };

/** A parsed `CashoutQuote` message. */
export interface CashoutQuote {
  quoteId: string;
  orderId: string;
  stealthAddress: string;
  originToken: string;
  originAmount: bigint;
  permit2: string;
  spender: string;
  originRecipient: string;
  permitNonce: bigint;
  destinationChainId: bigint;
  destinationToken: string;
  maker: string;
  baseAmount: bigint;
  fee: bigint;
  remainder: bigint;
  buckets: bigint[];
  payeeHash: string;
  /** keccak256(utf8(payee_setup.account)): held to the account the client sent. */
  payeeSetupHash: string;
  rail: string;
  currency: string;
  minRate: bigint;
  refundMetaAddressHash: string;
  expiresAt: bigint;
}

/** The sponsored `approve_permit2` op, in claim casing. */
export interface PreparedCashoutApprove {
  kind: string;
  action: string;
  userOperation: UserOperationV08;
  userOpHash: string;
  entryPoint: string;
  chainId: number | string;
  /** `{chainId, address, nonce, digest}`, only when a delegation is required. */
  authorization?: unknown;
}

/** `permit2.pull_plan`. */
export interface CashoutPullPlan {
  chain_id: string;
  owner: string;
  permit2: string;
  spender: string;
  token: string;
  amount: string;
  nonce: string;
  deadline: string;
  selector: string;
  witness: { order_id: string; recipient: string };
}

/** `POST /api/stealth/cashout/prepare` 200 body. */
export interface PreparedCashout {
  settlement_type: string;
  quote_id: string;
  order_id: string;
  quote: CashoutTypedData;
  quote_hash: string;
  quote_signature: string;
  /** Null when the account has already approved. */
  approve: PreparedCashoutApprove | null;
  permit2: { typed_data: CashoutTypedData; pull_plan: CashoutPullPlan };
  execute_challenge: CashoutTypedData;
  cancel_challenge: CashoutTypedData;
}

export type CashoutCheck<T> = { ok: true; value: T } | { ok: false; reason: string };

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^(0|[1-9][0-9]*)$/;
const META_ADDRESS = /^0x[0-9a-fA-F]{132}$/;

class Refusal extends Error {}
const refuse = (reason: string): never => {
  throw new Refusal(reason);
};
function run<T>(f: () => T): CashoutCheck<T> {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    if (e instanceof Refusal || e instanceof UserOperationError) {
      return { ok: false, reason: e.message };
    }
    return {
      ok: false,
      reason: `cash-out verification failed unexpectedly: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

const inList = (list: readonly string[] | undefined, value: string) =>
  (list ?? []).some((entry) => sameAddressish(entry, value));

function uintOf(value: unknown, field: string): bigint {
  if (typeof value !== "string" || !UINT.test(value)) {
    return refuse(`${field} is not a canonical unsigned decimal string.`);
  }
  return BigInt(value);
}

const sameHex = (a: unknown, b: string) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** keccak256 of the 66-byte refund meta-address. */
export function computeRefundMetaAddressHash(refundMetaAddress: string): string {
  if (!META_ADDRESS.test(refundMetaAddress)) {
    throw new Error("refundMetaAddress must be 66 bytes: compressed spending ++ viewing pubkey");
  }
  return ethers.keccak256(refundMetaAddress).toLowerCase();
}

/** The 66-byte refund meta-address from the two compressed public keys. */
export function encodeRefundMetaAddress(spendingPubKey: string, viewingPubKey: string): string {
  const meta = ethers.concat([spendingPubKey, viewingPubKey]).toLowerCase();
  if (!META_ADDRESS.test(meta)) throw new Error("each refund public key must be 33 bytes");
  return meta;
}

/** `keccak256(utf8(payee_setup.account))`. Refuses an empty or over-long account. */
export function computePayeeSetupHash(account: string): string {
  const scalars = [...account].length;
  if (scalars === 0 || scalars > MAX_PAYEE_ACCOUNT_LENGTH) {
    throw new Error(`payee account must be 1..${MAX_PAYEE_ACCOUNT_LENGTH} characters`);
  }
  if (/[\uD800-\uDFFF]/u.test(account)) throw new Error("payee account is not valid Unicode");
  return ethers.keccak256(ethers.toUtf8Bytes(account)).toLowerCase();
}

function pinnedDomain(pin: PeerOfframpPin, originChainId: number) {
  return {
    name: PEER_OFFRAMP_DOMAIN_NAME,
    version: PEER_OFFRAMP_DOMAIN_VERSION,
    chainId: originChainId,
    salt: pin.salt,
  };
}

const sameFields = (served: unknown, pinned: readonly Field[]) =>
  Array.isArray(served) &&
  served.length === pinned.length &&
  served.every(
    (f, i) =>
      typeof f === "object" &&
      f !== null &&
      Object.keys(f).length === 2 &&
      (f as Field).name === pinned[i]!.name &&
      (f as Field).type === pinned[i]!.type,
  );

/** The served `types` are exactly `pinned` (plus an optional exact `EIP712Domain`). */
function assertPinnedTypes(
  served: unknown,
  pinned: Record<string, readonly Field[]>,
  domainType: readonly Field[],
  what: string,
): void {
  if (typeof served !== "object" || served === null) refuse(`${what} carries no types.`);
  const types = served as Record<string, unknown>;
  const names = Object.keys(types).filter((k) => k !== "EIP712Domain");
  if (names.sort().join(",") !== Object.keys(pinned).sort().join(",")) {
    refuse(`${what} carries types other than the pinned ones.`);
  }
  for (const name of names) {
    if (!sameFields(types[name], pinned[name]!)) refuse(`${what} is not the pinned ${name}.`);
  }
  if ("EIP712Domain" in types && !sameFields(types.EIP712Domain, domainType)) {
    refuse(`${what} has another domain type.`);
  }
}

const mutableTypes = (types: Record<string, readonly Field[]>) =>
  Object.fromEntries(Object.entries(types).map(([k, v]) => [k, v.map((f) => ({ ...f }))]));

/**
 * Checks the served envelope against the pinned primary type and domain, then returns the
 * digest recomputed under the PINNED types and domain. Served types are compared, never used.
 */
function pinnedDigest(
  served: CashoutTypedData,
  primaryType: CashoutPrimaryType,
  pin: PeerOfframpPin,
  originChainId: number,
): string {
  if (typeof served !== "object" || served === null) refuse(`${primaryType} is missing.`);
  if (served.primaryType !== primaryType) {
    refuse(`Expected a ${primaryType}, got ${JSON.stringify(served.primaryType)}.`);
  }
  const fields = PEER_OFFRAMP_TYPES[primaryType];
  assertPinnedTypes(served.types, { [primaryType]: fields }, PEER_OFFRAMP_DOMAIN_TYPE, primaryType);
  const domain = served.domain ?? {};
  if (Object.keys(domain).sort().join(",") !== "chainId,name,salt,version") {
    refuse("The domain has unexpected fields.");
  }
  if (domain.name !== PEER_OFFRAMP_DOMAIN_NAME || domain.version !== PEER_OFFRAMP_DOMAIN_VERSION) {
    refuse("The domain is not Xochi Peer Offramp v1.");
  }
  if (!sameNumeric(domain.chainId, originChainId)) refuse("The domain is for another chain.");
  if (!sameHex(domain.salt, pin.salt)) refuse("The domain is for another deployment.");
  const message = served.message ?? {};
  const extra = Object.keys(message).filter((k) => !fields.some((f) => f.name === k));
  if (extra.length > 0) refuse(`${primaryType} carries unknown fields: ${extra.join(", ")}.`);
  try {
    return ethers.TypedDataEncoder.hash(
      pinnedDomain(pin, originChainId),
      mutableTypes({ [primaryType]: fields }),
      message,
    ).toLowerCase();
  } catch (e) {
    return refuse(`${primaryType} does not encode: ${e instanceof Error ? e.message : String(e)}.`);
  }
}

// ---------------------------------------------------------------------------
// PrepareCashout: the proof that opens a prepare
// ---------------------------------------------------------------------------

export interface PrepareCashoutRequest {
  originChainId: number;
  stealthAddress: string;
  originToken: string;
  originAmount: bigint | string;
  rail: string;
  currency: string;
  minRate: bigint | string;
  refundMetaAddress: string;
  /** `payee_setup.account`, exactly as sent. */
  payeeAccount: string;
}

/** The `PrepareCashout` typed data for a request, nonce and expiry. */
export function prepareCashoutTypedData(
  request: PrepareCashoutRequest,
  params: { pin: PeerOfframpPin; nonce: string; expiresAt: number },
): CashoutTypedData {
  if (!BYTES32.test(params.nonce)) throw new Error("nonce must be a random bytes32");
  return {
    domain: {
      name: PEER_OFFRAMP_DOMAIN_NAME,
      version: PEER_OFFRAMP_DOMAIN_VERSION,
      chainId: String(request.originChainId),
      salt: params.pin.salt.toLowerCase(),
    },
    types: mutableTypes({
      EIP712Domain: PEER_OFFRAMP_DOMAIN_TYPE,
      PrepareCashout: PEER_OFFRAMP_TYPES.PrepareCashout,
    }),
    primaryType: "PrepareCashout",
    message: {
      stealthAddress: request.stealthAddress.toLowerCase(),
      originToken: request.originToken.toLowerCase(),
      originAmount: String(request.originAmount),
      rail: request.rail,
      currency: request.currency,
      minRate: String(request.minRate),
      refundMetaAddressHash: computeRefundMetaAddressHash(request.refundMetaAddress),
      payeeSetupHash: computePayeeSetupHash(request.payeeAccount),
      nonce: params.nonce.toLowerCase(),
      expiresAt: String(params.expiresAt),
    },
  };
}

/** `prepare_proof`: `{nonce, expires_at, signature}`, signed by P'. */
export interface PrepareCashoutProof {
  nonce: string;
  expires_at: string;
  signature: string;
}

/**
 * Signs `PrepareCashout` with the stealth key. `expiresAt` must be after `nowSec` and at most
 * {@link MAX_PREPARE_PROOF_LIFETIME_SECONDS} ahead; `nonce` is a fresh random bytes32.
 */
export function signPrepareCashout(
  request: PrepareCashoutRequest,
  params: { pin: PeerOfframpPin; nonce: string; expiresAt: number; nowSec: number },
  stealthPrivHex: string,
): PrepareCashoutProof {
  if (
    params.expiresAt <= params.nowSec ||
    params.expiresAt > params.nowSec + MAX_PREPARE_PROOF_LIFETIME_SECONDS
  ) {
    throw new Error(`prepare proof must expire within ${MAX_PREPARE_PROOF_LIFETIME_SECONDS}s`);
  }
  const typed = prepareCashoutTypedData(request, params);
  const digest = pinnedDigest(typed, "PrepareCashout", params.pin, request.originChainId);
  return {
    nonce: params.nonce.toLowerCase(),
    expires_at: String(params.expiresAt),
    signature: signCashoutDigest(digest, stealthPrivHex),
  };
}

// ---------------------------------------------------------------------------
// CashoutQuote
// ---------------------------------------------------------------------------

function parseQuoteMessage(message: Record<string, unknown>): CashoutQuote {
  const b32 = (k: string) => {
    const v = message[k];
    if (typeof v !== "string" || !BYTES32.test(v)) refuse(`quote.${k} is not bytes32.`);
    return (v as string).toLowerCase();
  };
  const addr = (k: string) => {
    const v = message[k];
    if (typeof v !== "string" || !ADDRESS.test(v)) refuse(`quote.${k} is not an address.`);
    return (v as string).toLowerCase();
  };
  const str = (k: string) => {
    const v = message[k];
    if (typeof v !== "string" || v.length === 0) refuse(`quote.${k} is not a string.`);
    return v as string;
  };
  const buckets = message.buckets;
  if (!Array.isArray(buckets) || buckets.length === 0) refuse("quote.buckets is empty.");
  return {
    quoteId: b32("quoteId"),
    orderId: b32("orderId"),
    stealthAddress: addr("stealthAddress"),
    originToken: addr("originToken"),
    originAmount: uintOf(message.originAmount, "quote.originAmount"),
    permit2: addr("permit2"),
    spender: addr("spender"),
    originRecipient: addr("originRecipient"),
    permitNonce: uintOf(message.permitNonce, "quote.permitNonce"),
    destinationChainId: uintOf(message.destinationChainId, "quote.destinationChainId"),
    destinationToken: addr("destinationToken"),
    maker: addr("maker"),
    baseAmount: uintOf(message.baseAmount, "quote.baseAmount"),
    fee: uintOf(message.fee, "quote.fee"),
    remainder: uintOf(message.remainder, "quote.remainder"),
    buckets: (buckets as unknown[]).map((b, i) => uintOf(b, `quote.buckets[${i}]`)),
    payeeHash: b32("payeeHash"),
    payeeSetupHash: b32("payeeSetupHash"),
    rail: str("rail"),
    currency: str("currency"),
    minRate: uintOf(message.minRate, "quote.minRate"),
    refundMetaAddressHash: b32("refundMetaAddressHash"),
    expiresAt: uintOf(message.expiresAt, "quote.expiresAt"),
  };
}

export interface VerifyCashoutQuoteParams {
  quote: CashoutTypedData;
  quoteHash: string;
  quoteSignature: string;
  pin: PeerOfframpPin;
  expected: Omit<CashoutExpectation, "signerAddress">;
  nowSec: number;
}

/**
 * The served `CashoutQuote`: rehashed under the pinned domain, recovered to a pinned quote
 * signer, and every term held to the pin and the request. In order: the digest, the
 * signature, the IDs' shape, the funded account and amount, the origin token, Permit2,
 * spender and recipient, the destination, the maker, the buckets and amounts, rail, currency
 * and rate floor, the payee setup and refund commitments, then the expiry.
 *
 * `payeeHash` (Peer's, resolved by Riddler server-side) cannot be recomputed here; what binds
 * the payee is `payeeSetupHash`, held to `keccak256(utf8(account))` of the account sent.
 */
export function verifyCashoutQuote(
  params: VerifyCashoutQuoteParams,
): CashoutCheck<{ quote: CashoutQuote; quoteHash: string }> {
  return run(() => {
    const { pin, expected } = params;
    const origin = expected.originChainId;
    const digest = pinnedDigest(params.quote, "CashoutQuote", pin, origin);
    if (digest !== String(params.quoteHash).toLowerCase()) {
      refuse("quote_hash is not the hash of the served quote.");
    }
    let signer = "";
    try {
      signer = ethers.recoverAddress(digest, params.quoteSignature);
    } catch {
      refuse("quote_signature does not recover.");
    }
    if (!inList(pin.quoteSigners, signer)) refuse("The quote is not signed by a pinned signer.");

    const q = parseQuoteMessage(params.quote.message);
    if (!sameAddressish(q.stealthAddress, expected.stealthAddress)) {
      refuse("The quote spends from another account.");
    }
    if (q.originAmount !== BigInt(expected.originAmount))
      refuse("The quote is for another amount.");
    const token = pin.originTokens[origin];
    if (!token || !sameAddressish(q.originToken, token)) refuse("The quote spends another token.");
    if (!sameAddressish(q.permit2, pin.permit2)) refuse("The quote names another Permit2.");
    if (!inList(pin.spenders[origin], q.spender)) refuse("The quote names an unpinned spender.");
    if (!inList(pin.originRecipients[origin], q.originRecipient)) {
      refuse("The quote pulls to an unpinned recipient.");
    }
    if (q.destinationChainId !== BigInt(PEER_OFFRAMP_DESTINATION_CHAIN_ID)) {
      refuse("The quote deposits on a chain other than Base.");
    }
    if (!sameAddressish(q.destinationToken, pin.destinationToken)) {
      refuse("The quote deposits another token.");
    }
    if (!inList(pin.makers, q.maker)) refuse("The quote names an unpinned maker.");
    for (let i = 1; i < q.buckets.length; i++) {
      if (q.buckets[i]! < q.buckets[i - 1]!) refuse("quote.buckets is not ascending.");
    }
    if (q.buckets.some((b) => b === 0n)) refuse("quote.buckets holds an empty bucket.");
    const listed = q.buckets.reduce((sum, b) => sum + b, 0n);
    if (q.fee + q.remainder + listed !== q.baseAmount) {
      refuse("baseAmount is not fee + remainder + the buckets.");
    }
    // What reaches Base cannot exceed what the pull takes, and the fee is capped client-side:
    // a bad or compromised quote signer must not be able to take most of the payout.
    if (q.baseAmount > q.originAmount) refuse("baseAmount is more than the amount pulled.");
    if (q.fee > q.originAmount) refuse("The fee is more than the amount pulled.");
    if (q.fee * 10_000n > q.originAmount * BigInt(MAX_CASHOUT_FEE_BPS)) {
      refuse(`The fee is more than ${MAX_CASHOUT_FEE_BPS / 100}% of the amount.`);
    }
    if (q.rail !== expected.rail) refuse("The quote is for another rail.");
    if (q.currency !== expected.currency) refuse("The quote is for another currency.");
    if (q.minRate !== BigInt(expected.minRate)) refuse("The quote has another rate floor.");
    if (q.payeeSetupHash !== computePayeeSetupHash(expected.payeeAccount)) {
      refuse("The quote pays out to another account.");
    }
    if (q.refundMetaAddressHash !== computeRefundMetaAddressHash(expected.refundMetaAddress)) {
      refuse("Unsold funds would not come back to this Stealth meta-address.");
    }
    if (BigInt(params.nowSec) > q.expiresAt) refuse("The quote has expired.");
    if (q.expiresAt > BigInt(params.nowSec + MAX_AHEAD_SECONDS)) {
      refuse("The quote lives longer than this client accepts.");
    }
    return { quote: q, quoteHash: digest };
  });
}

// ---------------------------------------------------------------------------
// ExecuteCashout / CancelCashout
// ---------------------------------------------------------------------------

export interface VerifyCashoutChallengeParams {
  pin: PeerOfframpPin;
  originChainId: number;
  quote: Pick<CashoutQuote, "orderId" | "expiresAt">;
  quoteHash: string;
  /** Required for `ExecuteCashout`: the verified Permit2 digest. */
  permitDigest?: string;
  nowSec: number;
}

/**
 * An `ExecuteCashout` or `CancelCashout` challenge, held to the verified quote: the pinned
 * type and domain, the order, the quote hash, the permit digest (execute), and an expiry that
 * has not passed (an execute's is also no later than the quote's). Returns the digest the
 * stealth key signs. Run it again on each renewed `cancel_challenge` a status read returns: a
 * renewed cancel may outlive the quote.
 */
export function verifyCashoutChallenge(
  primaryType: "ExecuteCashout" | "CancelCashout",
  challenge: CashoutTypedData,
  params: VerifyCashoutChallengeParams,
): CashoutCheck<{ digest: string; expiresAt: bigint }> {
  return run(() => {
    const digest = pinnedDigest(challenge, primaryType, params.pin, params.originChainId);
    const m = challenge.message;
    if (!sameHex(m.orderId, params.quote.orderId)) refuse(`${primaryType} is for another order.`);
    if (!sameHex(m.quoteHash, params.quoteHash)) refuse(`${primaryType} is for another quote.`);
    if (
      primaryType === "ExecuteCashout" &&
      (!params.permitDigest || !sameHex(m.permitDigest, params.permitDigest))
    ) {
      refuse("ExecuteCashout names another Permit2 pull.");
    }
    const expiresAt = uintOf(m.expiresAt, `${primaryType}.expiresAt`);
    if (BigInt(params.nowSec) > expiresAt) refuse(`${primaryType} has expired.`);
    if (primaryType === "ExecuteCashout" && expiresAt > params.quote.expiresAt) {
      refuse("ExecuteCashout outlives the quote.");
    }
    // A renewed cancel may outlive the quote, but not by more than one quote lifetime from
    // now: a never-expiring cancel signature could be replayed at will.
    if (expiresAt > BigInt(params.nowSec + MAX_AHEAD_SECONDS)) {
      refuse(`${primaryType} lives longer than this client accepts.`);
    }
    return { digest, expiresAt };
  });
}

/**
 * A received Xochi Peer Offramp authorization (`PrepareCashout`, `ExecuteCashout` or
 * `CancelCashout`): the pinned type, domain and expiry, then recovery to `expectedSigner`
 * (P'). What a verifier (the Worker, a test) runs on a signature it was handed.
 */
export function verifyCashoutAuthorization(
  primaryType: "PrepareCashout" | "ExecuteCashout" | "CancelCashout",
  challenge: CashoutTypedData,
  signature: string,
  params: { pin: PeerOfframpPin; originChainId: number; expectedSigner: string; nowSec: number },
): CashoutCheck<{ digest: string }> {
  return run(() => {
    const digest = pinnedDigest(challenge, primaryType, params.pin, params.originChainId);
    const expiresAt = uintOf(challenge.message.expiresAt, `${primaryType}.expiresAt`);
    if (BigInt(params.nowSec) > expiresAt) refuse(`${primaryType} has expired.`);
    let signer = "";
    try {
      signer = ethers.recoverAddress(digest, signature);
    } catch {
      refuse("The signature does not recover.");
    }
    if (!sameAddressish(signer, params.expectedSigner)) refuse("Signed by another key.");
    return { digest };
  });
}

// ---------------------------------------------------------------------------
// Permit2 origin pull (OriginPullWitnessV2, pullV2)
// ---------------------------------------------------------------------------

/**
 * `permit2.typed_data` and `permit2.pull_plan`, each held to the verified quote and to each
 * other: the Permit2 domain (`verifyingContract` = the quote's Permit2, the origin chain), the
 * pinned witness types, the token, exact amount, spender, nonce, a deadline that has not
 * passed and is no later than the quote's, the witness order and recipient, the plan's owner
 * (the funded account) and the `pullV2` selector. Returns the Permit2 digest P' signs.
 */
export function verifyOriginPullV2(
  permit2: PreparedCashout["permit2"],
  params: { quote: CashoutQuote; originChainId: number; nowSec: number },
): CashoutCheck<{ permitDigest: string; deadline: bigint }> {
  return run(() => {
    const { quote, originChainId } = params;
    if (!permit2 || typeof permit2 !== "object") refuse("The Permit2 pull is missing.");
    const typed = permit2.typed_data;
    const plan = permit2.pull_plan;
    if (!typed || typeof typed !== "object" || !plan || typeof plan !== "object") {
      refuse("The Permit2 pull is incomplete.");
    }
    if (typed.primaryType !== "PermitWitnessTransferFrom") refuse("It is not a witness pull.");
    assertPinnedTypes(typed.types, ORIGIN_PULL_V2_TYPES, PERMIT2_DOMAIN_TYPE, "The Permit2 pull");
    const domain = typed.domain ?? {};
    if (Object.keys(domain).sort().join(",") !== "chainId,name,verifyingContract") {
      refuse("The Permit2 domain has unexpected fields.");
    }
    if (domain.name !== "Permit2") refuse("The Permit2 domain is not Permit2.");
    if (!sameNumeric(domain.chainId, originChainId))
      refuse("The Permit2 pull is for another chain.");
    if (!sameAddressish(String(domain.verifyingContract), quote.permit2)) {
      refuse("The Permit2 pull names another Permit2.");
    }

    const m = typed.message as {
      permitted?: { token?: unknown; amount?: unknown };
      spender?: unknown;
      nonce?: unknown;
      deadline?: unknown;
      witness?: { orderId?: unknown; recipient?: unknown };
    };
    if (!m?.permitted || !m.witness) refuse("The Permit2 message is incomplete.");
    if (!sameAddressish(String(m.permitted!.token), quote.originToken)) {
      refuse("The pull takes another token.");
    }
    if (uintOf(m.permitted!.amount, "permit2.amount") !== quote.originAmount) {
      refuse("The pull takes another amount.");
    }
    if (!sameAddressish(String(m.spender), quote.spender))
      refuse("The pull names another spender.");
    if (uintOf(m.nonce, "permit2.nonce") !== quote.permitNonce)
      refuse("The pull has another nonce.");
    const deadline = uintOf(m.deadline, "permit2.deadline");
    if (BigInt(params.nowSec) > deadline) refuse("The pull has expired.");
    if (deadline > quote.expiresAt) refuse("The pull outlives the quote.");
    if (!sameHex(m.witness!.orderId, quote.orderId)) refuse("The pull is for another order.");
    if (!sameAddressish(String(m.witness!.recipient), quote.originRecipient)) {
      refuse("The pull pays another recipient.");
    }

    if (!sameNumeric(plan.chain_id, originChainId)) refuse("The pull plan is for another chain.");
    if (!sameAddressish(String(plan.owner), quote.stealthAddress)) {
      refuse("The pull plan spends from another account.");
    }
    if (!sameAddressish(String(plan.permit2), quote.permit2))
      refuse("The pull plan names another Permit2.");
    if (!sameAddressish(String(plan.spender), quote.spender))
      refuse("The pull plan names another spender.");
    if (!sameAddressish(String(plan.token), quote.originToken))
      refuse("The pull plan takes another token.");
    if (uintOf(plan.amount, "pull_plan.amount") !== quote.originAmount) {
      refuse("The pull plan takes another amount.");
    }
    if (uintOf(plan.nonce, "pull_plan.nonce") !== quote.permitNonce) {
      refuse("The pull plan has another nonce.");
    }
    if (uintOf(plan.deadline, "pull_plan.deadline") !== deadline) {
      refuse("The pull plan has another deadline.");
    }
    if (String(plan.selector).toLowerCase() !== ORIGIN_PULL_V2_SELECTOR) {
      refuse("The pull plan calls another function.");
    }
    if (!plan.witness || !sameHex(plan.witness.order_id, quote.orderId)) {
      refuse("The pull plan is for another order.");
    }
    if (!sameAddressish(String(plan.witness.recipient), quote.originRecipient)) {
      refuse("The pull plan pays another recipient.");
    }

    let permitDigest = "";
    try {
      permitDigest = ethers.TypedDataEncoder.hash(
        { name: "Permit2", chainId: originChainId, verifyingContract: quote.permit2 },
        mutableTypes(ORIGIN_PULL_V2_TYPES),
        {
          permitted: { token: quote.originToken, amount: quote.originAmount },
          spender: quote.spender,
          nonce: quote.permitNonce,
          deadline,
          witness: { orderId: quote.orderId, recipient: quote.originRecipient },
        },
      ).toLowerCase();
    } catch (e) {
      refuse(`The Permit2 pull does not encode: ${e instanceof Error ? e.message : String(e)}.`);
    }
    return { permitDigest, deadline };
  });
}

/**
 * `pullV2(owner, ((token, amount), nonce, deadline), orderId, recipient, signature)` calldata,
 * from a verified quote: what the versioned pull proxy executes. For interop tests and
 * simulation; the client never broadcasts it.
 */
export function encodeOriginPullV2Call(
  quote: CashoutQuote,
  params: { owner: string; deadline: bigint; signature: string },
): string {
  return ethers.concat([
    ORIGIN_PULL_V2_SELECTOR,
    coder.encode(
      ["address", "tuple(tuple(address,uint256),uint256,uint256)", "bytes32", "address", "bytes"],
      [
        params.owner,
        [[quote.originToken, quote.originAmount], quote.permitNonce, params.deadline],
        quote.orderId,
        quote.originRecipient,
        params.signature,
      ],
    ),
  ]);
}

// ---------------------------------------------------------------------------
// approve_permit2
// ---------------------------------------------------------------------------

export interface VerifiedCashoutApprove {
  userOpHash: string;
  /** The EIP-7702 authorization, built from checked fields; null when no delegation is needed. */
  authorization: Eip7702AuthorizationRequest | null;
  /** Its digest, recomputed: what `authorization_signature` signs. */
  authorizationDigest: string | null;
}

/**
 * The sponsored `approve_permit2` op: `action` and `kind`, the pinned v0.8 EntryPoint, the
 * origin chain, the recomputed hash, `sender` == the funded account, the account rule for its
 * kind, a paymaster, and `callData` == `execute(originToken, 0, approve(permit2, originAmount))`.
 *
 * `eip7702`: the funded account is P' and the initCode follows the EIP-7702 rule (a trusted
 * delegate on the origin chain), and the served `authorization` ({chainId, address, nonce,
 * digest}) is present exactly when the op delegates, equals its tuple, and carries its digest.
 * `simple_account`:
 * any initCode is `createAccount(P', salt)` on the announced factory, with no authorization.
 */
export function verifyCashoutApprove(
  approve: PreparedCashoutApprove,
  params: {
    quote: CashoutQuote;
    originChainId: number;
    account: CashoutAccount;
    signerAddress: string;
  },
): CashoutCheck<VerifiedCashoutApprove> {
  return run(() => {
    const { quote, originChainId, account } = params;
    if (!approve || typeof approve !== "object") refuse("The approve operation is missing.");
    if (approve.action !== "approve_permit2") refuse("The operation is not approve_permit2.");
    if (approve.kind !== account.kind) refuse("The operation is for another account kind.");
    const op = approve.userOperation;
    if (!op || typeof op !== "object") refuse("The approve operation is missing.");
    if (String(approve.entryPoint).toLowerCase() !== ENTRYPOINT_V08_ADDRESS) {
      refuse("The approve operation names another EntryPoint.");
    }
    if (!sameNumeric(approve.chainId, originChainId)) {
      refuse("The approve operation is for another chain.");
    }
    const recomputed = computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, originChainId).toLowerCase();
    if (!sameHex(approve.userOpHash, recomputed)) {
      refuse("userOpHash is not the hash of the served approve operation.");
    }
    if (!sameAddressish(String(op.sender ?? ""), quote.stealthAddress)) {
      refuse("The approve operation spends from another account.");
    }

    let authorization: Eip7702AuthorizationRequest | null = null;
    let authorizationDigest: string | null = null;
    if (account.kind === "eip7702") {
      if (!sameAddressish(quote.stealthAddress, params.signerAddress)) {
        refuse("An eip7702 account is P' itself.");
      }
      const initCode = checkEip7702InitCode(op, account.trustedDelegates, originChainId);
      if (!initCode.ok) refuse("The approve operation names unexpected account code.");
      authorization = initCode.ok ? initCode.authorization : null;
      const served = approve.authorization;
      if (authorization === null) {
        if (served !== undefined && served !== null) {
          refuse("The approve operation carries an unexpected authorization.");
        }
      } else {
        const s = (served ?? null) as Record<string, unknown> | null;
        if (
          s === null ||
          typeof s !== "object" ||
          !sameAddressish(String(s.address), authorization.address) ||
          !sameNumeric(s.chainId, authorization.chainId) ||
          !sameNumeric(s.nonce, authorization.nonce)
        ) {
          refuse("The served authorization is not the operation's.");
        }
        authorizationDigest = computeEip7702AuthorizationHash(authorization).toLowerCase();
        if (!sameHex(s!.digest, authorizationDigest)) {
          refuse("The served authorization digest is not the authorization's.");
        }
      }
    } else {
      if (op.eip7702Auth !== undefined && op.eip7702Auth !== null) {
        refuse("The approve operation carries an unexpected authorization.");
      }
      if (approve.authorization !== undefined && approve.authorization !== null) {
        refuse("The approve operation carries an unexpected authorization.");
      }
      if (op.factory !== undefined && op.factory !== null) {
        if (!sameAddressish(String(op.factory), account.factory)) {
          refuse("The approve operation names an unexpected account factory.");
        }
        const deployment = decodeCreateAccountCall(op.factoryData);
        if (!sameAddressish(deployment.owner, params.signerAddress)) {
          refuse("The approve operation would hand the account to another owner.");
        }
        if (deployment.salt !== account.salt)
          refuse("The approve operation is for another payment.");
      }
    }

    if (
      op.paymaster === undefined ||
      op.paymaster === null ||
      /^0x0{40}$/i.test(String(op.paymaster))
    ) {
      refuse("The approve operation is not sponsored.");
    }
    const call = decodeErc20ApproveExecute(op.callData);
    if (!sameAddressish(call.token, quote.originToken)) refuse("It approves another token.");
    if (call.value !== 0n) refuse("It also sends native value.");
    if (!sameAddressish(call.spender, quote.permit2))
      refuse("It approves a spender other than Permit2.");
    if (call.amount !== quote.originAmount) refuse("It approves another amount.");
    return { userOpHash: recomputed, authorization, authorizationDigest };
  });
}

// ---------------------------------------------------------------------------
// The whole prepare response
// ---------------------------------------------------------------------------

export interface VerifyPreparedCashoutParams {
  pin: PeerOfframpPin;
  expected: CashoutExpectation;
  account: CashoutAccount;
  nowSec: number;
}

export interface VerifiedCashout {
  quote: CashoutQuote;
  quoteHash: string;
  permitDigest: string;
  permitDeadline: bigint;
  executeDigest: string;
  executeExpiresAt: bigint;
  cancelDigest: string;
  approve: VerifiedCashoutApprove | null;
  /** address(P'): the only key {@link signVerifiedCashout} signs with. */
  signerAddress: string;
}

/**
 * The whole prepare response, before the stealth key signs anything: the settlement type, the
 * quote ({@link verifyCashoutQuote}), the IDs it binds, the Permit2 pull
 * ({@link verifyOriginPullV2}), the approve op ({@link verifyCashoutApprove}), and both
 * challenges ({@link verifyCashoutChallenge}). Fails closed on the first refusal.
 */
export function verifyPreparedCashout(
  prepared: PreparedCashout,
  params: VerifyPreparedCashoutParams,
): CashoutCheck<VerifiedCashout> {
  const origin = params.expected.originChainId;
  const head = run(() => {
    if (!prepared || prepared.settlement_type !== PEER_OFFRAMP_SETTLEMENT_TYPE) {
      refuse("This is not a peer_offramp quote.");
    }
    if (
      params.account.kind === "eip7702" &&
      !sameAddressish(params.expected.stealthAddress, params.expected.signerAddress)
    ) {
      refuse("An eip7702 account is P' itself.");
    }
  });
  if (!head.ok) return head;
  const quoted = verifyCashoutQuote({
    quote: prepared.quote,
    quoteHash: prepared.quote_hash,
    quoteSignature: prepared.quote_signature,
    pin: params.pin,
    expected: params.expected,
    nowSec: params.nowSec,
  });
  if (!quoted.ok) return quoted;
  const { quote, quoteHash } = quoted.value;
  const ids = run(() => {
    if (!sameHex(prepared.quote_id, quote.quoteId)) refuse("quote_id is not the quote's.");
    if (!sameHex(prepared.order_id, quote.orderId)) refuse("order_id is not the quote's.");
  });
  if (!ids.ok) return ids;

  const pull = verifyOriginPullV2(prepared.permit2, {
    quote,
    originChainId: origin,
    nowSec: params.nowSec,
  });
  if (!pull.ok) return pull;

  let approve: VerifiedCashoutApprove | null = null;
  if (prepared.approve !== null && prepared.approve !== undefined) {
    const checked = verifyCashoutApprove(prepared.approve, {
      quote,
      originChainId: origin,
      account: params.account,
      signerAddress: params.expected.signerAddress,
    });
    if (!checked.ok) return checked;
    approve = checked.value;
  }

  const challenge = {
    pin: params.pin,
    originChainId: origin,
    quote,
    quoteHash,
    permitDigest: pull.value.permitDigest,
    nowSec: params.nowSec,
  };
  const execute = verifyCashoutChallenge("ExecuteCashout", prepared.execute_challenge, challenge);
  if (!execute.ok) return execute;
  const cancel = verifyCashoutChallenge("CancelCashout", prepared.cancel_challenge, challenge);
  if (!cancel.ok) return cancel;

  return {
    ok: true,
    value: {
      quote,
      quoteHash,
      permitDigest: pull.value.permitDigest,
      permitDeadline: pull.value.deadline,
      executeDigest: execute.value.digest,
      executeExpiresAt: execute.value.expiresAt,
      cancelDigest: cancel.value.digest,
      approve,
      signerAddress: params.expected.signerAddress.toLowerCase(),
    },
  };
}

// ---------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------

/** Raw ECDSA over a 32-byte digest, low-s, `r ++ s ++ v` with v in {27, 28}. */
export function signCashoutDigest(digest: string, stealthPrivHex: string): string {
  if (!BYTES32.test(digest)) throw new Error("digest must be 32 bytes");
  const key = assertValidPrivateKey(stealthPrivHex, "stealthPrivHex");
  return new ethers.SigningKey(key).sign(digest).serialized;
}

/** The submit `approve` body: `{user_op_hash, signature, authorization_signature?}`. */
export interface SignedCashoutApprove {
  user_op_hash: string;
  signature: string;
  /** 65-byte `r||s||v` over the authorization digest, when a delegation is needed. */
  authorization_signature?: string;
}

export interface SignedCashout {
  executeSignature: string;
  permit2Signature: string;
  approve: SignedCashoutApprove | null;
}

function assertSigner(verifiedSigner: string, key: string): void {
  if (!sameAddressish(new ethers.Wallet(key).address, verifiedSigner)) {
    throw new Error("This key is not the Stealth key this cash-out was checked against.");
  }
}

/**
 * Signs a {@link verifyPreparedCashout} result with P': the approve op and its authorization
 * (when served), the Permit2 pull and `ExecuteCashout`. Refuses any other key, and refuses once
 * the quote, the execute challenge or the Permit2 deadline has passed at `nowSec`: a review
 * screen left open must not sign what is already expired.
 */
export function signVerifiedCashout(
  verified: VerifiedCashout,
  stealthPrivHex: string,
  nowSec: number,
): SignedCashout {
  const key = assertValidPrivateKey(stealthPrivHex, "stealthPrivHex");
  assertSigner(verified.signerAddress, key);
  const now = BigInt(nowSec);
  if (
    now > verified.quote.expiresAt ||
    now > verified.executeExpiresAt ||
    now > verified.permitDeadline
  ) {
    throw new Error("The quote has expired. Get a new one.");
  }
  const approve: SignedCashoutApprove | null = verified.approve
    ? {
        user_op_hash: verified.approve.userOpHash,
        signature: signUserOpHash(verified.approve.userOpHash, key),
        ...(verified.approve.authorizationDigest
          ? {
              authorization_signature: signCashoutDigest(verified.approve.authorizationDigest, key),
            }
          : {}),
      }
    : null;
  return {
    executeSignature: signCashoutDigest(verified.executeDigest, key),
    permit2Signature: signCashoutDigest(verified.permitDigest, key),
    approve,
  };
}

/** Signs a verified `CancelCashout` digest with P'. Refuses any other key. */
export function signCashoutCancel(
  cancelDigest: string,
  signerAddress: string,
  stealthPrivHex: string,
): string {
  const key = assertValidPrivateKey(stealthPrivHex, "stealthPrivHex");
  assertSigner(signerAddress, key);
  return signCashoutDigest(cancelDigest, key);
}
