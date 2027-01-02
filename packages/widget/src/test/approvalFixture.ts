import {
  concatHex,
  encodeAbiParameters,
  parseAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  erc20Abi,
  numberToHex,
  pad,
  zeroAddress,
  type Hex,
  type Address,
} from "viem";
import {
  entryPoint07Abi,
  entryPoint07Address,
  getUserOperationHash,
  toPackedUserOperation,
} from "viem/account-abstraction";
import { peerConfiguration } from "../ramp/peer/discovery.js";
import { createDefaultMakerReads, type MakerPublicClient } from "../ramp/peer/liveReads.js";

export function approvalFixture(
  owner: Address,
  hash: Hex,
  time = Date.now(),
  {
    fee = 2000n,
    approvalData,
    target,
    collector = "0x942f9CE5D9a33a82F88D233AEb3292E680230348",
    paymaster = "0xBB928A44c681f57fb5fE7C13e6D1e014d92a1251",
    single = false,
  }: {
    fee?: bigint;
    approvalData?: Hex;
    target?: Address;
    collector?: Address;
    paymaster?: Address;
    single?: boolean;
  } = {},
) {
  const { escrow, settlement } = peerConfiguration();
  const spender = escrow as Address,
    token = settlement.asset_id as Address;
  const amount = 25000000n;
  const plan = {
    chainId: 8453,
    to: token,
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
  };
  const bundler = "0x1111111111111111111111111111111111111111";
  const userOperation = {
    sender: owner,
    ...(paymaster !== zeroAddress
      ? {
          paymaster,
          paymasterVerificationGasLimit: 50000n,
          paymasterPostOpGasLimit: 30000n,
          paymasterData: "0x1234" as Hex,
        }
      : {}),
    nonce: 17n,
    callData: single
      ? concatHex([
          "0xb61d27f6",
          encodeAbiParameters(parseAbiParameters("address,uint256,bytes"), [token, 0n, plan.data]),
        ])
      : concatHex([
          "0xabc5345e",
          encodeAbiParameters(parseAbiParameters("(address,uint256,bytes)[]"), [
            [
              [target ?? token, 0n, approvalData ?? plan.data],
              [
                token,
                0n,
                encodeFunctionData({
                  abi: erc20Abi,
                  functionName: "transfer",
                  args: [collector, fee],
                }),
              ],
            ],
          ]),
        ]),
    signature: "0x" as Hex,
    callGasLimit: 100000n,
    verificationGasLimit: 200000n,
    preVerificationGas: 50000n,
    maxFeePerGas: 100000n,
    maxPriorityFeePerGas: 1000n,
  };
  const op = toPackedUserOperation(userOperation);
  const userOpHash = getUserOperationHash({
    entryPointAddress: entryPoint07Address,
    entryPointVersion: "0.7",
    chainId: 8453,
    userOperation,
  });
  const input = (ops = [op]) =>
    encodeFunctionData({ abi: entryPoint07Abi, functionName: "handleOps", args: [ops, bundler] });
  const mined = { blockHash: pad("0xab"), blockNumber: 42n, transactionIndex: 1 };
  const tx = {
    ...mined,
    hash,
    from: bundler as Address,
    to: entryPoint07Address as Address,
    input: input(),
    value: 0n,
    chainId: 8453,
  };
  const word = (n: bigint) => numberToHex(n, { size: 32 });
  function log(address: Address, topics: Hex[], data: Hex, logIndex: number) {
    return { ...mined, address, topics, data, logIndex, removed: false, transactionHash: hash };
  }
  const before = log(
    entryPoint07Address,
    encodeEventTopics({ abi: entryPoint07Abi, eventName: "BeforeExecution" }) as Hex[],
    "0x",
    5,
  );
  const approval = log(
    token,
    encodeEventTopics({ abi: erc20Abi, eventName: "Approval", args: { owner, spender } }) as Hex[],
    word(amount),
    6,
  );
  const transfer = log(
    token,
    encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: owner, to: collector },
    }) as Hex[],
    word(fee),
    7,
  );
  const event = log(
    entryPoint07Address,
    encodeEventTopics({
      abi: entryPoint07Abi,
      eventName: "UserOperationEvent",
      args: { sender: owner, userOpHash, paymaster },
    }) as Hex[],
    ("0x" + [17n, 1n, 34567n, 345n].map((n) => word(n).slice(2)).join("")) as Hex,
    8,
  );
  const receipt = {
    ...mined,
    transactionHash: hash,
    status: "success",
    from: bundler as Address,
    to: entryPoint07Address as Address,
    logs: single
      ? [before, approval, { ...event, logIndex: 7 }]
      : [before, approval, transfer, event],
  };
  const block = {
    hash: mined.blockHash,
    number: mined.blockNumber,
    transactions: [pad("0xff"), hash],
    timestamp: BigInt(Math.floor(time / 1000)),
  };
  const state = { allowance: amount, chain: 8453 };
  const client = {
    withSignal: () => client,
    getChainId: async () => state.chain,
    getBlockNumber: async () => 43n,
    getBlock: async () => block,
    getTransaction: async () => tx,
    getTransactionReceipt: async () => receipt,
    readContract: async () => state.allowance,
  } as unknown as MakerPublicClient;
  const { reads, rebuild } = createDefaultMakerReads({
    publicClient: client,
    wallet: owner,
    registered: () => undefined,
    now: () => time,
  });
  return {
    reads,
    rebuild,
    client,
    state,
    plan,
    tx,
    receipt,
    block,
    input,
    op,
    before,
    approval,
    transfer,
    event,
    attempt: { claimedAt: time, amount: String(amount) },
  };
}
