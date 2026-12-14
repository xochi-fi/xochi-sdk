/**
 * `SettlementRegistryClient` against ERC-8262 main's contracts on anvil: the
 * XIP-1 target registry (#73 b988755 + #76, 78eab2c), which the published
 * deployments predate.
 *
 * Deploys AlwaysPassVerifier, ERC8262Verifier, OracleValidation (linked into
 * ERC8262Oracle) and SettlementRegistry from the target checkout's forge
 * output, then drives the SDK through:
 *   - the 16-leg cap (MAX_SUB_TRADES) and the happy path to finalizeTrade;
 *   - XIP-1 L7 cause 1 (revoked leg): records refused (TradeUnprovable),
 *     canAbandon open at once, abandonTrade;
 *   - cause 3 (PATTERN paused): abandon refused (ClosingBlockedTransiently),
 *     the keeper's mark extending expiresAt, the seal past expiresAt that a
 *     later resume cannot undo, abandonTrade after the block lifted;
 *   - a resume after a mark breaking the block until the keeper re-marks;
 *   - a block first seen in the last day before the 14-day cap moving
 *     expiresAt past createdAt + 14 days;
 *   - the registry constructor refusing the pinned Oracle (no resumeCount).
 *
 * Needs anvil and `forge build` in the target checkout (ERC_8262_TARGET_PATH,
 * else `ERC-8262-target` beside the repo); the constructor case also reads the
 * pinned checkout (ERC_8262_PATH, else `ERC-8262`). Run with
 * `npm run test:integration`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  http,
  keccak256,
  padHex,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { foundry } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { ANVIL_KEYS, registerProviderSets } from "./erc8262-local.js";
import { ORACLE_ABI } from "../src/abis.js";
import { PROOF_TYPES } from "../src/constants.js";
import {
  ClosingBlockedTransientlyError,
  ClosingNotBlockedError,
  TradeUnprovableError,
} from "../src/errors.js";
import { ERC8262Oracle } from "../src/oracle.js";
import {
  MAX_TRADE_LIFETIME_SECONDS,
  SETTLEMENT_REGISTRY_TARGET_ABI,
  SettlementRegistryClient,
  TRADE_TTL_SECONDS,
  UNPROVABLE_CAUSE,
} from "../src/settlement-registry.js";

const TEST_DIR = new URL(".", import.meta.url).pathname;
const TARGET = process.env.ERC_8262_TARGET_PATH ?? resolve(TEST_DIR, "../../../../ERC-8262-target");
const PINNED = process.env.ERC_8262_PATH ?? resolve(TEST_DIR, "../../../../ERC-8262");
const available = existsSync(resolve(TARGET, "out/SettlementRegistry.sol/SettlementRegistry.json"));

interface Artifact {
  bytecode: {
    object: Hex;
    linkReferences: Record<string, Record<string, Array<{ start: number; length: number }>>>;
  };
}

function artifact(root: string, file: string, name: string): Artifact {
  return JSON.parse(readFileSync(resolve(root, `out/${file}/${name}.json`), "utf-8")) as Artifact;
}

/** Bytecode with every library placeholder replaced by its deployed address. */
function linked(art: Artifact, libraries: Record<string, Address>): Hex {
  let code = art.bytecode.object.slice(2);
  for (const refs of Object.values(art.bytecode.linkReferences)) {
    for (const [name, spots] of Object.entries(refs)) {
      const address = libraries[name];
      if (!address) throw new Error(`no address for library ${name}`);
      for (const { start, length } of spots) {
        code =
          code.slice(0, start * 2) +
          address.slice(2).toLowerCase() +
          code.slice((start + length) * 2);
      }
    }
  }
  return `0x${code}`;
}

/** keccak256 of `label` reduced mod the BN254 scalar field: a canonical public-input word. */
function fieldHash(label: string): Hex {
  const r = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
  return padHex(toHex(BigInt(keccak256(toHex(label))) % r), { size: 32 });
}

/** Random stand-in proof word below the BN254 modulus (`NonCanonicalProof` otherwise). */
function randomProofWord(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  bytes[0] &= 0x1f;
  return toHex(bytes);
}

const SETUP_ABI = parseAbi([
  "function setVerifierInitial(uint8 proofType, address verifier) external",
  "function registerReportingThreshold(uint8 jurisdictionId, bytes32 threshold) external",
  "function pauseProofType(uint8 proofType) external",
  "function unpauseProofType(uint8 proofType) external",
  "function invalidateAttestation(bytes32 proofHash) external",
]);

const ANVIL_PORT = 8549;
const ANVIL_URL = `http://127.0.0.1:${ANVIL_PORT}`;
// Local accounts: viem estimates gas before sending, so a revert throws (typed
// through withDecodedErrors) instead of mining a failed transaction.
const ACCOUNTS = ANVIL_KEYS.slice(0, 3).map((key) => privateKeyToAccount(key));
const [OWNER, ALICE, KEEPER] = ACCOUNTS.map((account) => account.address);
const THRESHOLD = 10_000n;
const PROVIDER_SET_HASH = padHex("0xaabb", { size: 32 });
const DAY = 86_400;

const publicClient = createPublicClient({ chain: foundry, transport: http(ANVIL_URL) });
const testClient = createTestClient({ chain: foundry, mode: "anvil", transport: http(ANVIL_URL) });
const wallet = (address: Address) =>
  createWalletClient({
    chain: foundry,
    transport: http(ANVIL_URL),
    account: ACCOUNTS.find((account) => account.address === address)!,
  });

let anvil: ChildProcess | undefined;
let oracleAddress: Address;
let verifierAddress: Address;
let registryAddress: Address;
let registry: SettlementRegistryClient;
let keeper: SettlementRegistryClient;
let oracle: ERC8262Oracle;
let configHash: Hex;

async function deploy(account: Address, data: Hex): Promise<Address> {
  const hash = await wallet(account).sendTransaction({ data, chain: foundry });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error("deploy reverted");
  }
  return receipt.contractAddress;
}

async function owner(
  functionName: "pauseProofType" | "unpauseProofType" | "invalidateAttestation",
  args: readonly [number] | readonly [Hex],
  address: Address = oracleAddress,
): Promise<void> {
  await publicClient.waitForTransactionReceipt({
    hash: await wallet(OWNER).writeContract({
      address,
      abi: SETUP_ABI,
      functionName,
      args: args as never,
      chain: foundry,
    }),
  });
}

async function mined(hash: Promise<Hex>): Promise<void> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash: await hash });
  expect(receipt.status).toBe("success");
}

async function now(): Promise<bigint> {
  return (await publicClient.getBlock({ blockTag: "latest" })).timestamp;
}

/** Move the chain to `at` (seconds) and mine a block there. */
async function warpTo(at: bigint): Promise<void> {
  await testClient.setNextBlockTimestamp({ timestamp: at });
  await testClient.mine({ blocks: 1 });
}

/** A COMPLIANCE (0x01) attestation for ALICE, dated by the chain. */
async function submitCompliance(): Promise<Hex> {
  const timestamp = await now();
  const publicInputs = [
    padHex(toHex(0), { size: 32 }),
    PROVIDER_SET_HASH,
    configHash,
    padHex(toHex(timestamp), { size: 32 }),
    padHex("0x01", { size: 32 }),
    padHex(ALICE.toLowerCase() as Hex, { size: 32 }),
  ];
  return submit(PROOF_TYPES.COMPLIANCE, publicInputs);
}

async function submit(proofType: number, publicInputs: Hex[]): Promise<Hex> {
  const hash = await wallet(ALICE).writeContract({
    address: oracleAddress,
    abi: ORACLE_ABI,
    functionName: "submitCompliance",
    args: [
      0,
      proofType,
      randomProofWord(),
      `0x${publicInputs.map((p) => p.slice(2)).join("")}`,
      PROVIDER_SET_HASH,
    ],
    chain: foundry,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  expect(receipt.status).toBe("success");
  const topic = keccak256(
    toHex("ComplianceVerified(address,uint8,bool,bytes32,uint256,uint256,uint8)"),
  );
  const log = receipt.logs.find((l) => l.topics[0] === topic);
  if (!log?.topics[3]) throw new Error("ComplianceVerified missing");
  return log.topics[3];
}

/** Register a trade of `legs` legs (ALICE) and record the first `record` of them. */
async function trade(label: string, legs: number, record: number): Promise<Hex> {
  const registered = await registry.registerPlan({
    tradeId: keccak256(toHex(label)),
    jurisdictionId: 0,
    subTrades: Array.from({ length: legs }, (_, index) => ({ index, amount: 1n })),
    config: { settlementRegistry: registryAddress },
  });
  if (!registered) throw new Error("not registered");
  for (let i = 0; i < record; i++) {
    await mined(registry.recordSubSettlement(registered.tradeId, i, await submitCompliance()));
  }
  return registered.tradeId;
}

const revokeCheck = () => ({
  isAttestationRevoked: (proofHash: Hex) => oracle.isAttestationRevoked(proofHash),
});

describe.skipIf(!process.env.CI && !available)(
  "SettlementRegistryClient vs ERC-8262 main (anvil)",
  () => {
    beforeAll(async () => {
      anvil = spawn("anvil", ["--port", String(ANVIL_PORT), "--silent"], { stdio: "ignore" });
      for (let i = 0; ; i++) {
        try {
          await publicClient.getBlockNumber();
          break;
        } catch {
          if (i > 50) throw new Error("anvil did not start");
          await new Promise((r) => setTimeout(r, 100));
        }
      }

      const stub = await deploy(
        OWNER,
        artifact(TARGET, "SettlementRegistry.t.sol", "AlwaysPassVerifier").bytecode.object,
      );
      verifierAddress = await deploy(
        OWNER,
        `${artifact(TARGET, "ERC8262Verifier.sol", "ERC8262Verifier").bytecode.object}${padHex(OWNER, { size: 32 }).slice(2)}`,
      );
      for (const proofType of [PROOF_TYPES.COMPLIANCE, PROOF_TYPES.PATTERN]) {
        await publicClient.waitForTransactionReceipt({
          hash: await wallet(OWNER).writeContract({
            address: verifierAddress,
            abi: SETUP_ABI,
            functionName: "setVerifierInitial",
            args: [proofType, stub],
            chain: foundry,
          }),
        });
      }

      // #76: the Oracle links the separately deployed OracleValidation library.
      const library = await deploy(
        OWNER,
        artifact(TARGET, "OracleValidation.sol", "OracleValidation").bytecode.object,
      );
      configHash = fieldHash("target-config");
      oracleAddress = await deploy(
        OWNER,
        `${linked(artifact(TARGET, "ERC8262Oracle.sol", "ERC8262Oracle"), { OracleValidation: library })}${encodeAbiParameters(
          [{ type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "uint256[]" }],
          [verifierAddress, OWNER, configHash, [1n]],
        ).slice(2)}`,
      );
      await registerProviderSets(wallet(OWNER), publicClient, oracleAddress, configHash, [
        PROVIDER_SET_HASH,
      ]);
      // Per-jurisdiction threshold on main (registerTrade copies it).
      await publicClient.waitForTransactionReceipt({
        hash: await wallet(OWNER).writeContract({
          address: oracleAddress,
          abi: SETUP_ABI,
          functionName: "registerReportingThreshold",
          args: [0, padHex(toHex(THRESHOLD), { size: 32 })],
          chain: foundry,
        }),
      });

      registryAddress = await deploy(
        OWNER,
        `${artifact(TARGET, "SettlementRegistry.sol", "SettlementRegistry").bytecode.object}${padHex(oracleAddress, { size: 32 }).slice(2)}`,
      );
      registry = new SettlementRegistryClient(
        registryAddress,
        publicClient,
        wallet(ALICE),
        foundry,
      );
      keeper = new SettlementRegistryClient(registryAddress, publicClient, wallet(KEEPER), foundry);
      oracle = new ERC8262Oracle(oracleAddress, publicClient, wallet(ALICE), foundry);
    }, 60_000);

    afterAll(() => {
      anvil?.kill("SIGTERM");
    });

    it("registers at most 16 legs (MAX_SUB_TRADES); the registry refuses 17", async () => {
      const id = await trade("target-16", 16, 0);
      expect((await registry.getSettlement(id)).subTradeCount).toBe(16);
      await expect(
        registry.registerTrade(keccak256(toHex("target-17")), 0, 17),
      ).rejects.toMatchObject({ errorName: "InvalidSubTradeCount" });
    });

    it("finalizes a trade with no L7 cause; legProofTrade names it", async () => {
      const id = await trade("target-happy", 2, 1);
      const last = await submitCompliance();
      await mined(registry.recordSubSettlement(id, 1, last));
      expect(await registry.legProofTrade(last)).toBe(id);

      const status = await registry.legStatus(id, revokeCheck());
      expect(status).toMatchObject({
        readyToFinalize: true,
        unprovableCause: 0,
        canAbandonWithoutProof: false,
        markBlockedDue: false,
      });
      expect(status.settlement.reportingThreshold).toBe(THRESHOLD);
      expect(status.settlement.expiresAt - status.settlement.createdAt).toBe(
        BigInt(TRADE_TTL_SECONDS),
      );

      const timestamp = await now();
      const pattern = [
        padHex(toHex(1), { size: 32 }),
        padHex(toHex(1), { size: 32 }),
        padHex(toHex(THRESHOLD), { size: 32 }),
        padHex(toHex(DAY), { size: 32 }),
        padHex("0xdead", { size: 32 }),
        padHex(ALICE.toLowerCase() as Hex, { size: 32 }),
        await registry.computeSettlementRoot(id),
        padHex(toHex(timestamp), { size: 32 }),
      ];
      const patternHash = await submit(PROOF_TYPES.PATTERN, pattern);
      await mined(
        registry.finalizeTrade(id, patternHash, `0x${pattern.map((p) => p.slice(2)).join("")}`),
      );
      expect((await registry.getSettlement(id)).finalized).toBe(true);
      // No cause: abandon and mark refuse with typed errors.
      await expect(registry.markBlocked(id)).rejects.toMatchObject({
        errorName: "TradeAlreadyFinalized",
      });
    });

    it("cause 1: a revoked leg refuses further legs and opens the abandon at once", async () => {
      const id = await trade("target-cause1", 3, 2);
      const [leg0] = await registry.getSubSettlements(id);
      await owner("invalidateAttestation", [leg0.proofHash]);

      const status = await registry.legStatus(id, revokeCheck());
      expect(status).toMatchObject({
        unprovableCause: UNPROVABLE_CAUSE.REVOKED_LEG,
        canAbandonWithoutProof: true,
        abandonCause: 1,
        readyToFinalize: false,
      });
      expect(status.revoked.map((leg) => leg.index)).toEqual([0]);

      const next = await submitCompliance();
      const refused = await registry.recordSubSettlement(id, 2, next).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(TradeUnprovableError);
      expect((refused as TradeUnprovableError).cause).toBe(1);

      await mined(registry.abandonTrade(id));
      const closed = await registry.legStatus(id, revokeCheck());
      expect(closed).toMatchObject({
        abandoned: true,
        canAbandonWithoutProof: false,
        markBlockedDue: false,
      });
    });

    it("cause 3: marked, sealed past expiresAt, abandoned after the block lifted", async () => {
      const id = await trade("target-cause3", 2, 1);
      const { createdAt } = await registry.getSettlement(id);
      await owner("pauseProofType", [PROOF_TYPES.PATTERN]);
      try {
        // Transient: no abandon before the block outlasts expiresAt.
        const early = await registry.abandonTrade(id).catch((e: unknown) => e);
        expect(early).toBeInstanceOf(ClosingBlockedTransientlyError);
        expect((early as ClosingBlockedTransientlyError).cause).toBe(3);

        // Day 5: the keeper marks; expiresAt = mark + TTL = createdAt + 12 days.
        await warpTo(createdAt + BigInt(5 * DAY));
        expect((await keeper.legStatus(id, revokeCheck())).markBlockedDue).toBe(true);
        const mark = await keeper.markIfBlocked(id, revokeCheck());
        expect(mark).toMatchObject({ seal: false, cause: 3 });
        await mined(Promise.resolve(mark!.hash));
        const { expiresAt } = await registry.getSettlement(id);
        expect(expiresAt).toBe((await now()) - 0n + BigInt(TRADE_TTL_SECONDS));
        expect(expiresAt).toBeGreaterThan(createdAt + BigInt(TRADE_TTL_SECONDS));

        // Still before the deadline: closed; records are refused while it holds.
        expect((await registry.canAbandon(id)).open).toBe(false);
        const leg = await registry
          .recordSubSettlement(id, 1, await submitCompliance())
          .catch((e: unknown) => e);
        expect(leg).toBeInstanceOf(TradeUnprovableError);

        // First block past expiresAt: open, and the keeper must seal.
        await warpTo(expiresAt + 1n);
        const past = await keeper.legStatus(id, revokeCheck());
        expect(past).toMatchObject({
          expired: true,
          canAbandonWithoutProof: true,
          abandonCause: 3,
          markBlockedDue: true,
        });
        const seal = await keeper.markIfBlocked(id, revokeCheck());
        expect(seal).toMatchObject({ seal: true, cause: 3 });
        await mined(Promise.resolve(seal!.hash));
        expect((await registry.getSettlement(id)).expiresAt).toBe(expiresAt);
      } finally {
        await owner("unpauseProofType", [PROOF_TYPES.PATTERN]);
      }
      // The resume no longer closes the sealed abandon; the live cause is 0.
      const lifted = await registry.legStatus(id, revokeCheck());
      expect(lifted).toMatchObject({
        unprovableCause: 0,
        canAbandonWithoutProof: true,
        abandonCause: 3,
        markBlockedDue: false,
      });
      await mined(registry.abandonTrade(id));
      expect((await registry.getSettlement(id)).abandoned).toBe(true);
    });

    it("a resume breaks the marked block until the keeper marks again", async () => {
      const id = await trade("target-resume", 2, 1);
      const { createdAt } = await registry.getSettlement(id);
      await owner("pauseProofType", [PROOF_TYPES.PATTERN]);
      try {
        await mined(keeper.markBlocked(id));
        // Unpause and pause again: a resume, so the recorded block is broken.
        await warpTo(createdAt + BigInt(DAY));
        await owner("unpauseProofType", [PROOF_TYPES.PATTERN]);
        await owner("pauseProofType", [PROOF_TYPES.PATTERN]);
        const { expiresAt } = await registry.getSettlement(id);
        await warpTo(expiresAt + 1n);
        const broken = await registry.legStatus(id, revokeCheck());
        expect(broken).toMatchObject({
          unprovableCause: 3,
          canAbandonWithoutProof: false,
          markBlockedDue: false,
        });
        await expect(registry.abandonTrade(id)).rejects.toBeInstanceOf(
          ClosingBlockedTransientlyError,
        );
        // Too late to mark: past expiresAt only a seal of an open abandon succeeds.
        await expect(keeper.markBlocked(id)).rejects.toMatchObject({
          errorName: "TradeExpiredError",
        });
      } finally {
        await owner("unpauseProofType", [PROOF_TYPES.PATTERN]);
      }

      // The same sequence with the keeper re-marking after the resume opens it.
      const again = await trade("target-resume-remarked", 2, 1);
      const start = (await registry.getSettlement(again)).createdAt;
      await owner("pauseProofType", [PROOF_TYPES.PATTERN]);
      try {
        await mined(keeper.markBlocked(again));
        await warpTo(start + BigInt(DAY));
        await owner("unpauseProofType", [PROOF_TYPES.PATTERN]);
        await owner("pauseProofType", [PROOF_TYPES.PATTERN]);
        expect((await keeper.markIfBlocked(again, revokeCheck()))?.seal).toBe(false);
        const { expiresAt } = await registry.getSettlement(again);
        await warpTo(expiresAt + 1n);
        expect(await registry.canAbandon(again)).toEqual({ open: true, cause: 3 });
        await mined(registry.abandonTrade(again));
      } finally {
        await owner("unpauseProofType", [PROOF_TYPES.PATTERN]);
      }
    });

    it("a block first seen in the last day before the cap moves expiresAt past createdAt + 14 days", async () => {
      const id = await trade("target-cap", 2, 1);
      const { createdAt } = await registry.getSettlement(id);
      // Keep the trade alive to day 13.5 with an early block, marked at day 6.9.
      await owner("pauseProofType", [PROOF_TYPES.PATTERN]);
      await warpTo(createdAt + BigInt(6 * DAY + 21 * 3_600));
      await mined(keeper.markBlocked(id));
      await owner("unpauseProofType", [PROOF_TYPES.PATTERN]);
      expect((await registry.getSettlement(id)).expiresAt).toBe(
        createdAt + BigInt(13 * DAY + 21 * 3_600),
      );
      // No cause: markBlocked refuses.
      await expect(keeper.markBlocked(id)).rejects.toBeInstanceOf(ClosingNotBlockedError);

      // A new block at day 13.5: the mark gives it a full day, past the 14-day cap.
      const since = createdAt + BigInt(13 * DAY + DAY / 2);
      await warpTo(since);
      await owner("pauseProofType", [PROOF_TYPES.PATTERN]);
      try {
        await mined(keeper.markBlocked(id));
        const { expiresAt } = await registry.getSettlement(id);
        expect(expiresAt).toBeGreaterThan(createdAt + BigInt(14 * DAY));
        expect(expiresAt).toBeLessThanOrEqual(createdAt + BigInt(MAX_TRADE_LIFETIME_SECONDS));
        // Past createdAt + 14 days, the trade is still open: the SDK reads expiresAt.
        await warpTo(createdAt + BigInt(14 * DAY) + 1n);
        expect((await registry.legStatus(id, revokeCheck())).expired).toBe(false);
      } finally {
        await owner("unpauseProofType", [PROOF_TYPES.PATTERN]);
      }
      // The block lifted inside its day: the trade records and finalizes as usual.
      await mined(registry.recordSubSettlement(id, 1, await submitCompliance()));
      expect((await registry.legStatus(id, revokeCheck())).readyToFinalize).toBe(true);
    });

    it.runIf(existsSync(resolve(PINNED, "out/ERC8262Oracle.sol/ERC8262Oracle.json")))(
      "the target registry's constructor refuses the pinned Oracle (no resumeCount)",
      async () => {
        const pinnedOracle = await deploy(
          OWNER,
          `${artifact(PINNED, "ERC8262Oracle.sol", "ERC8262Oracle").bytecode.object}${encodeAbiParameters(
            [{ type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "uint256[]" }],
            [verifierAddress, OWNER, configHash, [1n]],
          ).slice(2)}`,
        );
        const code =
          `${artifact(TARGET, "SettlementRegistry.sol", "SettlementRegistry").bytecode.object}${padHex(pinnedOracle, { size: 32 }).slice(2)}` as Hex;
        await expect(deploy(OWNER, code)).rejects.toThrow();
        // Against main's Oracle it deploys (beforeAll), and reads the L7 views.
        expect(
          await publicClient.readContract({
            address: registryAddress,
            abi: SETTLEMENT_REGISTRY_TARGET_ABI,
            functionName: "computeTradeId",
            args: [ALICE, keccak256(toHex("target-happy"))],
          }),
        ).toMatch(/^0x[0-9a-f]{64}$/);
      },
    );
  },
);
