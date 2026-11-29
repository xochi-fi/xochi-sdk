// Generator for ../eip7702-claim-vectors.json: viem's EntryPoint v0.8 userOpHash with
// an EIP-7702 authorization, its authorization digest and signature, for a claim op
// spending the ScopeLift vectors' address(P'). NOT run by CI: the derived fields come
// from an implementation this repo cannot edit.
//
//   node packages/signer/test/vectors/generators/eip7702-claim-vectors.mjs \
//     > packages/signer/test/vectors/eip7702-claim-vectors.json
import { encodeFunctionData, parseAbi, getAddress } from "viem";
import { hashAuthorization } from "viem/utils";
import { getUserOperationHash } from "viem/account-abstraction";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
const sl = JSON.parse(readFileSync(new URL("../scopelift-stealth-vectors.json", import.meta.url), "utf8")).vectors;
const ENTRYPOINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108";
const DELEGATE = "0xe6Cae83BdE06E4c305530e199D7217f42808555B";
const USDC = { 1: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" };
const RECIPIENT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const abi = parseAbi(["function execute(address,uint256,bytes)", "function transfer(address,uint256)"]);
const cases = [
  { name: "first-claim-mainnet", v: sl[0], chainId: 1, authorize: true, nonce: 0n },
  { name: "first-claim-base", v: sl[1], chainId: 8453, authorize: true, nonce: 0n },
  { name: "delegated-claim-mainnet", v: sl[0], chainId: 1, authorize: false, nonce: 1n },
];
const out = [];
for (const c of cases) {
  const account = privateKeyToAccount(c.v.stealth_priv);
  const amount = BigInt(c.v.parsed_metadata.amount);
  const callData = encodeFunctionData({ abi, functionName: "execute", args: [USDC[c.chainId], 0n, encodeFunctionData({ abi, functionName: "transfer", args: [RECIPIENT, amount] })] });
  const authorization = c.authorize ? { address: DELEGATE, chainId: c.chainId, nonce: 0 } : undefined;
  const userOperation = {
    sender: account.address,
    nonce: c.nonce,
    ...(c.authorize ? { factory: "0x7702000000000000000000000000000000000000", factoryData: "0x" } : {}),
    callData,
    callGasLimit: 80000n,
    verificationGasLimit: 120000n,
    preVerificationGas: 60000n,
    maxFeePerGas: 3000000000n,
    maxPriorityFeePerGas: 1000000000n,
    paymaster: "0x777777777777AeC03fd955926DbF81597e66834C",
    paymasterVerificationGasLimit: 50000n,
    paymasterPostOpGasLimit: 1n,
    paymasterData: "0x0102030405",
    signature: "0x",
    ...(authorization ? { authorization } : {}),
  };
  const userOpHash = getUserOperationHash({ chainId: c.chainId, entryPointAddress: ENTRYPOINT, entryPointVersion: "0.8", userOperation });
  let auth = null;
  if (authorization) {
    const signed = await account.signAuthorization({ contractAddress: DELEGATE, chainId: c.chainId, nonce: 0 });
    auth = { hash: hashAuthorization({ contractAddress: DELEGATE, chainId: c.chainId, nonce: 0 }), r: signed.r, s: signed.s, yParity: signed.yParity };
  }
  const hex = (x) => "0x" + x.toString(16);
  out.push({
    name: c.name,
    chain_id: c.chainId,
    stealth_priv: c.v.stealth_priv,
    stealth_address: getAddress(c.v.stealth_address),
    recipient: RECIPIENT,
    token: USDC[c.chainId],
    amount: amount.toString(),
    user_operation: {
      sender: account.address,
      nonce: hex(c.nonce),
      ...(c.authorize ? { factory: userOperation.factory, factoryData: "0x", eip7702Auth: { address: DELEGATE, chainId: hex(c.chainId), nonce: "0x0" } } : {}),
      callData,
      callGasLimit: hex(80000n), verificationGasLimit: hex(120000n), preVerificationGas: hex(60000n),
      maxFeePerGas: hex(3000000000n), maxPriorityFeePerGas: hex(1000000000n),
      paymaster: userOperation.paymaster, paymasterVerificationGasLimit: hex(50000n), paymasterPostOpGasLimit: "0x1", paymasterData: "0x0102030405",
      signature: "0x",
    },
    user_op_hash: userOpHash,
    authorization: auth,
  });
}
console.log(JSON.stringify({ source: "viem@2.57.7 getUserOperationHash (entryPointVersion 0.8, authorization), hashAuthorization, LocalAccount.signAuthorization", entry_point: ENTRYPOINT, delegate: DELEGATE, vectors: out }, null, 2));
