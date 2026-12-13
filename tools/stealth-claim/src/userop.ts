// Path (b) for an `eip7702` payout: a gasless EntryPoint v0.8 UserOp from `P'` itself,
// delegated to the pinned Simple7702Account by an EIP-7702 authorization `p'` signs, sent to
// any ERC-4337 bundler with any ERC-7677 paymaster willing to sponsor it.
//
// Before signing, the op is run through `@xochi/signer` `verifyEip7702ClaimUserOp`, the same
// check the Xochi client runs on a server-built op: pinned delegate, scanned chain (never 0),
// sender == P', callData == execute(token, 0, transfer(to, amount)), a paymaster.
//
// Front-run: if someone lands our signed tuple first, `P'` is delegated to the pinned code
// anyway and a bundler refuses our now-stale op before broadcast. Run the command again: the
// rebuilt op carries no tuple and pays the same destination.
//
// The tuple digest, its signature, the userOpHash and the op signature all come from
// `@xochi/signer`; the op assembly here reproduces `@xochi/spec` `userop-eip7702.json`
// (test/spec-vectors.test.ts).

import { ethers } from "ethers";
import {
  EIP7702_FACTORY_MARKER,
  computeUserOpHash,
  signEip7702Authorization,
  signUserOpHash,
  verifyEip7702ClaimUserOp,
  type SignedEip7702Authorization,
  type UserOperationV08,
} from "@xochi/signer";
import { ENTRYPOINT_V08_ADDRESS, trustedDelegates } from "./constants.js";
import { encodeExecuteTransfer, type StealthKey } from "./common.js";
import { tokenBalance } from "./scan.js";

/** A well-formed signature that recovers to nobody: for gas estimation only. */
export const DUMMY_SIGNATURE =
  "0xa01fd9343bce99b2865d4f63e8ece20ca5b741772ead1069e28cc878bf52015f4b8b089c65f5f24b8ca8d3a987c2392a4ea7b379c457f85d7b91cab609d39c441c";

const DELEGATION_PREFIX = "0xef0100";
const ENTRYPOINT = new ethers.Interface([
  "function getNonce(address sender, uint192 key) view returns (uint256)",
]);

export class RpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number | undefined,
    message: string,
  ) {
    super(`${method}: ${message}`);
    this.name = "RpcError";
  }
}

let rpcId = 0;
/** Plain JSON-RPC over fetch, for the bundler and paymaster endpoints. */
export async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const body = (await response.json()) as {
    result?: T;
    error?: { code?: number; message?: string };
  };
  if (body.error) throw new RpcError(method, body.error.code, body.error.message ?? "error");
  if (!response.ok) throw new RpcError(method, undefined, `HTTP ${response.status}`);
  return body.result as T;
}

const q = (value: bigint | number): string => ethers.toQuantity(value);

export interface UserOpClaimParams {
  provider: ethers.JsonRpcProvider;
  chainId: number;
  key: StealthKey;
  token: string;
  to: string;
  amount?: bigint;
  bundlerUrl: string;
  /** ERC-7677 paymaster service (`pm_getPaymasterStubData` / `pm_getPaymasterData`). */
  paymasterUrl: string;
  /** ERC-7677 context, e.g. `{ "sponsorshipPolicyId": "..." }`. */
  paymasterContext?: Record<string, unknown>;
}

export interface UserOpClaim {
  path: "eip7702-userop";
  chainId: number;
  entryPoint: string;
  sender: string;
  to: string;
  token: string;
  amount: bigint;
  /** Whether the op carries an EIP-7702 tuple (first op from an undelegated `P'`). */
  delegates: boolean;
  userOpHash: string;
  /** The signed op, in the wire shape `eth_sendUserOperation` takes. */
  userOperation: UserOperationV08;
}

interface PaymasterFields {
  paymaster: string;
  paymasterData: string;
  paymasterVerificationGasLimit?: string;
  paymasterPostOpGasLimit?: string;
  isFinal?: boolean;
}

async function gasPrice(
  provider: ethers.JsonRpcProvider,
  bundlerUrl: string,
): Promise<{ maxFeePerGas: string; maxPriorityFeePerGas: string }> {
  try {
    // Pimlico and Alto quote what they will accept; other bundlers may not have it.
    const quote = await rpc<{ fast: { maxFeePerGas: string; maxPriorityFeePerGas: string } }>(
      bundlerUrl,
      "pimlico_getUserOperationGasPrice",
      [],
    );
    return quote.fast;
  } catch {
    const fees = await provider.getFeeData();
    if (fees.maxFeePerGas === null || fees.maxPriorityFeePerGas === null) {
      throw new Error("RPC returned no EIP-1559 fee data");
    }
    return {
      maxFeePerGas: q(fees.maxFeePerGas),
      maxPriorityFeePerGas: q(fees.maxPriorityFeePerGas),
    };
  }
}

/**
 * The fields a first op from an undelegated `P'` adds (SPEC §2.5): the `0x7702` factory
 * marker, empty `factoryData`, and the signed tuple in the `eip7702Auth` wire shape bundlers
 * take (`address`, `chainId`, `nonce`, `r`, `s`, `yParity`).
 */
export function firstOpFields(signed: SignedEip7702Authorization): {
  factory: string;
  factoryData: string;
  eip7702Auth: Record<string, string>;
} {
  return {
    factory: EIP7702_FACTORY_MARKER,
    factoryData: "0x",
    eip7702Auth: {
      address: signed.address,
      chainId: signed.chainId,
      nonce: signed.nonce,
      r: signed.r,
      s: signed.s,
      yParity: signed.yParity,
    },
  };
}

export async function buildUserOpClaim(params: UserOpClaimParams): Promise<UserOpClaim> {
  const { provider, chainId, key, token, to, bundlerUrl, paymasterUrl } = params;
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(chainId)) {
    throw new Error(`RPC is on chain ${network.chainId}, not ${chainId}`);
  }
  const delegates = trustedDelegates(chainId);
  const delegate = delegates[0];
  if (!delegate) {
    throw new Error(
      `no Simple7702 delegate is pinned for chain ${chainId}; use path (a), claim eoa`,
    );
  }

  const amount = params.amount ?? (await tokenBalance(provider, token, key.address));
  if (amount === 0n) throw new Error(`${key.address} holds no ${token}: nothing to claim`);

  // Already delegated to a pinned delegate: no tuple. Anything else at P' is refused.
  const code = (await provider.getCode(key.address)).toLowerCase();
  let needsTuple: boolean;
  if (code === "0x") {
    needsTuple = true;
  } else if (
    code.startsWith(DELEGATION_PREFIX) &&
    delegates.some((d) => "0x" + code.slice(DELEGATION_PREFIX.length) === d.toLowerCase())
  ) {
    needsTuple = false;
  } else {
    throw new Error(`${key.address} has code ${code} that is not a pinned 7702 delegation`);
  }

  const nonceData = await provider.call({
    to: ENTRYPOINT_V08_ADDRESS,
    data: ENTRYPOINT.encodeFunctionData("getNonce", [key.address, 0n]),
  });
  const nonce = BigInt(ENTRYPOINT.decodeFunctionResult("getNonce", nonceData)[0]);

  const op: UserOperationV08 = {
    sender: key.address,
    nonce: q(nonce),
    callData: encodeExecuteTransfer(token, to, amount),
    callGasLimit: "0x0",
    verificationGasLimit: "0x0",
    preVerificationGas: "0x0",
    ...(await gasPrice(provider, bundlerUrl)),
    signature: DUMMY_SIGNATURE,
  };

  if (needsTuple) {
    // The tuple does not depend on the op, so it is signed up front and the bundler
    // estimates with the real one. It can only ever delegate P' to the pinned code.
    Object.assign(
      op,
      firstOpFields(
        signEip7702Authorization(
          {
            chainId,
            address: delegate,
            nonce: await provider.getTransactionCount(key.address, "pending"),
          },
          key.privateKey,
        ),
      ),
    );
  }

  const chainHex = q(chainId);
  const context = params.paymasterContext ?? {};
  const stub = await rpc<PaymasterFields>(paymasterUrl, "pm_getPaymasterStubData", [
    op,
    ENTRYPOINT_V08_ADDRESS,
    chainHex,
    context,
  ]);
  Object.assign(op, {
    paymaster: stub.paymaster,
    paymasterData: stub.paymasterData,
    paymasterVerificationGasLimit: stub.paymasterVerificationGasLimit ?? "0x30000",
    paymasterPostOpGasLimit: stub.paymasterPostOpGasLimit ?? "0x0",
  });

  const estimate = await rpc<Record<string, string | undefined>>(
    bundlerUrl,
    "eth_estimateUserOperationGas",
    [op, ENTRYPOINT_V08_ADDRESS],
  );
  for (const field of [
    "preVerificationGas",
    "verificationGasLimit",
    "callGasLimit",
    "paymasterVerificationGasLimit",
    "paymasterPostOpGasLimit",
  ]) {
    if (estimate[field] !== undefined) op[field] = estimate[field];
  }

  if (!stub.isFinal) {
    const final = await rpc<PaymasterFields>(paymasterUrl, "pm_getPaymasterData", [
      op,
      ENTRYPOINT_V08_ADDRESS,
      chainHex,
      context,
    ]);
    op.paymaster = final.paymaster;
    op.paymasterData = final.paymasterData;
  }

  const userOpHash = computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, chainId);
  const verdict = verifyEip7702ClaimUserOp({
    userOperation: op,
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    servedUserOpHash: userOpHash,
    servedChainId: chainId,
    expectedChainId: chainId,
    stealthAddress: key.address,
    recipientAddress: to,
    expectedOwner: key.address,
    trustedDelegates: delegates,
    announced: { token },
  });
  if (!verdict.ok) throw new Error(`refusing to sign: ${verdict.reason}`);

  op.signature = signUserOpHash(userOpHash, key.privateKey);
  return {
    path: "eip7702-userop",
    chainId,
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    sender: key.address,
    to,
    token,
    amount,
    delegates: needsTuple,
    userOpHash,
    userOperation: op,
  };
}

export interface UserOpReceipt {
  success: boolean;
  actualGasUsed?: string;
  actualGasCost?: string;
  receipt?: { transactionHash?: string; blockNumber?: string };
  reason?: string;
}

/** Sends the signed op to the bundler and waits for its receipt. */
export async function broadcastUserOpClaim(
  bundlerUrl: string,
  claim: UserOpClaim,
  { timeoutMs = 120_000, pollMs = 1_000 } = {},
): Promise<{ userOpHash: string; receipt: UserOpReceipt }> {
  const userOpHash = await rpc<string>(bundlerUrl, "eth_sendUserOperation", [
    claim.userOperation,
    claim.entryPoint,
  ]);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let receipt: UserOpReceipt | null = null;
    try {
      receipt = await rpc<UserOpReceipt | null>(bundlerUrl, "eth_getUserOperationReceipt", [
        userOpHash,
      ]);
    } catch {
      // Some bundlers answer an error, not null, while the op is pending or their RPC
      // hiccups. The op is already sent: keep polling until the deadline.
    }
    if (receipt) return { userOpHash, receipt };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(`no receipt for ${userOpHash} after ${timeoutMs} ms; check the bundler`);
}
