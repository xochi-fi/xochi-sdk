// Network-free checks. The end-to-end run is test/fork.test.ts.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ethers } from "ethers";
import {
  STEALTH_DERIVE_MESSAGE,
  computeStealthAddress,
  decodeErc20TransferExecute,
  deriveStealthKeys,
} from "@xochi/signer";
import { run } from "../src/cli.js";
import { encodeExecuteTransfer, recoverStealthKey } from "../src/common.js";
import { FORCE_INCLUSION } from "../src/constants.js";
import { forceInclusionCalldata } from "../src/force.js";
import { matchAnnouncement } from "../src/scan.js";

interface Vector {
  name: string;
  signature?: string;
  spending_priv?: string;
  viewing_priv?: string;
  spending_pub?: string;
  viewing_pub?: string;
  ephemeral_priv?: string;
  expected_stealth_address?: string;
  expected_ephemeral_pub?: string;
}

// The same file Riddler's fork test vendors as fixtures/xochi_sdk_stealth_vectors.json.
const vectors = JSON.parse(
  readFileSync(
    new URL("../../../packages/signer/test/vectors/stealth_vectors.json", import.meta.url),
    "utf8",
  ),
) as Vector[];
const byName = (name: string): Vector => vectors.find((v) => v.name === name)!;
const sigA = byName("sig-a");
const generate = byName("generate-sig-a");
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) }, out, err };
}

afterEach(() => {
  delete process.env.XOCHI_STEALTH_SIGNATURE;
  delete process.env.TEST_WALLET_KEY;
});

describe("keys", () => {
  it("without a key source, prints only the message to sign", async () => {
    const { io, out } = capture();
    const result = (await run(["keys"], io)) as { message: string };
    expect(result.message).toBe(STEALTH_DERIVE_MESSAGE);
    expect(out.join("")).not.toMatch(/spending/i);
  });

  it("recovers the vector's keys from its signature and prints the public half only", async () => {
    process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
    const { io, out } = capture();
    const result = (await run(["keys"], io)) as Record<string, string>;
    expect(result.spendingPubKey).toBe(sigA.spending_pub);
    expect(result.viewingPubKey).toBe(sigA.viewing_pub);
    expect(result.metaAddress).toBe(
      `st:eth:0x${sigA.spending_pub!.slice(2)}${sigA.viewing_pub!.slice(2)}`,
    );
    const printed = out.join("\n");
    expect(printed).not.toContain(sigA.spending_priv!.slice(2));
    expect(printed).not.toContain(sigA.viewing_priv!.slice(2));
    expect(printed).not.toContain(sigA.signature!.slice(2));
  });

  it("can sign the message locally from a wallet key in the environment", async () => {
    const wallet = ethers.Wallet.createRandom();
    process.env.TEST_WALLET_KEY = wallet.privateKey;
    const { io, out } = capture();
    const result = (await run(["keys", "--wallet-key-env", "TEST_WALLET_KEY"], io)) as Record<
      string,
      string
    >;
    const expected = deriveStealthKeys(await wallet.signMessage(STEALTH_DERIVE_MESSAGE));
    expect(result.spendingPubKey).toBe(expected.spendingPubKey);
    expect(out.join("")).not.toContain(wallet.privateKey.slice(2));
  });
});

describe("matching", () => {
  const keys = deriveStealthKeys(sigA.signature!);
  const settlement = computeStealthAddress(
    { spendingPubKey: sigA.spending_pub!, viewingPubKey: sigA.viewing_pub!, chainId: 8453 },
    generate.ephemeral_priv!,
  );
  const metadata = ethers.concat([
    ethers.toBeHex(settlement.viewTag, 1),
    "0xa9059cbb",
    USDC,
    ethers.toBeHex(1_000_000n, 32),
  ]);
  const announcement = {
    schemeId: 1,
    stealthAddress: settlement.stealthAddress,
    caller: ethers.ZeroAddress,
    ephemeralPubKey: settlement.ephemeralPubKey,
    metadata,
    blockNumber: 1,
    txHash: ethers.ZeroHash,
    logIndex: 0,
  };
  // The eip7702 matcher needs no chain read.
  const offline = {} as ethers.JsonRpcProvider;

  it("matches a 57-byte address(P') announcement as eip7702", async () => {
    expect(settlement.stealthAddress).toBe(generate.expected_stealth_address);
    const match = await matchAnnouncement(offline, 8453, announcement, keys);
    expect(match).toMatchObject({
      scheme: "eip7702",
      token: USDC.toLowerCase(),
      announcedAmount: "1000000",
    });
    expect(match!.account.toLowerCase()).toBe(generate.expected_stealth_address);
  });

  it("drops another wallet's payment at the view tag or the address", async () => {
    const other = deriveStealthKeys(byName("sig-b").signature!);
    expect(await matchAnnouncement(offline, 8453, announcement, other)).toBeNull();
    expect(settlement.viewTag).toBe(133);
    const wrongTag = { ...announcement, metadata: "0x00" + metadata.slice(4) };
    expect(await matchAnnouncement(offline, 8453, wrongTag, keys)).toBeNull();
  });

  it("recovers p' only for the address it controls", () => {
    const key = recoverStealthKey(keys, settlement.ephemeralPubKey, settlement.stealthAddress);
    expect(new ethers.Wallet(key.privateKey).address.toLowerCase()).toBe(settlement.stealthAddress);
    expect(() => recoverStealthKey(keys, settlement.ephemeralPubKey, USDC)).toThrow(
      /wrong wallet or wrong payment/,
    );
  });
});

describe("calldata", () => {
  it("builds the one claim call the signer's verifier accepts", () => {
    const to = ethers.Wallet.createRandom().address;
    const decoded = decodeErc20TransferExecute(encodeExecuteTransfer(USDC, to, 42n));
    expect(decoded).toMatchObject({ value: 0n, amount: 42n });
    expect(decoded.token.toLowerCase()).toBe(USDC.toLowerCase());
    expect(decoded.to.toLowerCase()).toBe(to.toLowerCase());
  });

  it("Arbitrum: sendL2Message(0x04 || signed L2 tx) to the delayed inbox", async () => {
    const wallet = ethers.Wallet.createRandom();
    const signed = await wallet.signTransaction({
      type: 2,
      chainId: 42161,
      nonce: 0,
      to: USDC,
      data: "0x",
      gasLimit: 100_000n,
      maxFeePerGas: 1n,
      maxPriorityFeePerGas: 1n,
    });
    const { l1To, data } = forceInclusionCalldata({ chainId: 42161, signedL2Tx: signed });
    expect(l1To).toBe(FORCE_INCLUSION[42161]!.address);
    const [message] = new ethers.Interface(["function sendL2Message(bytes)"]).decodeFunctionData(
      "sendL2Message",
      data,
    );
    expect(message).toBe(ethers.concat(["0x04", signed]));
    expect(() => forceInclusionCalldata({ chainId: 8453, signedL2Tx: signed })).toThrow();
  });

  it("Base: depositTransaction(token, 0, gas, false, transfer(to, amount)) to the portal", () => {
    const to = ethers.Wallet.createRandom().address;
    const { l1To, data } = forceInclusionCalldata({ chainId: 8453, token: USDC, to, amount: 7n });
    expect(l1To).toBe(FORCE_INCLUSION[8453]!.address);
    const args = new ethers.Interface([
      "function depositTransaction(address,uint256,uint64,bool,bytes)",
    ]).decodeFunctionData("depositTransaction", data);
    expect(String(args[0]).toLowerCase()).toBe(USDC.toLowerCase());
    expect(args[1]).toBe(0n);
    expect(args[3]).toBe(false);
    expect(args[4]).toBe(
      new ethers.Interface(["function transfer(address,uint256)"]).encodeFunctionData("transfer", [
        to,
        7n,
      ]),
    );
  });

  it("has no forced-inclusion route for other chains", () => {
    expect(() => forceInclusionCalldata({ chainId: 1, token: USDC, to: USDC, amount: 1n })).toThrow(
      /no L1 forced-inclusion route/,
    );
  });
});

describe("cli", () => {
  it("refuses a missing argument before touching any network", async () => {
    process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
    await expect(run(["claim", "eoa", "--chain-id", "8453"], capture().io)).rejects.toThrow(
      /--ephemeral-pub is required/,
    );
  });
});
