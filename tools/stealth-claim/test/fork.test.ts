// End to end on Base (8453) and Arbitrum One (42161) forks, against Riddler's item 416 fork fixture
// (axol-io/Riddler `test/fork/xochi/`, PR #1603): the same recipient keys (`sig-a` from
// `fixtures/xochi_sdk_stealth_vectors.json`), the same test VerifyingPaymaster v0.8
// (`fixtures/verifying_paymaster_v08.json`), anvil `--hardfork prague` and an Alto bundler.
//
// Off unless STEALTH_CLAIM_FORK=1. Stack per chain (see this package's README "Tests"):
//   anvil --port 18559 --fork-url $BASE_RPC --chain-id 8453 --hardfork prague --auto-impersonate
//   alto run --entrypoints 0x4337…f108 --rpc-url http://127.0.0.1:18559 --port 14338 …
//   (Arbitrum: ARB_ANVIL_URL and ARB_ALTO_URL, run only when set)
//   RIDDLER_FORK_FIXTURES=<dir holding the two fixture files>
//
// Roles (anvil keys, none real): #0 payer (stands in for Riddler's settlement wallet),
// #1/#4 Alto, #2 paymaster signer, #3 the "unlinked" gas funder.

import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ethers } from "ethers";
import {
  computeStealthAddress,
  deriveStealthKeys,
  deriveStealthOwner,
  encodeStandardAnnouncementMetadata,
  restealthDestination,
} from "@xochi/signer";
import { run } from "../src/cli.js";
import {
  ENTRYPOINT_V08_ADDRESS,
  ERC5564_ANNOUNCER,
  SIMPLE_ACCOUNT_FACTORY,
  trustedDelegates,
} from "../src/constants.js";
import { counterfactualAddress, tokenBalance, type ScanResult } from "../src/scan.js";
import { DUMMY_SIGNATURE, broadcastUserOpClaim, type UserOpClaim } from "../src/userop.js";

const ENABLED = process.env.STEALTH_CLAIM_FORK === "1";
const FIXTURES = process.env.RIDDLER_FORK_FIXTURES ?? "";
// Native USDC (FiatTokenV2_2) keeps balances at slot 9 on both chains.
const USDC_BALANCE_SLOT = 9n;

interface ForkChain {
  name: string;
  chainId: number;
  usdc: string;
  rpc: string;
  bundler: string;
}

const CHAINS: ForkChain[] = [
  {
    name: "Base",
    chainId: 8453,
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    rpc: process.env.ANVIL_URL ?? "http://127.0.0.1:18559",
    bundler: process.env.ALTO_URL ?? "http://127.0.0.1:14338",
  },
  ...(process.env.ARB_ANVIL_URL && process.env.ARB_ALTO_URL
    ? [
        {
          name: "Arbitrum One",
          chainId: 42161,
          usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
          rpc: process.env.ARB_ANVIL_URL,
          bundler: process.env.ARB_ALTO_URL,
        },
      ]
    : []),
];

const PAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PAYMASTER_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const FUNDER_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";

const PACKED_OP =
  "tuple(address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)";
const PAYMASTER = new ethers.Interface([
  `function getHash(${PACKED_OP} userOp, uint48 validUntil, uint48 validAfter) view returns (bytes32)`,
  "function deposit() payable",
]);
const ANNOUNCER = new ethers.Interface([
  "function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)",
]);
const ERC20 = new ethers.Interface(["function transfer(address,uint256) returns (bool)"]);

interface Vector {
  name: string;
  signature?: string;
  spending_priv?: string;
  viewing_priv?: string;
  spending_pub?: string;
  viewing_pub?: string;
}

let vectors: Vector[] = [];
const out: string[] = [];
const io = { out: (t: string) => out.push(t), err: () => {} };
// The tool has no default key source: every call names the fixture's env var.
const cli = (argv: string[]) =>
  run([...argv, "--signature-env", "XOCHI_STEALTH_SIGNATURE"], io) as Promise<
    Record<string, unknown>
  >;
const fresh = () => ethers.Wallet.createRandom().address;

function forkSuite(cfg: ForkChain): void {
  const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, {
    staticNetwork: true,
    cacheTimeout: -1,
  });
  const payer = new ethers.Wallet(PAYER_KEY, provider);
  const funder = new ethers.Wallet(FUNDER_KEY, provider);

  let sigA: Vector;
  let paymaster = "";
  let server: Server;
  let paymasterUrl = "";
  let fromBlock = 0;

  async function send(
    wallet: ethers.Wallet,
    tx: ethers.TransactionRequest,
  ): Promise<ethers.TransactionReceipt> {
    const receipt = await (await wallet.sendTransaction(tx)).wait();
    if (receipt?.status !== 1) throw new Error("tx reverted");
    return receipt;
  }

  async function dealUsdc(holder: string, amount: bigint): Promise<void> {
    const slot = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [holder, USDC_BALANCE_SLOT]),
    );
    await provider.send("anvil_setStorageAt", [cfg.usdc, slot, ethers.toBeHex(amount, 32)]);
  }

  const word128 = (v: string | undefined): string => ethers.toBeHex(BigInt(v ?? 0), 16);

  /** A minimal ERC-7677 service over the test VerifyingPaymaster: what Pimlico does on mainnet. */
  function startPaymasterService(): Promise<string> {
    const validUntil = Math.floor(Date.now() / 1000) + 3600;
    const timestamps = ethers.AbiCoder.defaultAbiCoder().encode(
      ["uint48", "uint48"],
      [validUntil, 0],
    );
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", async () => {
        const { id, method, params } = JSON.parse(body);
        const reply = (result: unknown) => res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
        try {
          if (method === "pm_getPaymasterStubData") {
            return reply({
              paymaster,
              paymasterData: ethers.concat([timestamps, DUMMY_SIGNATURE]),
              paymasterVerificationGasLimit: "0x30000",
              paymasterPostOpGasLimit: "0x0",
            });
          }
          if (method === "pm_getPaymasterData") {
            const op = params[0];
            // The raw initCode (the 0x7702 marker for a 7702 op), as the paymaster hashes it.
            const initCode = op.factory
              ? ethers.concat([op.factory, op.factoryData ?? "0x"])
              : "0x";
            const packed = [
              op.sender,
              BigInt(op.nonce),
              initCode,
              op.callData,
              ethers.concat([word128(op.verificationGasLimit), word128(op.callGasLimit)]),
              BigInt(op.preVerificationGas),
              ethers.concat([word128(op.maxPriorityFeePerGas), word128(op.maxFeePerGas)]),
              ethers.concat([
                paymaster,
                word128(op.paymasterVerificationGasLimit),
                word128(op.paymasterPostOpGasLimit),
              ]),
              "0x",
            ];
            const hash = PAYMASTER.decodeFunctionResult(
              "getHash",
              await provider.call({
                to: paymaster,
                data: PAYMASTER.encodeFunctionData("getHash", [packed, validUntil, 0]),
              }),
            )[0] as string;
            const signature = await new ethers.Wallet(PAYMASTER_KEY).signMessage(
              ethers.getBytes(hash),
            );
            return reply({ paymaster, paymasterData: ethers.concat([timestamps, signature]) });
          }
          res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: method } }));
        } catch (err) {
          res.end(
            JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: String(err) } }),
          );
        }
      });
    });
    return new Promise((resolve) =>
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
      }),
    );
  }

  interface Payout {
    stealthEOA: string;
    account: string;
    ephemeralPubKey: string;
  }

  /** A Riddler-shaped payout: transfer to the payout address, then announce it. */
  async function pay(scheme: "eip7702" | "simple_account", amount: bigint): Promise<Payout> {
    const settlement = computeStealthAddress(
      {
        spendingPubKey: sigA.spending_pub!,
        viewingPubKey: sigA.viewing_pub!,
        chainId: cfg.chainId,
      },
      ethers.Wallet.createRandom().privateKey,
    );
    const stealthEOA = ethers.getAddress(settlement.stealthAddress);
    const tag = ethers.toBeHex(settlement.viewTag, 1);
    let account = stealthEOA;
    let metadata: string;
    if (scheme === "eip7702") {
      metadata = encodeStandardAnnouncementMetadata({
        viewTag: settlement.viewTag,
        token: cfg.usdc,
        amount,
      });
    } else {
      account = await counterfactualAddress(provider, SIMPLE_ACCOUNT_FACTORY, stealthEOA, 0n);
      // Xochi 109-byte: [viewTag][token][selector][amount][factory][salt]
      metadata = ethers.concat([
        tag,
        cfg.usdc,
        "0xa9059cbb",
        ethers.toBeHex(amount, 32),
        SIMPLE_ACCOUNT_FACTORY,
        ethers.toBeHex(0, 32),
      ]);
    }
    await dealUsdc(payer.address, amount);
    await send(payer, {
      to: cfg.usdc,
      data: ERC20.encodeFunctionData("transfer", [account, amount]),
    });
    await send(payer, {
      to: ERC5564_ANNOUNCER,
      data: ANNOUNCER.encodeFunctionData("announce", [
        1,
        account,
        settlement.ephemeralPubKey,
        metadata,
      ]),
    });
    return { stealthEOA, account, ephemeralPubKey: settlement.ephemeralPubKey };
  }

  const common = (p: Payout, to: string) => [
    "--rpc",
    cfg.rpc,
    "--chain-id",
    String(cfg.chainId),
    "--stealth-address",
    p.stealthEOA,
    "--ephemeral-pub",
    p.ephemeralPubKey,
    "--token",
    cfg.usdc,
    "--to",
    to,
  ];

  describe.skipIf(!ENABLED)(`fork: claim without Xochi (${cfg.name} ${cfg.chainId})`, () => {
    beforeAll(async () => {
      vectors = JSON.parse(readFileSync(join(FIXTURES, "xochi_sdk_stealth_vectors.json"), "utf8"))
        .vectors as Vector[];
      sigA = vectors.find((v) => v.name === "sig-a")!;
      process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
      process.env.STEALTH_CLAIM_TEST_FUNDER = FUNDER_KEY;

      // Anvil's keys are public, so on a real chain some are 7702-delegated to sweepers
      // (key #2 is, on Arbitrum One). Clear that forked code: these roles are plain EOAs.
      for (const k of [PAYER_KEY, PAYMASTER_KEY, FUNDER_KEY]) {
        await provider.send("anvil_setCode", [new ethers.Wallet(k).address, "0x"]);
      }

      const bytecode = JSON.parse(
        readFileSync(join(FIXTURES, "verifying_paymaster_v08.json"), "utf8"),
      ).bytecode as string;
      const owner = new ethers.Wallet(PAYMASTER_KEY, provider);
      const args = ethers.AbiCoder.defaultAbiCoder().encode(
        ["address", "address"],
        [ENTRYPOINT_V08_ADDRESS, owner.address],
      );
      const deployed = await send(owner, { data: ethers.concat([bytecode, args]) });
      paymaster = deployed.contractAddress!;
      await send(owner, {
        to: paymaster,
        data: PAYMASTER.encodeFunctionData("deposit"),
        value: ethers.parseEther("1"),
      });
      paymasterUrl = await startPaymasterService();
      fromBlock = await provider.getBlockNumber();
    });

    afterAll(() => {
      server?.close();
      delete process.env.XOCHI_STEALTH_SIGNATURE;
      delete process.env.STEALTH_CLAIM_TEST_FUNDER;
    });

    it("recovers the fixture's keys from its signature", async () => {
      const keys = deriveStealthKeys(sigA.signature!);
      expect(ethers.hexlify(keys.spendingKey)).toBe(sigA.spending_priv);
      expect(ethers.hexlify(keys.viewingKey)).toBe(sigA.viewing_priv);
      const described = await cli(["keys"]);
      expect(described.spendingPubKey).toBe(sigA.spending_pub);
      expect(described.viewingPubKey).toBe(sigA.viewing_pub);
    });

    it("scans the announcer, matching both schemes by view tag, and claims each path", async () => {
      const amount = 1_000_000n;
      const a = await pay("eip7702", amount);
      const b = await pay("eip7702", amount);
      const legacy = await pay("simple_account", amount);

      // Someone else's payout in the same range is not matched.
      const otherKeys = vectors.find((v) => v.name === "sig-b")!;
      const other = computeStealthAddress(
        {
          spendingPubKey: otherKeys.spending_pub!,
          viewingPubKey: otherKeys.viewing_pub!,
          chainId: cfg.chainId,
        },
        ethers.Wallet.createRandom().privateKey,
      );
      await send(payer, {
        to: ERC5564_ANNOUNCER,
        data: ANNOUNCER.encodeFunctionData("announce", [
          1,
          other.stealthAddress,
          other.ephemeralPubKey,
          ethers.toBeHex(other.viewTag, 1),
        ]),
      });

      const found = (await cli([
        "scan",
        "--rpc",
        cfg.rpc,
        "--chain-id",
        String(cfg.chainId),
        "--from-block",
        String(fromBlock),
      ])) as unknown as ScanResult[];
      expect(found.map((p) => [p.scheme, p.account.toLowerCase(), p.balance])).toEqual([
        ["eip7702", a.account.toLowerCase(), amount.toString()],
        ["eip7702", b.account.toLowerCase(), amount.toString()],
        ["simple_account", legacy.account.toLowerCase(), amount.toString()],
      ]);
      expect(found[2]!.stealthEOA.toLowerCase()).toBe(legacy.stealthEOA.toLowerCase());

      // Path (a): without --broadcast nothing is sent.
      const toA = fresh();
      const planned = await cli(["claim", "eoa", ...common(a, toA)]);
      expect(await provider.getTransactionCount(a.stealthEOA)).toBe(0);
      expect(await tokenBalance(provider, cfg.usdc, a.stealthEOA)).toBe(amount);
      // Fund P' from the unlinked source, then broadcast.
      await send(funder, { to: a.stealthEOA, value: BigInt(String(planned.fundWei)) });
      await cli(["claim", "eoa", ...common(a, toA), "--broadcast"]);
      expect(await tokenBalance(provider, cfg.usdc, toA)).toBe(amount);
      expect(await tokenBalance(provider, cfg.usdc, a.stealthEOA)).toBe(0n);

      // Path (b): gasless 7702 UserOp, first op carries the tuple.
      const toB = fresh();
      const op = await cli([
        "claim",
        "userop",
        ...common(b, toB),
        "--bundler",
        cfg.bundler,
        "--paymaster",
        paymasterUrl,
        "--broadcast",
      ]);
      expect(op.delegates).toBe(true);
      const broadcast = JSON.parse(out.at(-1)!).broadcast;
      expect(broadcast.receipt.success).toBe(true);
      expect(await tokenBalance(provider, cfg.usdc, toB)).toBe(amount);
      const delegate = trustedDelegates(cfg.chainId)[0]!.toLowerCase();
      expect((await provider.getCode(b.stealthEOA)).toLowerCase()).toBe(
        "0xef0100" + delegate.slice(2),
      );
      expect(await provider.getBalance(b.stealthEOA)).toBe(0n); // gasless: P' never held ETH

      // A later payment to the delegated P': no tuple.
      await dealUsdc(payer.address, 12_345n);
      await send(payer, {
        to: cfg.usdc,
        data: ERC20.encodeFunctionData("transfer", [b.stealthEOA, 12_345n]),
      });
      const toB2 = fresh();
      const second = await cli([
        "claim",
        "userop",
        ...common(b, toB2),
        "--bundler",
        cfg.bundler,
        "--paymaster",
        paymasterUrl,
        "--broadcast",
      ]);
      expect(second.delegates).toBe(false);
      expect(await tokenBalance(provider, cfg.usdc, toB2)).toBe(12_345n);

      // Legacy SimpleAccount: depositTo + handleOps from the funder, which is its own bundler.
      const toL = fresh();
      expect(await provider.getCode(legacy.account)).toBe("0x");
      await cli([
        "claim",
        "legacy",
        ...common(legacy, toL),
        "--account",
        legacy.account,
        "--funder-key-env",
        "STEALTH_CLAIM_TEST_FUNDER",
        "--broadcast",
      ]);
      expect(JSON.parse(out.at(-1)!).broadcast.success).toBe(true);
      expect(await provider.getCode(legacy.account)).not.toBe("0x");
      expect(await tokenBalance(provider, cfg.usdc, toL)).toBe(amount);
      expect(await tokenBalance(provider, cfg.usdc, legacy.account)).toBe(0n);

      // Restealth (SPEC 2.4): claim to the private default P'', then claim P'' on to P''',
      // gaslessly both times. Nothing is announced; scan finds both hops from the keys alone.
      const keys = deriveStealthKeys(sigA.signature!);
      const d = await pay("eip7702", amount);
      const userop = (p: Payout) => [
        "claim",
        "userop",
        ...common(p, "restealth"),
        "--bundler",
        cfg.bundler,
        "--paymaster",
        paymasterUrl,
        "--broadcast",
      ];
      await cli(userop(d));
      const r2 = restealthDestination(keys, d.stealthEOA);
      const p2 = ethers.getAddress(r2.stealthAddress);
      expect(await tokenBalance(provider, cfg.usdc, p2)).toBe(amount);
      const hop1 = { stealthEOA: p2, account: p2, ephemeralPubKey: r2.ephemeralPubKey };
      expect((await cli(userop(hop1))).delegates).toBe(true);
      const p3 = ethers.getAddress(restealthDestination(keys, p2).stealthAddress);
      expect(await tokenBalance(provider, cfg.usdc, p2)).toBe(0n);
      expect(await tokenBalance(provider, cfg.usdc, p3)).toBe(amount);

      const walked = (await cli([
        "scan",
        "--rpc",
        cfg.rpc,
        "--chain-id",
        String(cfg.chainId),
        "--from-block",
        String(fromBlock),
      ])) as unknown as ScanResult[];
      const byAccount = new Map(walked.map((r) => [r.account.toLowerCase(), r]));
      expect(byAccount.get(p2.toLowerCase())).toMatchObject({
        hop: 1,
        restealthOf: d.stealthEOA,
        balance: "0",
      });
      expect(byAccount.get(p3.toLowerCase())).toMatchObject({
        hop: 2,
        restealthOf: p2,
        balance: amount.toString(),
      });
      // Every claimed root got its hop; among the hops only P''' still holds funds.
      expect(walked.filter((r) => r.hop > 0 && r.balance !== "0").map((r) => r.account)).toEqual([
        p3,
      ]);
      for (const root of [a, b, legacy]) {
        expect(walked.some((r) => r.restealthOf === root.stealthEOA)).toBe(true);
      }

      // Front-run: an attacker lands our printed tuple first. That only delegates P' to the
      // pinned code; the bundler refuses our stale op, and re-running the command (no tuple now)
      // pays the same destination.
      const c = await pay("eip7702", amount);
      const toC = fresh();
      const built = await cli([
        "claim",
        "userop",
        ...common(c, toC),
        "--bundler",
        cfg.bundler,
        "--paymaster",
        paymasterUrl,
      ]);
      const auth = (built.userOperation as { eip7702Auth: Record<string, string> }).eip7702Auth;
      const attacker = new ethers.Wallet(PAYMASTER_KEY, provider);
      await send(attacker, {
        type: 4,
        to: attacker.address,
        authorizationList: [
          {
            address: auth.address!,
            chainId: BigInt(auth.chainId!),
            nonce: BigInt(auth.nonce!),
            signature: ethers.Signature.from({
              r: auth.r!,
              s: auth.s!,
              yParity: Number(auth.yParity) as 0 | 1,
            }),
          },
        ],
      });
      expect((await provider.getCode(c.stealthEOA)).toLowerCase()).toBe(
        "0xef0100" + delegate.slice(2),
      );
      // The op built before the front-run is stale: the bundler refuses it, nothing moves.
      await expect(
        broadcastUserOpClaim(cfg.bundler, built as unknown as UserOpClaim, { timeoutMs: 5_000 }),
      ).rejects.toThrow(/nonce/i);
      expect(await tokenBalance(provider, cfg.usdc, c.stealthEOA)).toBe(amount);
      const again = await cli([
        "claim",
        "userop",
        ...common(c, toC),
        "--bundler",
        cfg.bundler,
        "--paymaster",
        paymasterUrl,
        "--broadcast",
      ]);
      expect(again.delegates).toBe(false);
      expect(await tokenBalance(provider, cfg.usdc, toC)).toBe(amount);

      // No private key ever reached the output.
      const printed = out.join("\n").toLowerCase();
      for (const secret of [sigA.spending_priv!, sigA.viewing_priv!, FUNDER_KEY]) {
        expect(printed).not.toContain(secret.slice(2).toLowerCase());
      }
    });
  });
}

for (const cfg of CHAINS) forkSuite(cfg);

// Forced inclusion on an Ethereum mainnet fork: the L1 transactions the CLI signs from P'
// execute against the live bridges. Off unless L1_ANVIL_URL is set
// (anvil --port 18560 --fork-url $ETH_RPC --chain-id 1).
const L1 = process.env.L1_ANVIL_URL ?? "";

describe.skipIf(!ENABLED || !L1)("fork: L1 forced inclusion (Ethereum 1)", () => {
  const l1 = new ethers.JsonRpcProvider(L1, 1, { staticNetwork: true, cacheTimeout: -1 });
  const DEPOSITED = ethers.id("TransactionDeposited(address,address,uint256,bytes)");
  const INBOX_DELIVERED = ethers.id("InboxMessageDelivered(uint256,bytes)");

  beforeAll(() => {
    const sigA = (
      JSON.parse(readFileSync(join(FIXTURES, "xochi_sdk_stealth_vectors.json"), "utf8"))
        .vectors as Vector[]
    ).find((v) => v.name === "sig-a")!;
    process.env.XOCHI_STEALTH_SIGNATURE = sigA.signature;
    vectors = [sigA];
  });

  afterAll(() => {
    delete process.env.XOCHI_STEALTH_SIGNATURE;
  });

  async function stealthOnL1(): Promise<{ stealthEOA: string; ephemeralPubKey: string }> {
    const v = vectors[0]!;
    const s = computeStealthAddress(
      { spendingPubKey: v.spending_pub!, viewingPubKey: v.viewing_pub!, chainId: 1 },
      ethers.Wallet.createRandom().privateKey,
    );
    // Stands in for L1 ETH from an unlinked source.
    await l1.send("anvil_setBalance", [
      s.stealthAddress,
      ethers.toQuantity(ethers.parseEther("1")),
    ]);
    return { stealthEOA: ethers.getAddress(s.stealthAddress), ephemeralPubKey: s.ephemeralPubKey };
  }

  const key = (p: { stealthEOA: string; ephemeralPubKey: string }) => [
    "--l1-rpc",
    L1,
    "--stealth-address",
    p.stealthEOA,
    "--ephemeral-pub",
    p.ephemeralPubKey,
  ];

  async function logsOf(result: Record<string, unknown>): Promise<string[]> {
    const hash = (result.broadcast as { txHash: string }).txHash;
    const receipt = await l1.getTransactionReceipt(hash);
    expect(receipt?.status).toBe(1);
    return receipt!.logs.map((log) => log.topics[0]!);
  }

  it("8453: depositTransaction from P' through the OptimismPortal", async () => {
    const p = await stealthOnL1();
    const result = await cli([
      "force-include",
      "--chain-id",
      "8453",
      ...key(p),
      "--token",
      CHAINS[0]!.usdc,
      "--to",
      fresh(),
      "--amount",
      "1000000",
      "--broadcast",
    ]);
    expect(await logsOf(result)).toContain(DEPOSITED);
  });

  it("42161: sendL2Message(0x04 || signed transfer) from P' through the delayed inbox", async () => {
    const p = await stealthOnL1();
    const keys = deriveStealthKeys(vectors[0]!.signature!);
    const l2Key = new ethers.Wallet(
      ethers.hexlify(deriveStealthOwner(p, keys.spendingKey, keys.viewingKey).stealthPrivKey),
    );
    // What `claim eoa` prints as signedTx on 42161.
    const signedTx = await l2Key.signTransaction({
      type: 2,
      chainId: 42161,
      nonce: 0,
      to: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      data: ERC20.encodeFunctionData("transfer", [fresh(), 1_000_000n]),
      gasLimit: 200_000n,
      maxFeePerGas: 100_000_000n,
      maxPriorityFeePerGas: 0n,
    });
    const result = await cli([
      "force-include",
      "--chain-id",
      "42161",
      ...key(p),
      "--signed-tx",
      signedTx,
      "--broadcast",
    ]);
    expect(await logsOf(result)).toContain(INBOX_DELIVERED);
  });
});
