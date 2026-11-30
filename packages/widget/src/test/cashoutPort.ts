/**
 * An in-memory stealth cash-out port: a Riddler stand-in that answers prepare with a quote,
 * approve op, Permit2 pull and challenges consistent with the request, signed by public test
 * keys. TEST ONLY: the keys are secp256k1 scalars 1 and 2 and must never hold funds.
 */

import {
  ENTRYPOINT_V08_ADDRESS,
  EIP7702_FACTORY_MARKER,
  ORIGIN_PULL_V2_SELECTOR,
  ORIGIN_PULL_V2_TYPES,
  PEER_OFFRAMP_DOMAIN_TYPE,
  PEER_OFFRAMP_TYPES,
  PERMIT2_ADDRESS,
  computeEip7702AuthorizationHash,
  computePayeeSetupHash,
  computeRefundMetaAddressHash,
  computeUserOpHash,
  signCashoutDigest,
  type PreparedCashout,
} from "@xochi/signer";
import {
  TRUSTED_7702_DELEGATES,
  type CashoutCancelBody,
  type CashoutPrepareBody,
  type CashoutSubmitBody,
} from "@xochi/client";
import { encodeFunctionData, hashTypedData, parseAbi, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import type { StealthCashoutConfig } from "../config.js";
import type { ChainStealthPayment } from "../hooks/useStealthScanner.js";
import type { CashoutCall, StealthCashoutPort } from "../ramp/offramp/stealthCashout.js";

export const TEST_STEALTH_KEY = ("0x" + "00".repeat(31) + "01") as Hex;
const QUOTE_KEY = ("0x" + "00".repeat(31) + "02") as Hex;
export const TEST_STEALTH_ADDRESS = privateKeyToAddress(TEST_STEALTH_KEY).toLowerCase();
export const TEST_META =
  "0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f8179802c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
export const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SALT = ("0x" + "aa".repeat(32)) as Hex;
const SPENDER = "0x" + "35".repeat(20);
const RECIPIENT = "0x" + "43".repeat(20);
const NOW = 1796054100;

export const TEST_CASHOUT_CONFIG: StealthCashoutConfig = {
  pin: {
    salt: SALT,
    quoteSigners: [privateKeyToAddress(QUOTE_KEY)],
    permit2: PERMIT2_ADDRESS,
    makers: [RECIPIENT],
    spenders: { 1: [SPENDER], 8453: [SPENDER] },
    originRecipients: { 1: [RECIPIENT], 8453: [RECIPIENT] },
    originTokens: { 1: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", 8453: BASE_USDC },
    destinationToken: BASE_USDC,
  },
  rails: [{ id: "revolut", label: "Revolut", currencies: ["USD", "EUR"] }],
  minimumAtomic: 20_000_000n,
};

/** A standard ERC-5564 (eip7702) Base USDC payment to the test stealth key. */
export function testStealthPayment(amount = 76_000_000n, token = BASE_USDC): ChainStealthPayment {
  const metadata = "0x01" + "a9059cbb" + token.slice(2) + amount.toString(16).padStart(64, "0");
  return {
    chainId: 8453,
    accountScheme: "eip7702",
    stealthPrivKey: Uint8Array.from(Buffer.from(TEST_STEALTH_KEY.slice(2), "hex")),
    announcement: {
      schemeId: 1,
      stealthAddress: TEST_STEALTH_ADDRESS,
      caller: "0x" + "55".repeat(20),
      ephemeralPubKey: "0x02" + "11".repeat(32),
      metadata,
      blockNumber: 1,
      txHash: "0x" + "ab".repeat(32),
      logIndex: 0,
    },
  };
}

const domain = (chainId: number) => ({
  name: "Xochi Peer Offramp",
  version: "1",
  chainId: String(chainId),
  salt: SALT,
});
const types = (name: keyof typeof PEER_OFFRAMP_TYPES) => ({
  EIP712Domain: PEER_OFFRAMP_DOMAIN_TYPE.map((f) => ({ ...f })),
  [name]: PEER_OFFRAMP_TYPES[name].map((f) => ({ ...f })),
});
const digest = (
  name: keyof typeof PEER_OFFRAMP_TYPES,
  chainId: number,
  message: Record<string, unknown>,
) =>
  hashTypedData({
    domain: { name: "Xochi Peer Offramp", version: "1", chainId, salt: SALT },
    types: { [name]: PEER_OFFRAMP_TYPES[name].map((f) => ({ ...f })) },
    primaryType: name,
    message: toViem(name, message),
  } as Parameters<typeof hashTypedData>[0]);

function toViem(name: keyof typeof PEER_OFFRAMP_TYPES, message: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of PEER_OFFRAMP_TYPES[name]) {
    const v = message[f.name];
    out[f.name] =
      f.type === "uint256"
        ? BigInt(v as string)
        : f.type === "uint256[]"
          ? (v as string[]).map(BigInt)
          : v;
  }
  return out;
}

const abi = parseAbi([
  "function execute(address dest, uint256 value, bytes func)",
  "function approve(address spender, uint256 amount)",
]);

/** A discovery reply: one corridor per currency of the test rail. */
export const TEST_RAILS_REPLY = {
  rails: ["USD", "EUR"].map((currency) => ({
    rail: "revolut",
    currency,
    min_bucket_amount: "20000000",
    max_bucket_amount: "250000000",
    buckets: ["25000000", "50000000"],
    indicative_rate: currency === "USD" ? "98500000" : "91000000",
    observed_at: String(NOW),
  })),
};

export interface MemoryCashoutPort extends StealthCashoutPort {
  prepares: CashoutPrepareBody[];
  submits: CashoutSubmitBody[];
  cancels: CashoutCancelBody[];
  statusReads: number;
  /** Mutate the served quote message before it is signed. */
  tamper?: (message: Record<string, unknown>) => void;
}

export function memoryCashoutPort(
  opts: {
    tamper?: (m: Record<string, unknown>) => void;
    /** What status reports once approve is in: confirmed (default) or a terminal state. */
    approval?: "confirmed" | "failed" | "expired" | "closed";
  } = {},
): MemoryCashoutPort {
  let counter = 0;
  const status = (s: string, extra: Record<string, unknown> = {}) => ({
    order_id: "0x" + "22".repeat(32),
    status: s,
    updated_at: String(NOW),
    cancel_available: false,
    approval_state: "not_required",
    execution_ready: false,
    ...extra,
  });
  const port: MemoryCashoutPort = {
    prepares: [],
    submits: [],
    cancels: [],
    statusReads: 0,
    nowSec: () => NOW,
    random32: () => "0x" + (++counter).toString(16).padStart(64, "0"),
    sleep: async () => {},
    async prepare(body): Promise<CashoutCall<PreparedCashout>> {
      port.prepares.push(body);
      const chainId = Number(body.origin_chain_id);
      const amount = BigInt(body.origin_amount);
      const fee = 750_000n;
      const message: Record<string, unknown> = {
        quoteId: "0x" + "11".repeat(32),
        orderId: "0x" + "22".repeat(32),
        stealthAddress: body.stealth_address,
        originToken: body.origin_token,
        originAmount: body.origin_amount,
        permit2: PERMIT2_ADDRESS,
        spender: SPENDER,
        originRecipient: RECIPIENT,
        permitNonce: "42",
        destinationChainId: "8453",
        destinationToken: BASE_USDC,
        maker: RECIPIENT,
        baseAmount: body.origin_amount,
        fee: String(fee),
        remainder: "0",
        buckets: [String(amount - fee)],
        payeeHash: "0x" + "55".repeat(32),
        payeeSetupHash: computePayeeSetupHash(body.payee_setup.account),
        rail: body.rail,
        currency: body.currency,
        minRate: body.min_rate,
        refundMetaAddressHash: computeRefundMetaAddressHash(body.refund_meta_address),
        expiresAt: String(NOW + 300),
      };
      opts.tamper?.(message);
      const quoteHash = digest("CashoutQuote", chainId, message);
      const permitMessage = {
        permitted: { token: message.originToken, amount: message.originAmount },
        spender: SPENDER,
        nonce: "42",
        deadline: message.expiresAt,
        witness: { orderId: message.orderId, recipient: RECIPIENT },
      };
      const permitDigest = hashTypedData({
        domain: { name: "Permit2", chainId, verifyingContract: PERMIT2_ADDRESS as Hex },
        types: Object.fromEntries(
          Object.entries(ORIGIN_PULL_V2_TYPES).map(([k, v]) => [k, v.map((f) => ({ ...f }))]),
        ),
        primaryType: "PermitWitnessTransferFrom",
        message: {
          permitted: { token: message.originToken as Hex, amount },
          spender: SPENDER as Hex,
          nonce: 42n,
          deadline: BigInt(message.expiresAt as string),
          witness: { orderId: message.orderId as Hex, recipient: RECIPIENT as Hex },
        },
      } as Parameters<typeof hashTypedData>[0]);
      const delegate = TRUSTED_7702_DELEGATES[chainId]![0]!;
      const op = {
        sender: body.stealth_address,
        nonce: "0x0",
        factory: EIP7702_FACTORY_MARKER,
        factoryData: "0x",
        eip7702Auth: { address: delegate, chainId: "0x" + chainId.toString(16), nonce: "0x0" },
        callData: encodeFunctionData({
          abi,
          functionName: "execute",
          args: [
            body.origin_token as Hex,
            0n,
            encodeFunctionData({
              abi,
              functionName: "approve",
              args: [PERMIT2_ADDRESS as Hex, amount],
            }),
          ],
        }),
        callGasLimit: "0x10000",
        verificationGasLimit: "0x10000",
        preVerificationGas: "0x10000",
        maxFeePerGas: "0x1",
        maxPriorityFeePerGas: "0x1",
        paymaster: "0x" + "88".repeat(20),
        paymasterVerificationGasLimit: "0x10000",
        paymasterPostOpGasLimit: "0x10000",
        paymasterData: "0x",
      };
      const executeMessage = {
        orderId: message.orderId,
        quoteHash,
        permitDigest,
        expiresAt: message.expiresAt,
      };
      const cancelMessage = { orderId: message.orderId, quoteHash, expiresAt: message.expiresAt };
      return {
        ok: true,
        data: {
          settlement_type: "peer_offramp",
          quote_id: message.quoteId as string,
          order_id: message.orderId as string,
          quote: {
            domain: domain(chainId),
            types: types("CashoutQuote"),
            primaryType: "CashoutQuote",
            message,
          },
          quote_hash: quoteHash,
          quote_signature: signCashoutDigest(quoteHash, QUOTE_KEY),
          approve: {
            kind: "eip7702",
            action: "approve_permit2",
            userOperation: op,
            userOpHash: computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, chainId),
            entryPoint: ENTRYPOINT_V08_ADDRESS,
            chainId,
            authorization: {
              chainId: String(chainId),
              address: delegate,
              nonce: "0",
              digest: computeEip7702AuthorizationHash({ chainId, address: delegate, nonce: 0 }),
            },
          },
          permit2: {
            typed_data: {
              domain: {
                name: "Permit2",
                chainId: String(chainId),
                verifyingContract: PERMIT2_ADDRESS,
              },
              types: Object.fromEntries(
                Object.entries(ORIGIN_PULL_V2_TYPES).map(([k, v]) => [k, v.map((f) => ({ ...f }))]),
              ),
              primaryType: "PermitWitnessTransferFrom",
              message: permitMessage,
            },
            pull_plan: {
              chain_id: String(chainId),
              owner: body.stealth_address,
              permit2: PERMIT2_ADDRESS,
              spender: SPENDER,
              token: body.origin_token,
              amount: body.origin_amount,
              nonce: "42",
              deadline: message.expiresAt as string,
              selector: ORIGIN_PULL_V2_SELECTOR,
              witness: { order_id: message.orderId as string, recipient: RECIPIENT },
            },
          },
          execute_challenge: {
            domain: domain(chainId),
            types: types("ExecuteCashout"),
            primaryType: "ExecuteCashout",
            message: executeMessage,
          },
          cancel_challenge: {
            domain: domain(chainId),
            types: types("CancelCashout"),
            primaryType: "CancelCashout",
            message: cancelMessage,
          },
        },
      };
    },
    async submit(body) {
      port.submits.push(body);
      return {
        ok: true,
        data:
          body.phase === "approve"
            ? // awaiting_approval spans both phases: execute waits for execution_ready.
              status("awaiting_approval", {
                status_token: "test-token",
                approval_state: "pending",
                execution_ready: false,
              })
            : status("funding", { status_token: "test-token", approval_state: "confirmed" }),
      };
    },
    async rails() {
      return { ok: true, data: TEST_RAILS_REPLY };
    },
    async status() {
      port.statusReads++;
      // Approval polls before execute; the order itself once executed.
      if (!port.submits.some((s) => s.phase === "execute")) {
        const approval = opts.approval ?? "confirmed";
        return {
          ok: true,
          data: status("awaiting_approval", {
            approval_state: approval,
            execution_ready: approval === "confirmed",
          }),
        };
      }
      return { ok: true, data: status("delivered", { approval_state: "confirmed" }) };
    },
    async cancel(body) {
      port.cancels.push(body);
      return { ok: true, data: status("cancelled") };
    },
  };
  return port;
}
