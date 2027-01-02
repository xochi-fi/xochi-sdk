import {
  parseAbi,
  type Hex,
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  numberToHex,
  pad,
  toEventSelector,
  zeroAddress,
  type Address,
} from "viem";
import {
  entryPoint07Abi,
  entryPoint07Address,
  getUserOperationHash,
  type UserOperation,
  toUserOperation,
} from "viem/account-abstraction";
import type { MakerChainReceipt, MakerChainTransaction, MakerPublicClient } from "./liveReads.js";
import type { MakerPreparedTransaction, ApprovalAttempt } from "./offramp.js";

// Ambire deployment pins, Base only. The optional second call must match both.
// https://github.com/AmbireTech/ambire-common/blob/65ad24c53623bba0464b66930750e87c40bc43a5/src/consts/addresses.ts#L1
// https://github.com/AmbireTech/ambire-common/blob/65ad24c53623bba0464b66930750e87c40bc43a5/src/consts/deploy.ts#L10-L12
export const feeCollector = "0x942f9CE5D9a33a82F88D233AEb3292E680230348";
export const ambirePaymaster = "0xBB928A44c681f57fb5fE7C13e6D1e014d92a1251";
const before = toEventSelector("BeforeExecution()");
const completed = toEventSelector(
  "UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)",
);
const approval = toEventSelector("Approval(address,address,uint256)");
const transfer = toEventSelector("Transfer(address,address,uint256)");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const word = (n: bigint) => numberToHex(n, { size: 32 });
const bytes32 = /^0x[0-9a-f]{64}$/i;

export async function minedBlock(
  client: MakerPublicClient,
  hash: string,
  tx: MakerChainTransaction,
  receipt: MakerChainReceipt,
  attempt: ApprovalAttempt,
  now: number,
) {
  if (
    !client.getBlock ||
    tx.chainId !== 8453 ||
    tx.value !== 0n ||
    !same(receipt.transactionHash, hash) ||
    !bytes32.test(hash) ||
    !tx.hash ||
    !same(tx.hash, hash) ||
    !tx.blockHash ||
    !bytes32.test(tx.blockHash) ||
    !receipt.blockHash ||
    !same(tx.blockHash, receipt.blockHash) ||
    typeof receipt.blockNumber !== "bigint" ||
    receipt.blockNumber <= 0n ||
    tx.blockNumber !== receipt.blockNumber ||
    tx.transactionIndex == null ||
    tx.transactionIndex < 0 ||
    !Number.isSafeInteger(tx.transactionIndex) ||
    tx.transactionIndex !== receipt.transactionIndex ||
    !tx.to ||
    !receipt.to ||
    !same(receipt.to, tx.to) ||
    !receipt.from ||
    !same(receipt.from, tx.from) ||
    !Number.isSafeInteger(attempt.claimedAt) ||
    attempt.claimedAt <= 0
  )
    return;
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  // Bound mining time relative to the handoff. A later status read has no expiry.
  const start = BigInt(Math.floor(attempt.claimedAt / 1000));
  if (
    !block.hash ||
    !same(block.hash, tx.blockHash) ||
    block.number !== receipt.blockNumber ||
    typeof block.timestamp !== "bigint" ||
    block.timestamp < start ||
    block.timestamp > start + 1800n ||
    block.timestamp > BigInt(Math.floor(now / 1000) + 5)
  )
    return;
  return block;
}

// The one successful operation and its exact execution interval. Validation
// logs and logs after UserOperationEvent cannot establish a wallet action.
export function walletOperation(
  hash: string,
  tx: MakerChainTransaction,
  receipt: MakerChainReceipt,
  owner: Address,
) {
  if (
    receipt.status !== "success" ||
    !tx.to ||
    !tx.blockHash ||
    !same(tx.to, entryPoint07Address) ||
    tx.input.length > 262146 ||
    receipt.logs.length > 256
  )
    return;
  // Accept only one operation. Otherwise even a matching receipt-wide Approval
  // could belong to another execution or to bundle validation.
  const call = decodeFunctionData({ abi: entryPoint07Abi, data: tx.input });
  if (
    call.functionName !== "handleOps" ||
    call.args[0].length !== 1 ||
    !same(
      encodeFunctionData({ abi: entryPoint07Abi, functionName: "handleOps", args: call.args }),
      tx.input,
    )
  )
    return;
  const op = call.args[0][0];
  if (!same(op.sender, owner)) return;
  // viem unpacks the operation here. Its generic defaults to the input shape.
  const userOperation = toUserOperation<Omit<UserOperation<"0.7">, "authorization">>(op);
  const opHash = getUserOperationHash({
    entryPointAddress: entryPoint07Address,
    entryPointVersion: "0.7",
    chainId: 8453,
    userOperation,
  });
  const sender = pad(owner).toLowerCase();
  let phase: "validation" | "execution" | "done" = "validation";
  let start = -1,
    end = -1;
  let index = -1;

  for (const log of receipt.logs) {
    if (
      log.removed !== false ||
      !log.transactionHash ||
      !same(log.transactionHash, hash) ||
      !log.blockHash ||
      !same(log.blockHash, tx.blockHash) ||
      log.blockNumber !== receipt.blockNumber ||
      log.transactionIndex !== tx.transactionIndex ||
      log.logIndex == null ||
      !Number.isSafeInteger(log.logIndex) ||
      log.logIndex <= index
    )
      return;
    index = log.logIndex;
    const topics = log.topics.map((t) => t.toLowerCase());
    const data = log.data.toLowerCase();
    if (same(log.address, entryPoint07Address)) {
      if (topics[0] === before) {
        if (phase !== "validation" || topics.length !== 1 || data !== "0x") return;
        phase = "execution";
        start = log.logIndex;
      } else if (topics[0] === completed) {
        if (
          phase !== "execution" ||
          topics.length !== 4 ||
          topics[1] !== opHash ||
          topics[2] !== sender ||
          topics[3] !== pad(userOperation.paymaster ?? zeroAddress).toLowerCase() ||
          !/^0x[0-9a-f]{256}$/.test(data) ||
          !data.startsWith(word(op.nonce) + word(1n).slice(2))
        )
          return;
        phase = "done";
        end = log.logIndex;
      }
    }
  }
  if (phase !== "done") return;
  return { start, end, op, userOperation };
}

// The private claim supplies the amount and earliest possible inclusion time.
// A pasted hash is only a lookup key. Never infer a new claim from chain activity.
export async function approvalEvidence(
  client: MakerPublicClient,
  hash: string,
  tx: MakerChainTransaction,
  receipt: MakerChainReceipt,
  expected: MakerPreparedTransaction,
  attempt: ApprovalAttempt,
  owner: Address,
  token: Address,
  spender: Address,
  now: number,
): Promise<"direct" | "wrapped" | undefined> {
  const amount = BigInt(attempt.amount);
  if (
    !tx.to ||
    amount <= 0n ||
    expected.chainId !== 8453 ||
    tx.value !== 0n ||
    expected.value !== 0n ||
    !same(expected.to, token) ||
    !same(
      expected.data,
      encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
    )
  )
    return;
  if (!(await minedBlock(client, hash, tx, receipt, attempt, now))) return;
  if (same(tx.from, owner) && same(tx.to, token) && same(tx.input, expected.data)) return "direct";
  const operation = walletOperation(hash, tx, receipt, owner);
  if (!operation) return;
  const { op, userOperation, start, end } = operation;
  const sender = pad(owner).toLowerCase();
  let approved = false;
  let payment: Hex | undefined;
  for (const log of receipt.logs) {
    const topics = log.topics.map((t) => t.toLowerCase()),
      data = log.data.toLowerCase();
    if (!same(log.address, token)) continue;
    if (topics[0] === approval) {
      if (
        approved ||
        log.logIndex! <= start ||
        log.logIndex! >= end ||
        topics.length !== 3 ||
        topics[1] !== sender ||
        topics[2] !== pad(spender).toLowerCase() ||
        data !== word(amount)
      )
        return;
      approved = true;
    }
    if (topics[0] === transfer) {
      if (
        !approved ||
        log.logIndex! >= end ||
        payment ||
        topics.length !== 3 ||
        topics[1] !== sender ||
        topics[2] !== pad(feeCollector).toLowerCase() ||
        !userOperation.paymaster ||
        !same(userOperation.paymaster, ambirePaymaster) ||
        !bytes32.test(data)
      )
        return;
      if (BigInt(data) <= 0n || BigInt(data) >= amount) return;
      payment = encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [feeCollector, BigInt(data)],
      });
    }
  }
  if (!approved) return;
  // Match every inner call, including an optional separate token payment.
  // Never infer its purpose or count it as a deposit.
  const calls: [Address, bigint, Hex][] = [[token, 0n, expected.data]];
  if (payment) calls.push([token, 0n, payment]);
  const batch = encodeFunctionData({
    abi: parseAbi(["function executeBySender((address,uint256,bytes)[])"]),
    functionName: "executeBySender",
    args: [calls],
  });
  if (same(op.callData, batch)) return "wrapped";
  if (
    !payment &&
    same(
      op.callData,
      encodeFunctionData({
        abi: parseAbi(["function execute(address,uint256,bytes)"]),
        functionName: "execute",
        args: calls[0],
      }),
    )
  )
    return "wrapped";
  return;
}
