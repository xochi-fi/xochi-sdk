// Legacy `simple_account` payout: the funds sit in the counterfactual SimpleAccount
// `factory.getAddress(address(P'), salt)`. With no bundler and no paymaster, the caller is
// its own bundler:
//
//   1. `EntryPoint.depositTo(account)` from a funded EOA, prefunding the op's gas;
//   2. `EntryPoint.handleOps([op], beneficiary)` from the same EOA, where `op` deploys the
//      account (initCode) on its first use and calls execute(token, 0, transfer(to, amount)).
//
// The funder is a public edge into the account: use one unlinked to the recipient. Its gas
// comes back as the beneficiary; unused prefund stays as the account's EntryPoint deposit.
//
// The hash and signature come from `@xochi/signer`. The `handleOps` packing is local: the
// signer has no self-bundling helper (the venue bundles), and the fork test runs it on chain.

import { ethers } from "ethers";
import { computeUserOpHash, signUserOpHash, type UserOperationV08 } from "@xochi/signer";
import {
  ENTRYPOINT_V08_ADDRESS,
  SIMPLE_ACCOUNT_FACTORY,
  STEALTH_ACCOUNT_SALT,
  trustedFactories,
} from "./constants.js";
import { encodeExecuteTransfer, type StealthKey } from "./common.js";
import { counterfactualAddress, tokenBalance } from "./scan.js";

const PACKED_OP =
  "tuple(address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)";

export const ENTRYPOINT = new ethers.Interface([
  "function getNonce(address sender, uint192 key) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function depositTo(address account) payable",
  `function handleOps(${PACKED_OP}[] ops, address beneficiary)`,
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
]);
const FACTORY = new ethers.Interface([
  "function createAccount(address owner, uint256 salt) returns (address)",
]);

export interface LegacyClaimParams {
  provider: ethers.JsonRpcProvider;
  chainId: number;
  key: StealthKey;
  /** The counterfactual account the scan matched. */
  account: string;
  factory?: string;
  salt?: bigint;
  token: string;
  to: string;
  amount?: bigint;
  /** The EOA that sends both transactions and is repaid as beneficiary. */
  funder: string;
  verificationGasLimit?: bigint;
  callGasLimit?: bigint;
  preVerificationGas?: bigint;
}

export interface UnsignedTx {
  from: string;
  to: string;
  data: string;
  value: bigint;
}

export interface LegacyClaim {
  path: "legacy-handleops";
  chainId: number;
  account: string;
  owner: string;
  to: string;
  token: string;
  amount: bigint;
  deploys: boolean;
  userOpHash: string;
  userOperation: UserOperationV08;
  /** Omitted when the account's EntryPoint deposit already covers the op. */
  deposit: UnsignedTx | null;
  handleOps: UnsignedTx;
}

const word128 = (value: bigint): string => ethers.toBeHex(value, 16);

/** The v0.8 `PackedUserOperation` tuple `handleOps` takes. No paymaster here. */
function packOp(op: Required<Pick<UserOperationV08, "sender">> & UserOperationV08): unknown[] {
  const initCode =
    op.factory === undefined
      ? "0x"
      : ethers.concat([String(op.factory), String(op.factoryData ?? "0x")]);
  return [
    op.sender,
    BigInt(String(op.nonce)),
    initCode,
    op.callData,
    ethers.concat([
      word128(BigInt(String(op.verificationGasLimit))),
      word128(BigInt(String(op.callGasLimit))),
    ]),
    BigInt(String(op.preVerificationGas)),
    ethers.concat([
      word128(BigInt(String(op.maxPriorityFeePerGas))),
      word128(BigInt(String(op.maxFeePerGas))),
    ]),
    "0x",
    op.signature,
  ];
}

export async function buildLegacyClaim(params: LegacyClaimParams): Promise<LegacyClaim> {
  const { provider, chainId, key, token, to, funder } = params;
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(chainId)) {
    throw new Error(`RPC is on chain ${network.chainId}, not ${chainId}`);
  }
  const factory = params.factory ?? SIMPLE_ACCOUNT_FACTORY;
  if (!trustedFactories(chainId).some((f) => f.toLowerCase() === factory.toLowerCase())) {
    throw new Error(`factory ${factory} is not pinned for chain ${chainId}`);
  }
  const salt = params.salt ?? BigInt(STEALTH_ACCOUNT_SALT);
  const account = await counterfactualAddress(provider, factory, key.address, salt);
  if (account.toLowerCase() !== params.account.toLowerCase()) {
    throw new Error(`${key.address} owns ${account} under ${factory}, not ${params.account}`);
  }

  const amount = params.amount ?? (await tokenBalance(provider, token, account));
  if (amount === 0n) throw new Error(`${account} holds no ${token}: nothing to claim`);

  const deploys = (await provider.getCode(account)) === "0x";
  const read = async (fn: string, args: unknown[]): Promise<bigint> => {
    const data = await provider.call({
      to: ENTRYPOINT_V08_ADDRESS,
      data: ENTRYPOINT.encodeFunctionData(fn, args),
    });
    return BigInt(ENTRYPOINT.decodeFunctionResult(fn, data)[0]);
  };
  const nonce = await read("getNonce", [account, 0n]);

  const fees = await provider.getFeeData();
  if (fees.maxFeePerGas === null || fees.maxPriorityFeePerGas === null) {
    throw new Error("RPC returned no EIP-1559 fee data");
  }
  // Generous fixed limits: with no bundler to estimate, too low reverts and too high only
  // parks unused prefund in the account's deposit. Override with flags.
  const verificationGasLimit = params.verificationGasLimit ?? (deploys ? 500_000n : 150_000n);
  const callGasLimit = params.callGasLimit ?? 150_000n;
  const preVerificationGas = params.preVerificationGas ?? 0n;

  const op: UserOperationV08 & { sender: string } = {
    sender: account,
    nonce: ethers.toQuantity(nonce),
    ...(deploys
      ? {
          factory,
          factoryData: FACTORY.encodeFunctionData("createAccount", [key.address, salt]),
        }
      : {}),
    callData: encodeExecuteTransfer(token, to, amount),
    callGasLimit: ethers.toQuantity(callGasLimit),
    verificationGasLimit: ethers.toQuantity(verificationGasLimit),
    preVerificationGas: ethers.toQuantity(preVerificationGas),
    maxFeePerGas: ethers.toQuantity(fees.maxFeePerGas),
    maxPriorityFeePerGas: ethers.toQuantity(fees.maxPriorityFeePerGas),
  };
  const userOpHash = computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, chainId);
  op.signature = signUserOpHash(userOpHash, key.privateKey);

  const prefund = (verificationGasLimit + callGasLimit + preVerificationGas) * fees.maxFeePerGas;
  const deposited = await read("balanceOf", [account]);

  return {
    path: "legacy-handleops",
    chainId,
    account,
    owner: key.address,
    to,
    token,
    amount,
    deploys,
    userOpHash,
    userOperation: op,
    deposit:
      deposited >= prefund
        ? null
        : {
            from: funder,
            to: ENTRYPOINT_V08_ADDRESS,
            data: ENTRYPOINT.encodeFunctionData("depositTo", [account]),
            value: prefund - deposited,
          },
    handleOps: {
      from: funder,
      to: ENTRYPOINT_V08_ADDRESS,
      data: ENTRYPOINT.encodeFunctionData("handleOps", [[packOp(op)], funder]),
      value: 0n,
    },
  };
}

/** Sends deposit then handleOps from `funder`, and reads the op's outcome from the log. */
export async function broadcastLegacyClaim(
  provider: ethers.JsonRpcProvider,
  funder: ethers.Wallet,
  claim: LegacyClaim,
): Promise<{ depositTx: string | null; handleOpsTx: string; success: boolean }> {
  const signer = funder.connect(provider);
  if (signer.address.toLowerCase() !== claim.handleOps.from.toLowerCase()) {
    throw new Error(
      `funder key is ${signer.address}, the claim was built for ${claim.handleOps.from}`,
    );
  }
  let depositTx: string | null = null;
  if (claim.deposit) {
    const sent = await signer.sendTransaction({
      to: claim.deposit.to,
      data: claim.deposit.data,
      value: claim.deposit.value,
    });
    const receipt = await sent.wait();
    if (receipt?.status !== 1) throw new Error(`depositTo reverted: ${sent.hash}`);
    depositTx = sent.hash;
  }
  const sent = await signer.sendTransaction({ to: claim.handleOps.to, data: claim.handleOps.data });
  const receipt = await sent.wait();
  if (receipt?.status !== 1) throw new Error(`handleOps reverted: ${sent.hash}`);
  const event = receipt.logs
    .map((log) => {
      try {
        return ENTRYPOINT.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((parsed) => parsed?.name === "UserOperationEvent");
  return { depositTx, handleOpsTx: sent.hash, success: Boolean(event?.args.success) };
}
