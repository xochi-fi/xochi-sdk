// Network-free checks. The end-to-end run is test/fork.test.ts.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ethers } from "ethers";
import {
  STEALTH_DERIVE_MESSAGE,
  computeStealthAddress,
  decodeErc20TransferExecute,
  deriveStealthIdentityV2,
  deriveStealthKeys,
  exportStealthSeedBackup,
  generateStealthRecoveryCode,
  sealStealthSeed,
} from "@xochi/signer";
import { provider, run, runCli } from "../src/cli.js";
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
  delete process.env.TEST_FUNDER_KEY;
  delete process.env.TEST_RECOVERY_CODE;
});

// The first vector of @xochi/spec stealth-identity.json.
const spec = JSON.parse(
  readFileSync(
    new URL("../../../packages/spec/conformance/stealth-identity.json", import.meta.url),
    "utf8",
  ),
) as { vectors: { master_secret: string; spending_pub_key: string; viewing_pub_key: string }[] };
const V2 = spec.vectors[0]!;

async function v2Backup(): Promise<{ path: string; code: string }> {
  const code = generateStealthRecoveryCode();
  const envelope = await sealStealthSeed(ethers.getBytes(V2.master_secret), {
    kind: "recovery-code",
    code,
  });
  const path = join(mkdtempSync(join(tmpdir(), "xsc-")), "backup.json");
  writeFileSync(path, exportStealthSeedBackup([envelope]));
  return { path, code };
}

describe("private key input errors", () => {
  const marker = "SYNTHETIC_PRIVATE_INPUT_MUST_NOT_LEAK";

  it.each([
    ["TEST_WALLET_KEY", ["keys", "--wallet-key-env", "TEST_WALLET_KEY"]],
    [
      "TEST_FUNDER_KEY",
      [
        "claim",
        "legacy",
        "--signature-env",
        "XOCHI_STEALTH_SIGNATURE",
        "--chain-id",
        "8453",
        "--rpc",
        "http://127.0.0.1:1",
        "--ephemeral-pub",
        generate.expected_ephemeral_pub!,
        "--stealth-address",
        generate.expected_stealth_address!,
        "--token",
        USDC,
        "--to",
        USDC,
        "--amount",
        "1",
        "--account",
        USDC,
        "--funder-key-env",
        "TEST_FUNDER_KEY",
      ],
    ],
  ])("redacts malformed input from %s", async (env, args) => {
    process.env[env] = marker;
    process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
    const { io, out, err } = capture();
    expect(await runCli(args, io)).toBe(2);
    expect(out).toEqual([]);
    expect(err[0]).toBe(`error: env ${env} must hold a valid private key`);
    expect([...out, ...err].join("\n")).not.toContain(marker);
  });
});

describe("keys", () => {
  it("without a key source, prints only how to get one", async () => {
    const { io, out } = capture();
    const result = (await run(["keys"], io)) as Record<string, string>;
    expect(result.v1_legacy_message).toBe(STEALTH_DERIVE_MESSAGE);
    expect(result.v2).toMatch(/--backup-file/);
    expect(out.join("")).not.toMatch(/spending/i);
  });

  it("never reads a signature from the environment by default", async () => {
    process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
    const { io, out } = capture();
    const result = (await run(["keys"], io)) as Record<string, string>;
    expect(result.spendingPubKey).toBeUndefined();
    expect(out.join("")).not.toContain(sigA.spending_pub!.slice(2));
    await expect(
      run(["scan", "--chain-id", "8453", "--rpc", "http://127.0.0.1:1"], capture().io),
    ).rejects.toThrow(/no key source/);
  });

  it("recovers the vector's keys from a named env var and prints the public half only", async () => {
    process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
    const { io, out } = capture();
    const result = (await run(
      ["keys", "--signature-env", "XOCHI_STEALTH_SIGNATURE"],
      io,
    )) as Record<string, string>;
    expect(result.identity).toBe("v1 (legacy)");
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

  it("asks for the signature at a hidden prompt when run in a terminal", async () => {
    const { io } = capture();
    const questions: string[] = [];
    const prompt = async (q: string) => {
      questions.push(q);
      return sigA.signature! + "\n";
    };
    const result = (await run(["keys"], { ...io, prompt })) as Record<string, string>;
    expect(questions).toEqual(["v1 signature (hidden): "]);
    expect(result.spendingPubKey).toBe(sigA.spending_pub);
  });

  it("reads the signature from stdin with --signature-stdin", async () => {
    const { io } = capture();
    const readStdin = async () => sigA.signature! + "\n";
    const result = (await run(["keys", "--signature-stdin"], { ...io, readStdin })) as Record<
      string,
      string
    >;
    expect(result.spendingPubKey).toBe(sigA.spending_pub);
  });

  it("refuses two key sources", async () => {
    process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
    await expect(
      run(
        ["keys", "--signature-env", "XOCHI_STEALTH_SIGNATURE", "--signature-file", "/dev/null"],
        capture().io,
      ),
    ).rejects.toThrow(/name one key source/);
  });

  it("v2: opens a seed backup with the recovery code from a named env var", async () => {
    const { path, code } = await v2Backup();
    process.env.TEST_RECOVERY_CODE = code;
    const { io, out } = capture();
    const result = (await run(
      ["keys", "--backup-file", path, "--recovery-code-env", "TEST_RECOVERY_CODE"],
      io,
    )) as Record<string, string>;
    expect(result.identity).toBe("v2");
    expect(result.spendingPubKey).toBe(V2.spending_pub_key);
    expect(result.viewingPubKey).toBe(V2.viewing_pub_key);
    const keys = deriveStealthIdentityV2(ethers.getBytes(V2.master_secret)).keys;
    expect(out.join("\n")).not.toContain(ethers.hexlify(keys.spendingKey).slice(2));
    expect(out.join("\n")).not.toContain(code);
  });

  it("v2: asks for the recovery code at a hidden prompt, and refuses a wrong one", async () => {
    const { path, code } = await v2Backup();
    const { io } = capture();
    const result = (await run(["keys", "--backup-file", path], {
      ...io,
      prompt: async () => code,
    })) as Record<string, string>;
    expect(result.spendingPubKey).toBe(V2.spending_pub_key);
    await expect(
      run(["keys", "--backup-file", path], {
        ...io,
        prompt: async () => generateStealthRecoveryCode(),
      }),
    ).rejects.toThrow(/unwrap_failed/);
    await expect(run(["keys", "--backup-file", path], io)).rejects.toThrow(/--recovery-code-env/);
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
    await expect(
      run(
        ["claim", "eoa", "--chain-id", "8453", "--signature-env", "XOCHI_STEALTH_SIGNATURE"],
        capture().io,
      ),
    ).rejects.toThrow(/--ephemeral-pub is required/);
  });
});

describe("provider", () => {
  it.each([1, 137, 4663, 8453, 42161, 84532])(
    "reads fees on chain %i only from the RPC it was given",
    async (chainId) => {
      const rpc = provider("http://127.0.0.1:1", chainId);
      const network = await rpc.getNetwork();
      rpc.destroy();
      expect(network.chainId).toBe(BigInt(chainId));
      expect(network.plugins).toEqual([]);
    },
  );
});
