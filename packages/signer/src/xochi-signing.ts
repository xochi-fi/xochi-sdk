import { assertLongTailFirmQuote, type LongTailQuoteOptions } from "./long-tail";
import { ethers } from "ethers";
import { debugEnabled } from "./debug";
import { assertValidPrivateKey } from "./private-key.js";
import { ERC3009_TYPES, PERMIT2_TYPES } from "./signing";
import type { Eip712Signable, Eip712TypeField } from "./types";

const DEBUG = debugEnabled();
function debug(...args: unknown[]): void {
  if (DEBUG) console.log(...args);
}

// Must stay byte-for-byte aligned with Riddler.Integrations.Xochi.EIP712.type_definitions/0
// (domain version "3"): `recipient` is a string, fromToken/toToken are `string` rather
// than `address` so a cross-VM (base58) token survives EIP-712 encoding, and there is
// no `nonce` in the signed struct -- per-wallet replay is enforced by intent_id
// atomicity server-side. The live flow signs the server-returned quote.eip712 (which
// carries the deployment-scoped domain + salt); this constant is the server-parity
// reference used by the conformance generator.
export const XOCHI_TYPES: Record<string, Eip712TypeField[]> = {
  XochiIntent: [
    { name: "intentId", type: "string" },
    { name: "quoteId", type: "string" },
    { name: "wallet", type: "address" },
    { name: "recipient", type: "string" },
    { name: "fromChainId", type: "uint256" },
    { name: "toChainId", type: "uint256" },
    { name: "fromToken", type: "string" },
    { name: "toToken", type: "string" },
    { name: "fromAmount", type: "uint256" },
    { name: "toAmount", type: "uint256" },
    { name: "settlementPreference", type: "string" },
    { name: "deadline", type: "uint256" },
  ],
};

/** A complete EIP-712 message schema: every type the struct references, keyed by name. */
export type Eip712Schema = Record<string, Eip712TypeField[]>;

/**
 * The two origin-pull authorizations a quote can legitimately ask for. Anything
 * else presented as a `pull_authorization` is not a pull authorization.
 */
export const PULL_AUTHORIZATION_SCHEMAS: Eip712Schema[] = [
  { ReceiveWithAuthorization: ERC3009_TYPES.ReceiveWithAuthorization! },
  {
    PermitWitnessTransferFrom: PERMIT2_TYPES.PermitWitnessTransferFrom!,
    TokenPermissions: PERMIT2_TYPES.TokenPermissions!,
    OriginPullWitness: PERMIT2_TYPES.OriginPullWitness!,
  },
];

function sameFieldList(a: Eip712TypeField[], b: Eip712TypeField[]): boolean {
  return a.length === b.length && a.every((f, i) => f.name === b[i]!.name && f.type === b[i]!.type);
}

function matchesSchema(messageTypes: Eip712Schema, schema: Eip712Schema): boolean {
  const got = Object.keys(messageTypes).sort();
  const want = Object.keys(schema).sort();
  if (got.length !== want.length || got.some((k, i) => k !== want[i])) return false;
  return want.every((k) => sameFieldList(messageTypes[k]!, schema[k]!));
}

/** Renders a types map as `Type(field: type, ...)` for error messages. */
function describeSchema(schema: Eip712Schema): string {
  return Object.keys(schema)
    .sort()
    .map((k) => `${k}(${schema[k]!.map((f) => `${f.name}: ${f.type}`).join(", ")})`)
    .join(" ");
}

/**
 * Refuses to sign a struct whose shape is not one this SDK recognises.
 *
 * Without this, a `signable` sourced from an HTTP response is an unconstrained
 * signing oracle: the caller's key signs whatever type list the server sends,
 * including a token approval or a permit for an unrelated contract, bounded only
 * by what that key can authorise anywhere on any chain.
 *
 * The check is exact -- same type names, same fields, same order -- and it never
 * mutates. `signable` reaches `signTypedData` byte-identical either way, which is
 * the invariant `types.ts` protects; validating and transforming are different
 * things and only the second one can change a digest.
 */
export function assertKnownSchema(
  messageTypes: Eip712Schema,
  allowed: Eip712Schema[],
  label: string,
): void {
  if (Object.keys(messageTypes).length === 0) {
    throw new Error(`${label}: signable has no message type (only EIP712Domain)`);
  }
  if (allowed.some((schema) => matchesSchema(messageTypes, schema))) return;

  throw new Error(
    `${label}: refusing to sign an unrecognised EIP-712 schema.\n` +
      `  got:      ${describeSchema(messageTypes)}\n` +
      allowed.map((s) => `  expected: ${describeSchema(s)}`).join("\n") +
      "\nA server-supplied signable that does not match a pinned schema is not a " +
      "protocol upgrade to sign through -- it is the shape of a signing-oracle attack. " +
      "If the wire format genuinely changed, update the pinned schema in lockstep with the server.",
  );
}

// Sign an EIP-712 struct served by the quote (domain, types, message). ethers
// derives the domain hash from `domain`, so the types map passed to signTypedData
// must omit EIP712Domain; the remaining types describe the message and ethers
// infers the primary type. `allowedSchemas` pins which shapes are acceptable --
// see assertKnownSchema for why signing an arbitrary server-supplied schema is
// not a thing this SDK does.
async function signStruct(
  signable: Eip712Signable,
  privateKeyHex: string,
  allowedSchemas: Eip712Schema[],
  label: string,
): Promise<string> {
  const privateKey = assertValidPrivateKey(privateKeyHex, "privateKeyHex");
  const wallet = new ethers.Wallet(privateKey);

  const { EIP712Domain: _EIP712Domain, ...messageTypes } = (signable && signable.types) || {};

  assertKnownSchema(messageTypes, allowedSchemas, label);

  if (DEBUG) {
    debug("   Domain:", JSON.stringify(signable.domain));
    debug("   Message:", JSON.stringify(signable.message));
    try {
      const digest = ethers.TypedDataEncoder.hash(signable.domain, messageTypes, signable.message);
      debug(`   EIP-712 digest: ${digest}`);
    } catch (e) {
      debug(`   Could not compute digest: ${(e as Error).message}`);
    }
  }

  const signature = await wallet.signTypedData(signable.domain, messageTypes, signable.message);
  debug(`   Signature: ${signature.substring(0, 20)}...`);
  return signature;
}

/**
 * A firm long-tail quote as served (wire spelling) and the caller's pins: the signers run
 * `assertLongTailFirmQuote` over it (seller, SPEC §2.3 terms, proceeds allowlist and the
 * `atomic_sale` orderId) before signing either struct.
 */
export interface LongTailSigningContext extends LongTailQuoteOptions {
  quote: Record<string, any> & { eip712: Eip712Signable; pull_authorization: Eip712Signable };
}

export interface SignXochiIntentOptions {
  longTail?: LongTailSigningContext;
  /**
   * Schemas this call will sign. Defaults to the server-parity `XOCHI_TYPES`.
   *
   * Pass an explicit list when signing a deliberately different XochiIntent
   * dialect -- the ACP buyer-auth (Riddler's harness) signs `XOCHI_ACP_TYPES`,
   * which has a `nonce`, no `recipient`, and `address`-typed tokens. The two
   * lists stay separate on purpose; this option is how a caller declares which
   * one it means rather than the signer accepting both from anyone.
   */
  allowedTypes?: Eip712Schema[];
}

/**
 * Signs a XochiIntent.
 *
 * The schema is checked against `XOCHI_TYPES` unless the caller says otherwise,
 * so the pinned constant is load-bearing at runtime, not only in the conformance
 * generator: a server that changes the intent's field list cannot have this
 * client sign the new shape sight-unseen. A genuine wire change needs a client
 * release, as every other wire contract in this repo does.
 *
 * Shape is all this checks. Whether the *values* are the ones you asked for is a
 * separate question, answered by `assertIntentMatchesRequest` in `intent-verify.ts`,
 * the layer that knows what was requested.
 */
export async function signXochiIntent(
  eip712: Eip712Signable,
  privateKeyHex: string,
  opts: SignXochiIntentOptions = {},
): Promise<string> {
  if (opts.longTail) {
    if (opts.longTail.quote.eip712 !== eip712)
      throw new Error("Intent differs from the checked long-tail quote");
    assertLongTailFirmQuote(opts.longTail.quote, opts.longTail);
  }
  return signStruct(eip712, privateKeyHex, opts.allowedTypes ?? [XOCHI_TYPES], "signXochiIntent");
}

// Sign the origin-pull authorization the quote returns as `pull_authorization`:
// ERC-3009 ReceiveWithAuthorization (USDC) or Permit2 PermitWitnessTransferFrom
// (other ERC-20s). Riddler recovers this against the stored authorization before
// collecting origin funds, so /xochi/execute needs it as `pull_signature` --
// without it the request stops at the pull-signature gate.
//
// Constrained to the two real pull shapes. Signing any typed-data struct a quote
// carries under `pull_authorization` puts every token the key holds on every
// chain inside the blast radius of one quote response: an ERC-20 `Permit` for
// max-uint to an arbitrary spender is a valid EIP-712 struct, and only the
// schema pin tells it apart from a USDC receive authorization.

export interface SignPullAuthorizationOptions {
  /** A firm long-tail quote: `assertLongTailFirmQuote` runs before signing. */
  longTail?: LongTailSigningContext;
  /**
   * The Permit2 spenders you accept for this pull, from your own reviewed config (for
   * example your `expectedPullRecipients` entry for the origin chain's `permit2`), never
   * from the quote or capabilities. A Permit2 pull whose `spender` is not one of them
   * refuses. Never list a long-tail seller here: the struct alone cannot tell a long-tail
   * pull apart, so it would sign without the orderId and proceeds-floor checks. Long-tail
   * pulls sign only with `longTail`.
   */
  permit2Spenders?: string | readonly string[];
}

/**
 * Signs the quote's origin pull. Fails closed on Permit2: a `PermitWitnessTransferFrom`
 * signs only with `longTail` (the seller binding) or `permit2Spenders` (an explicit spender
 * pin), because its witness is an opaque `orderId` and its spender may pull the whole
 * amount. ERC-3009 is checked for shape only; hold it to the intent with
 * `assertPullMatchesIntent` first.
 */
export async function signPullAuthorization(
  pullAuthorization: Eip712Signable,
  privateKeyHex: string,
  opts: SignPullAuthorizationOptions = {},
): Promise<string> {
  if (opts.longTail) {
    if (opts.longTail.quote.pull_authorization !== pullAuthorization) {
      throw new Error("Pull differs from the checked long-tail quote");
    }
    assertLongTailFirmQuote(opts.longTail.quote, opts.longTail);
  }
  const permit2 =
    pullAuthorization?.primaryType === "PermitWitnessTransferFrom" ||
    (pullAuthorization?.types !== undefined &&
      Object.prototype.hasOwnProperty.call(pullAuthorization.types, "PermitWitnessTransferFrom"));
  if (permit2) {
    if (opts.permit2Spenders !== undefined) {
      assertPinnedPermit2Spender(pullAuthorization, opts.permit2Spenders);
    } else if (!opts.longTail) {
      throw new Error(
        "signPullAuthorization: refusing a Permit2 pull without a pin. Pass `longTail` for a " +
          "firm long-tail quote or `permit2Spenders` from your reviewed config.",
      );
    }
  }
  return signStruct(
    pullAuthorization,
    privateKeyHex,
    PULL_AUTHORIZATION_SCHEMAS,
    "signPullAuthorization",
  );
}

function assertPinnedPermit2Spender(pull: Eip712Signable, pins: string | readonly string[]): void {
  const accepted = typeof pins === "string" ? [pins] : [...pins];
  if (
    accepted.length === 0 ||
    accepted.some((pin) => typeof pin !== "string" || !ethers.isAddress(pin))
  ) {
    throw new Error("signPullAuthorization: permit2Spenders must name one or more addresses");
  }
  const spender = (pull.message as Record<string, unknown> | undefined)?.spender;
  if (
    typeof spender !== "string" ||
    !accepted.some((pin) => pin.toLowerCase() === spender.toLowerCase())
  ) {
    throw new Error(
      `signPullAuthorization: Permit2 spender ${JSON.stringify(spender)} is not a pinned ` +
        `spender (${accepted.join(", ")}). Refusing to sign.`,
    );
  }
}
