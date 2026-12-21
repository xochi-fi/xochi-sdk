// ERC-4337 v0.8 UserOperation hashing, for the stealth-claim flow.
//
// This exists so `xochiClaim` need not raw-sign 32 opaque bytes. A digest is
// valid over any preimage that hashes to it, so nothing about the digest alone
// tells a client whether it authorises the claim it asked for or a drain of the
// same account to somebody else. Recomputing the hash from an inspectable struct
// is what binds the two together; every other check here hangs off that one.
//
// PARITY: `computeUserOpHash` must reproduce
// `Riddler.EVM.ERC4337.UserOperation.compute_hash/2` byte-for-byte. Treat it the
// way `XOCHI_TYPES` is treated -- pinned against the server, moved only in
// lockstep with it. Drift does not fail loudly in the useful direction: it
// rejects every honest claim, which is at least safe, but it also means the
// check stops distinguishing an honest server from a hostile one.
//
// v0.8 hashes the op as EIP-712 typed data (domain `ERC4337`/`1` bound to the
// EntryPoint), which is why the resulting digest is signed raw, with no EIP-191
// wrapper -- see `signUserOpHash` in `stealth.ts`.

import { ethers } from "ethers";
import { EIP712_DOMAIN_TYPEHASH, EVM_ADDRESS, coder, typedDigest } from "./primitives";
import { assertValidPrivateKey } from "./private-key";

/**
 * Canonical ERC-4337 v0.8 EntryPoint, the same address on every EVM chain
 * (mirrors Riddler's `Contracts.entrypoint_v08/0`, and the same reasoning as
 * `PERMIT2_ADDRESS`).
 *
 * The EntryPoint is the EIP-712 `verifyingContract` for the op, so it is part of
 * the preimage rather than metadata alongside it. A served address that is not
 * this one produces a digest the real EntryPoint will never compute, which makes
 * the resulting signature useless rather than dangerous -- but "useless" is a
 * guess about a contract nobody here has looked at, so it is refused instead.
 */
export const ENTRYPOINT_V08_ADDRESS = "0x4337084d9e255ff0702461cf8895ce9e3b5ff108";

/** `execute(address,uint256,bytes)` -- the SimpleAccount entry the claim wraps. */
export const SIMPLE_ACCOUNT_EXECUTE_SELECTOR = "0xb61d27f6";

/**
 * The `factory` an EIP-7702 UserOp carries (EntryPoint v0.8): `0x7702` right-padded to
 * 20 bytes. It deploys nothing; it tells the EntryPoint the sender is a delegated EOA.
 */
export const EIP7702_FACTORY_MARKER = "0x7702000000000000000000000000000000000000";

/** `transfer(address,uint256)` -- the inner ERC-20 call the claim performs. */
export const ERC20_TRANSFER_SELECTOR = "0xa9059cbb";

const PACKED_USEROP_TYPEHASH = ethers.keccak256(
  ethers.toUtf8Bytes(
    "PackedUserOperation(address sender,uint256 nonce,bytes initCode,bytes callData," +
      "bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData)",
  ),
);

const DOMAIN_NAME_HASH = ethers.keccak256(ethers.toUtf8Bytes("ERC4337"));
const DOMAIN_VERSION_HASH = ethers.keccak256(ethers.toUtf8Bytes("1"));

const MAX_UINT128 = (1n << 128n) - 1n;

/**
 * A UserOperation as Riddler serves it: unpacked v0.7-style field names, hex
 * quantities, with the paymaster fields filled in by sponsorship.
 *
 * Loose, for the same reason `Eip712Signable` is: this arrives from
 * the network and every field is checked at the point it is used, rather than
 * coerced on the way in by a validator that could quietly change the preimage.
 */
export interface UserOperationV08 {
  sender?: unknown;
  nonce?: unknown;
  factory?: unknown;
  factoryData?: unknown;
  callData?: unknown;
  callGasLimit?: unknown;
  verificationGasLimit?: unknown;
  preVerificationGas?: unknown;
  maxFeePerGas?: unknown;
  maxPriorityFeePerGas?: unknown;
  paymaster?: unknown;
  paymasterVerificationGasLimit?: unknown;
  paymasterPostOpGasLimit?: unknown;
  paymasterData?: unknown;
  signature?: unknown;
  /**
   * EIP-7702 authorization the bundler attaches to the type-4 transaction carrying
   * this op, as Pimlico's `eth_sendUserOperation` names it: `{address, chainId,
   * nonce}` plus the signature fields once signed. Present only on the first op of
   * an `address(P')` claim, alongside `factory` = {@link EIP7702_FACTORY_MARKER}.
   */
  eip7702Auth?: unknown;
  [key: string]: unknown;
}

export class UserOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserOperationError";
  }
}

/** Parses a hex or decimal quantity. Rejects anything else rather than coercing it. */
function toBigInt(value: unknown, field: string): bigint {
  const reject = () =>
    new UserOperationError(
      `UserOperation.${field} is ${JSON.stringify(value)}, which is not a non-negative integer ` +
        "quantity -- the userOpHash cannot be recomputed over it, so what this signature would " +
        "authorise is unknown. Refusing to sign.",
    );

  if (typeof value === "bigint") {
    if (value < 0n) throw reject();
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw reject();
    return BigInt(value);
  }
  if (typeof value === "string") {
    // Explicit, because `BigInt("")` is 0n and `BigInt(" ")` is 0n -- a missing
    // gas field would otherwise hash as zero and silently produce a digest that
    // matches nothing.
    const s = value.trim();
    if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(s)) throw reject();
    return BigInt(s);
  }
  throw reject();
}

/** Normalises a bytes field to hex. `null`/`undefined` are empty, per the server's `|| "0x"`. */
function toBytes(value: unknown, field: string): string {
  if (value === undefined || value === null) return "0x";
  if (typeof value !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(value)) {
    throw new UserOperationError(
      `UserOperation.${field} is ${JSON.stringify(value)}, which is not an even-length 0x-prefixed ` +
        "byte string. Refusing to sign a hash recomputed over a guess.",
    );
  }
  return value;
}

/**
 * Validates an address by SHAPE, not by EIP-55 checksum.
 *
 * Not `ethers.getAddress`, which throws on a mixed-case address
 * whose checksum does not verify. Casing is not part of the ABI encoding, so a
 * checksum rule here would buy nothing and would refuse an honest claim over how
 * some server capitalised its own output -- the same reasoning behind
 * `sameAddressish` on the quote path.
 */
function toAddress(value: unknown, field: string): string {
  if (typeof value !== "string" || !EVM_ADDRESS.test(value)) {
    throw new UserOperationError(
      `UserOperation.${field} is ${JSON.stringify(value)}, which is not an EVM address. Refusing to sign.`,
    );
  }
  return value.toLowerCase();
}

/** One half of a packed 256-bit word. Over-wide values are refused, never truncated. */
function toUint128Word(value: bigint, field: string): string {
  if (value > MAX_UINT128) {
    throw new UserOperationError(
      `UserOperation.${field} is ${value}, which does not fit in the 128 bits ERC-4337 packs it ` +
        "into. Refusing to sign: a value this size means the served op is not the one that would " +
        "execute.",
    );
  }
  return ethers.toBeHex(value, 16);
}

/**
 * Whether `factory` is the EIP-7702 initCode marker, in the padded form EntryPoint
 * v0.8 reads or the short `0x7702` alto pads itself (viem accepts both too).
 */
export function isEip7702FactoryMarker(factory: unknown): boolean {
  return (
    typeof factory === "string" &&
    (factory.toLowerCase() === EIP7702_FACTORY_MARKER || factory.toLowerCase() === "0x7702")
  );
}

/**
 * `initCode` as the v0.8 hash commits to it: factory ++ factoryData, or empty when the
 * account is already deployed. For the EIP-7702 marker the hash commits to the
 * delegate instead (EntryPoint v0.8 `_getUserOpInitCodeHash`, viem `getInitCode` with
 * `forHash`): `eip7702Auth.address ++ factoryData`. A marker with no authorization
 * hashes as the bare padded marker, as viem does; the on-chain hash reads the delegate
 * from the sender's code there, so such an op is refused by the EIP-7702 claim
 * verifier rather than trusted to agree.
 */
function initCodeOf(op: UserOperationV08): string {
  if (op.factory === undefined || op.factory === null) return "0x";
  if (isEip7702FactoryMarker(op.factory)) {
    const auth = op.eip7702Auth;
    if (typeof auth !== "object" || auth === null) return EIP7702_FACTORY_MARKER;
    return ethers.concat([
      toAddress((auth as { address?: unknown }).address, "eip7702Auth.address"),
      toBytes(op.factoryData, "factoryData"),
    ]);
  }
  return ethers.concat([toAddress(op.factory, "factory"), toBytes(op.factoryData, "factoryData")]);
}

/** `paymasterAndData` = paymaster ++ pmVerificationGas(16) ++ pmPostOpGas(16) ++ paymasterData. */
function paymasterAndDataOf(op: UserOperationV08): string {
  if (op.paymaster === undefined || op.paymaster === null) return "0x";
  return ethers.concat([
    toAddress(op.paymaster, "paymaster"),
    toUint128Word(
      toBigInt(op.paymasterVerificationGasLimit, "paymasterVerificationGasLimit"),
      "paymasterVerificationGasLimit",
    ),
    toUint128Word(
      toBigInt(op.paymasterPostOpGasLimit, "paymasterPostOpGasLimit"),
      "paymasterPostOpGasLimit",
    ),
    toBytes(op.paymasterData, "paymasterData"),
  ]);
}

/**
 * The EIP-712 struct hash for the packed UserOperation.
 *
 * Note which fields are PACKED rather than encoded whole: `accountGasLimits` is
 * verificationGasLimit ++ callGasLimit and `gasFees` is maxPriorityFeePerGas ++
 * maxFeePerGas, each 16 bytes, in that order. The priority-fee-first ordering is
 * the one place this encoding reads backwards from how the fields are usually
 * quoted, and getting it wrong yields a plausible-looking hash that matches
 * nothing.
 */
function computeStructHash(op: UserOperationV08): string {
  const accountGasLimits = ethers.concat([
    toUint128Word(
      toBigInt(op.verificationGasLimit, "verificationGasLimit"),
      "verificationGasLimit",
    ),
    toUint128Word(toBigInt(op.callGasLimit, "callGasLimit"), "callGasLimit"),
  ]);

  const gasFees = ethers.concat([
    toUint128Word(
      toBigInt(op.maxPriorityFeePerGas, "maxPriorityFeePerGas"),
      "maxPriorityFeePerGas",
    ),
    toUint128Word(toBigInt(op.maxFeePerGas, "maxFeePerGas"), "maxFeePerGas"),
  ]);

  return ethers.keccak256(
    coder.encode(
      [
        "bytes32", // typehash
        "address", // sender
        "uint256", // nonce
        "bytes32", // keccak256(initCode)
        "bytes32", // keccak256(callData)
        "bytes32", // accountGasLimits
        "uint256", // preVerificationGas
        "bytes32", // gasFees
        "bytes32", // keccak256(paymasterAndData)
      ],
      [
        PACKED_USEROP_TYPEHASH,
        toAddress(op.sender, "sender"),
        toBigInt(op.nonce, "nonce"),
        ethers.keccak256(initCodeOf(op)),
        ethers.keccak256(toBytes(op.callData, "callData")),
        accountGasLimits,
        toBigInt(op.preVerificationGas, "preVerificationGas"),
        gasFees,
        ethers.keccak256(paymasterAndDataOf(op)),
      ],
    ),
  );
}

/** The EIP-712 domain separator: `ERC4337`/`1`, bound to a chain and an EntryPoint. */
export function computeUserOpDomainSeparator(
  chainId: bigint | number | string,
  entryPoint: string,
): string {
  return ethers.keccak256(
    coder.encode(
      ["bytes32", "bytes32", "bytes32", "uint256", "address"],
      [
        EIP712_DOMAIN_TYPEHASH,
        DOMAIN_NAME_HASH,
        DOMAIN_VERSION_HASH,
        toBigInt(chainId, "chainId"),
        toAddress(entryPoint, "entryPoint"),
      ],
    ),
  );
}

/**
 * Recomputes the v0.8 `userOpHash` a client is asked to sign.
 *
 * `keccak256(0x1901 || domainSeparator(chainId, entryPoint) || structHash(op))`,
 * matching `Riddler.EVM.ERC4337.UserOperation.compute_hash/2`. The op MUST be the
 * SPONSORED one: sponsorship rewrites the gas limits and the paymaster fields and
 * all of them are in the preimage, so hashing a pre-sponsorship op disagrees on
 * every honest claim.
 */
export function computeUserOpHash(
  op: UserOperationV08,
  entryPoint: string,
  chainId: bigint | number | string,
): string {
  return typedDigest(computeUserOpDomainSeparator(chainId, entryPoint), computeStructHash(op));
}

export interface DecodedErc20TransferCall {
  /** `execute()` destination -- the ERC-20 contract the inner call runs against. */
  token: string;
  /** Native value carried by `execute()`. Zero for a token transfer. */
  value: bigint;
  /** `transfer()` recipient -- where the funds actually land. */
  to: string;
  /** `transfer()` amount, in the token's base units. */
  amount: bigint;
}

/**
 * Decodes `execute(token, 0, transfer(to, amount))` -- the only callData shape a
 * stealth claim has.
 *
 * Fails closed on anything else. Riddler's claim path builds exactly this
 * (`UserOperation.build_erc20_transfer/1` wrapping `build_erc20_transfer_data/2`),
 * so a callData that decodes to something else is not a newer server, it is a
 * different instruction to the account holding the settled funds. If the claim
 * path genuinely gains a second shape, this needs a client release in lockstep,
 * same as the pinned EIP-712 schemas.
 *
 * Trailing bytes past the encoded arguments are tolerated, because on-chain
 * `abi.decode` tolerates them too -- refusing here would reject ops that execute
 * fine, while accepting them changes nothing about what the account does.
 */
export function decodeErc20TransferExecute(callData: unknown): DecodedErc20TransferCall {
  const data = toBytes(callData, "callData");

  const refuse = (why: string): never => {
    throw new UserOperationError(
      `UserOperation.callData ${why} -- a stealth claim is always ` +
        "execute(token, 0, transfer(recipient, amount)), so this op does something else with the " +
        "account holding your settled funds. Refusing to sign.",
    );
  };

  if (!data.toLowerCase().startsWith(SIMPLE_ACCOUNT_EXECUTE_SELECTOR)) {
    return refuse(`does not call execute(address,uint256,bytes) (selector ${data.slice(0, 10)})`);
  }

  let dest: string;
  let value: bigint;
  let inner: string;
  try {
    const [d, v, i] = coder.decode(["address", "uint256", "bytes"], "0x" + data.slice(10));
    dest = String(d);
    value = BigInt(v);
    inner = String(i);
  } catch {
    return refuse("does not decode as execute(address,uint256,bytes)");
  }

  if (!inner.toLowerCase().startsWith(ERC20_TRANSFER_SELECTOR)) {
    // `"0x".slice(0, 10)` is `"0x"`, which is truthy -- an `|| "an empty call"`
    // fallback never fires and the message reads as a selector that isn't there.
    return refuse(
      inner === "0x"
        ? "wraps an empty call, not transfer(address,uint256)"
        : `wraps ${inner.slice(0, 10)}, not transfer(address,uint256)`,
    );
  }

  let to: string;
  let amount: bigint;
  try {
    const [t, a] = coder.decode(["address", "uint256"], "0x" + inner.slice(10));
    to = String(t);
    amount = BigInt(a);
  } catch {
    return refuse("wraps a call that does not decode as transfer(address,uint256)");
  }

  return { token: dest, value, to, amount };
}

/** A native payout: `execute(recipient, amount, "")`, the ETH riding as the call's value. */
export interface DecodedNativeTransferCall {
  /** `execute()` destination, which is the payout recipient itself. */
  to: string;
  /** Wei the account sends to `to`. */
  amount: bigint;
}

/**
 * Decodes `execute(recipient, amount, "")` -- the native-ETH payout Riddler builds
 * (`UserOperation.build_native_transfer/1`). Fails closed on a non-empty inner call: with
 * calldata the recipient is no longer a plain payee but code the account invokes.
 */
export function decodeNativeTransferExecute(callData: unknown): DecodedNativeTransferCall {
  const data = toBytes(callData, "callData");
  const refuse = (why: string): never => {
    throw new UserOperationError(
      `UserOperation.callData ${why} -- a native payout is execute(recipient, amount, ""), so ` +
        "this op does something else with the account holding your settled funds. Refusing to sign.",
    );
  };
  if (!data.toLowerCase().startsWith(SIMPLE_ACCOUNT_EXECUTE_SELECTOR)) {
    return refuse(`does not call execute(address,uint256,bytes) (selector ${data.slice(0, 10)})`);
  }
  let to: string;
  let amount: bigint;
  let inner: string;
  try {
    const [d, v, i] = coder.decode(["address", "uint256", "bytes"], "0x" + data.slice(10));
    to = String(d);
    amount = BigInt(v);
    inner = String(i);
  } catch {
    return refuse("does not decode as execute(address,uint256,bytes)");
  }
  if (inner !== "0x") return refuse(`carries an inner call (${inner.slice(0, 10)})`);
  return { to, amount };
}

/** `executeBatch((address,uint256,bytes)[])` on SimpleAccount / Simple7702Account v0.8. */
export const SIMPLE_ACCOUNT_EXECUTE_BATCH_SELECTOR = "0x34fcd5be";

/** One `Call{target, value, data}` of an `executeBatch`. */
export interface DecodedBatchCall {
  target: string;
  value: bigint;
  /** Lowercase hex; `"0x"` for a plain value transfer. */
  data: string;
}

/**
 * Decodes `executeBatch(Call[])` (`BaseAccount` v0.8, `Call = (address target, uint256 value,
 * bytes data)`), the shape of a full stealth sweep. Decoding says nothing about whether the
 * calls are acceptable; the caller judges each one. Trailing bytes are tolerated, as in
 * {@link decodeErc20TransferExecute}.
 */
export function decodeExecuteBatch(callData: unknown): DecodedBatchCall[] {
  const data = toBytes(callData, "callData");
  const refuse = (why: string): never => {
    throw new UserOperationError(
      `UserOperation.callData ${why} -- a sweep is executeBatch((address,uint256,bytes)[]), so ` +
        "this op does something else with the account. Refusing to sign.",
    );
  };
  if (!data.toLowerCase().startsWith(SIMPLE_ACCOUNT_EXECUTE_BATCH_SELECTOR)) {
    return refuse(`does not call executeBatch (selector ${data.slice(0, 10)})`);
  }
  try {
    const [calls] = coder.decode(["(address,uint256,bytes)[]"], "0x" + data.slice(10));
    return Array.from(calls as ArrayLike<[unknown, unknown, unknown]>, ([t, v, d]) => ({
      target: String(t),
      value: BigInt(v as bigint),
      data: String(d).toLowerCase(),
    }));
  } catch {
    return refuse("does not decode as executeBatch((address,uint256,bytes)[])");
  }
}

/**
 * Decodes an inner `transfer(to, amount)` call's bytes, or null when they are anything else.
 * Exact length: an inner call carrying more than the two words is not the transfer a sweep
 * builds.
 */
export function decodeErc20TransferData(data: string): { to: string; amount: bigint } | null {
  const hex = data.toLowerCase();
  if (!hex.startsWith(ERC20_TRANSFER_SELECTOR) || hex.length !== 10 + 128) return null;
  try {
    const [t, a] = coder.decode(["address", "uint256"], "0x" + hex.slice(10));
    return { to: String(t), amount: BigInt(a) };
  } catch {
    return null;
  }
}

/** `createAccount(address,uint256)` -- the SimpleAccountFactory call a claim's `factoryData` carries. */
export const SIMPLE_ACCOUNT_CREATE_ACCOUNT_SELECTOR = "0x5fbfb9cf";

export interface DecodedCreateAccountCall {
  /** EOA that will own the deployed account, and so the only key able to spend from it. */
  owner: string;
  /** CREATE2 salt. Together with the owner and the factory it fixes the account address. */
  salt: bigint;
}

/**
 * Decodes `createAccount(owner, salt)` -- the only `factoryData` shape a stealth claim has.
 *
 * Fails closed on anything else: an account whose ownership cannot be read is one a claim
 * must not deploy. Trailing bytes are tolerated, as in {@link decodeErc20TransferExecute}.
 */
export function decodeCreateAccountCall(factoryData: unknown): DecodedCreateAccountCall {
  const data = toBytes(factoryData, "factoryData");

  const refuse = (why: string): never => {
    throw new UserOperationError(
      `UserOperation.factoryData ${why} -- a stealth claim deploys its account with ` +
        "createAccount(owner, salt), so who would own the account cannot be read. Refusing to sign.",
    );
  };

  if (!data.toLowerCase().startsWith(SIMPLE_ACCOUNT_CREATE_ACCOUNT_SELECTOR)) {
    return refuse(`does not call createAccount(address,uint256) (selector ${data.slice(0, 10)})`);
  }

  try {
    const [owner, salt] = coder.decode(["address", "uint256"], "0x" + data.slice(10));
    return { owner: String(owner), salt: BigInt(salt) };
  } catch {
    return refuse("does not decode as createAccount(address,uint256)");
  }
}

/** An unsigned EIP-7702 authorization tuple: `[chainId, address, nonce]`. */
export interface Eip7702AuthorizationRequest {
  /** Chain the delegation is valid on. Never 0: a chainId-0 authorization is valid on every chain. */
  chainId: bigint | number | string;
  /** Delegate contract the EOA's code will point at. */
  address: string;
  /** The authorizing EOA's transaction nonce at inclusion. */
  nonce: bigint | number | string;
}

/** A signed EIP-7702 authorization in the wire shape Pimlico's `eip7702Auth` takes. */
export interface SignedEip7702Authorization {
  address: string;
  /** Hex quantity. */
  chainId: string;
  /** Hex quantity. */
  nonce: string;
  r: string;
  s: string;
  /** 0 or 1, as a hex quantity. */
  yParity: string;
  /** 27 or 28, as a hex quantity. Pimlico does not say which of `v` and `yParity` it reads. */
  v: string;
}

function authorizationTuple(auth: Eip7702AuthorizationRequest): {
  chainId: bigint;
  address: string;
  nonce: bigint;
} {
  const chainId = toBigInt(auth.chainId, "eip7702Auth.chainId");
  if (chainId === 0n) {
    throw new UserOperationError(
      "eip7702Auth.chainId is 0, which authorizes the delegation on every chain at once. " +
        "Refusing to sign.",
    );
  }
  const nonce = toBigInt(auth.nonce, "eip7702Auth.nonce");
  if (nonce >= 1n << 64n) {
    throw new UserOperationError(
      "eip7702Auth.nonce is 2^64 or more, which EIP-7702 makes invalid. Refusing to sign.",
    );
  }
  return { chainId, address: toAddress(auth.address, "eip7702Auth.address"), nonce };
}

/**
 * The EIP-7702 authorization digest: `keccak256(0x05 || rlp([chainId, address, nonce]))`.
 * Refuses chainId 0 and a nonce of 2^64 or more.
 */
export function computeEip7702AuthorizationHash(auth: Eip7702AuthorizationRequest): string {
  return ethers.hashAuthorization(authorizationTuple(auth));
}

/**
 * Sign an EIP-7702 authorization with `privateKeyHex`: raw ECDSA over
 * {@link computeEip7702AuthorizationHash}, low-s. Refuses chainId 0 and a nonce of 2^64 or
 * more. Which delegate is acceptable is the caller's decision; signing one hands the EOA to
 * that contract.
 */
export function signEip7702Authorization(
  auth: Eip7702AuthorizationRequest,
  privateKeyHex: string,
): SignedEip7702Authorization {
  const tuple = authorizationTuple(auth);
  const key = assertValidPrivateKey(privateKeyHex, "privateKeyHex");
  const signature = new ethers.SigningKey(key).sign(ethers.hashAuthorization(tuple));
  return {
    address: ethers.getAddress(tuple.address),
    chainId: ethers.toQuantity(tuple.chainId),
    nonce: ethers.toQuantity(tuple.nonce),
    r: signature.r,
    s: signature.s,
    yParity: ethers.toQuantity(signature.yParity),
    v: ethers.toQuantity(signature.v),
  };
}
