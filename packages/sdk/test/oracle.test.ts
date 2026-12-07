/**
 * `ERC8262Oracle.submitCompliance`'s `proofTimestamp` pre-check reads the
 * latest block, not `pending`, against a real local JSON-RPC endpoint whose
 * pending context lags `latest` (as on OP-stack RPCs).
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  createWalletClient,
  encodeAbiParameters,
  encodeEventTopics,
  getAbiItem,
  http,
  keccak256,
  padHex,
  parseAbiItem,
  toEventSelector,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { ORACLE_ABI } from "../src/abis.js";
import type { BatchProveResult } from "../src/batch-prover.js";
import {
  BatchEventCountError,
  BatchProofTypeMismatchError,
  BatchReceiptError,
  OracleEventVersionError,
} from "../src/errors.js";
import {
  COMPLIANCE_VERIFIED_TOPIC,
  ERC8262Oracle,
  LEGACY_COMPLIANCE_VERIFIED_TOPIC,
} from "../src/oracle.js";
import { PROOF_TYPES } from "../src/constants.js";
import { startScriptedBlockRpc, type ScriptedBlockRpc } from "./scripted-block-rpc.js";

// anvil's first default key: test-only.
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const LATEST = 1_800_000_000n;

let rpc: ScriptedBlockRpc | undefined;
afterEach(async () => {
  await rpc?.close();
  rpc = undefined;
});

async function submitWithProofTimestamp(proofTimestamp: number): Promise<unknown> {
  // pending lags latest by 8 s, the measured Base mainnet worst case.
  rpc = await startScriptedBlockRpc([LATEST], { pending: LATEST - 8n });
  const wallet = createWalletClient({
    account: privateKeyToAccount(TEST_KEY),
    chain: foundry,
    transport: http(rpc.url, { retryCount: 0 }),
  });
  const oracle = new ERC8262Oracle(
    "0x0000000000000000000000000000000000000001",
    rpc.client,
    wallet,
    foundry,
  );
  return oracle
    .submitCompliance({
      jurisdictionId: 0,
      proofType: PROOF_TYPES.COMPLIANCE,
      proof: "0x00" as Hex,
      publicInputs: "0x00" as Hex,
      providerSetHash: padHex("0x01", { size: 32 }),
      proofTimestamp,
    })
    .then(
      () => {
        throw new Error("submitCompliance resolved against an RPC that serves no writes");
      },
      (err: unknown) => err,
    );
}

describe("ERC8262Oracle.submitCompliance proofTimestamp pre-check", () => {
  it("checks a proof stamped at the latest block against latest, not a lagging pending", async () => {
    const err = await submitWithProofTimestamp(Number(LATEST));
    // The pre-check passed; the failure is the write this RPC does not serve.
    expect(String(err)).not.toMatch(/in the future|too old/);
    expect(rpc?.tags()[0]).toBe("latest");
    expect(rpc?.tags()).not.toContain("pending");
  });

  it("refuses a proof dated past the latest block before sending", async () => {
    const err = await submitWithProofTimestamp(Number(LATEST) + 1);
    expect(String(err)).toMatch(new RegExp(`in the future \\(now ${String(LATEST)}\\)`));
    expect(rpc?.tags()).toEqual(["latest"]);
  });
});

describe("ComplianceVerified topic0", () => {
  it("is the post-ERC-8262#54 7-field event the ABI declares", () => {
    const event = getAbiItem({ abi: ORACLE_ABI, name: "ComplianceVerified" });
    expect(toEventSelector(event)).toBe(COMPLIANCE_VERIFIED_TOPIC);
    expect(event.inputs.at(-1)).toEqual({ name: "proofType", type: "uint8", indexed: false });
  });
});

// ---------------------------------------------------------------------------
// submitBatch receipt decoding, against a local RPC that lands the batch and
// answers a scripted receipt.
// ---------------------------------------------------------------------------

const ORACLE = "0x00000000000000000000000000000000000000aa" as const;
const FOREIGN = "0x00000000000000000000000000000000000000bb" as const;
const SUBJECT = privateKeyToAccount(TEST_KEY).address;
const BATCH_TX = keccak256(toHex("batch-tx"));
const LEGACY_EVENT = parseAbiItem(
  "event ComplianceVerified(address indexed subject, uint8 indexed jurisdictionId, bool meetsThreshold, bytes32 indexed proofHash, uint256 expiresAt, uint256 previousExpiresAt)",
);

interface ScriptedLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
}

const proofHashOf = (i: number) => keccak256(toHex(`proof-${String(i)}`));

function verifiedLog(i: number, proofType: number, address: Hex = ORACLE): ScriptedLog {
  const topics = encodeEventTopics({
    abi: ORACLE_ABI,
    eventName: "ComplianceVerified",
    args: { subject: SUBJECT, jurisdictionId: 0, proofHash: proofHashOf(i) },
  }) as Hex[];
  const data = encodeAbiParameters(
    [{ type: "bool" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" }],
    [true, 86_400n, 0n, proofType],
  );
  return { address, topics, data };
}

function legacyLog(i: number): ScriptedLog {
  const topics = encodeEventTopics({
    abi: [LEGACY_EVENT],
    eventName: "ComplianceVerified",
    args: { subject: SUBJECT, jurisdictionId: 0, proofHash: proofHashOf(i) },
  }) as Hex[];
  const data = encodeAbiParameters(
    [{ type: "bool" }, { type: "uint256" }, { type: "uint256" }],
    [true, 86_400n, 0n],
  );
  return { address: ORACLE, topics, data };
}

function fakeBatch(count: number): BatchProveResult {
  return {
    tradeId: keccak256(toHex("trade")),
    proofs: Array.from({ length: count }, (_, i) => ({
      index: i,
      amount: 100n,
      proofResult: {
        proof: new Uint8Array(32),
        publicInputs: [],
        proofHex: padHex("0x01", { size: 32 }),
        publicInputsHex: padHex("0x02", { size: 32 }),
      },
    })),
  };
}

async function submitBatchWithLogs(count: number, logs: readonly ScriptedLog[]) {
  rpc = await startScriptedBlockRpc([LATEST], {
    methods: {
      eth_chainId: () => toHex(foundry.id),
      eth_getTransactionCount: () => "0x0",
      eth_estimateGas: () => "0x5208",
      eth_gasPrice: () => "0x1",
      eth_sendRawTransaction: () => BATCH_TX,
      eth_blockNumber: () => "0x2",
      eth_getTransactionReceipt: () => ({
        transactionHash: BATCH_TX,
        transactionIndex: "0x0",
        blockHash: padHex("0x01", { size: 32 }),
        blockNumber: "0x1",
        from: SUBJECT,
        to: ORACLE,
        cumulativeGasUsed: "0x5208",
        gasUsed: "0x5208",
        effectiveGasPrice: "0x1",
        contractAddress: null,
        logsBloom: padHex("0x", { size: 256 }),
        status: "0x1",
        type: "0x0",
        logs: logs.map((log, i) => ({
          ...log,
          blockHash: padHex("0x01", { size: 32 }),
          blockNumber: "0x1",
          transactionHash: BATCH_TX,
          transactionIndex: "0x0",
          logIndex: toHex(i),
          removed: false,
        })),
      }),
    },
  });
  const wallet = createWalletClient({
    account: privateKeyToAccount(TEST_KEY),
    chain: foundry,
    transport: http(rpc.url, { retryCount: 0 }),
  });
  const oracle = new ERC8262Oracle(ORACLE, rpc.client, wallet, foundry);
  return oracle.submitBatch({
    batch: fakeBatch(count),
    jurisdictionId: 0,
    proofType: PROOF_TYPES.COMPLIANCE,
    providerSetHash: padHex("0xaabb", { size: 32 }),
  });
}

async function batchError(count: number, logs: readonly ScriptedLog[]): Promise<unknown> {
  return submitBatchWithLogs(count, logs).then(
    () => expect.fail("submitBatch resolved"),
    (err: unknown) => err,
  );
}

describe("submitBatch receipt decoding", () => {
  it("returns each sub-trade's proofHash and proofType, ignoring a foreign contract's log", async () => {
    const result = await submitBatchWithLogs(2, [
      verifiedLog(9, PROOF_TYPES.COMPLIANCE, FOREIGN),
      verifiedLog(0, PROOF_TYPES.COMPLIANCE),
      verifiedLog(1, PROOF_TYPES.COMPLIANCE),
    ]);
    expect(result.txHash).toBe(BATCH_TX);
    expect(result.submissions.map((s) => [s.proofHash, s.proofType])).toEqual([
      [proofHashOf(0), PROOF_TYPES.COMPLIANCE],
      [proofHashOf(1), PROOF_TYPES.COMPLIANCE],
    ]);
  });

  it("does not count a foreign contract's ComplianceVerified toward the batch", async () => {
    const err = await batchError(2, [
      verifiedLog(0, PROOF_TYPES.COMPLIANCE),
      verifiedLog(1, PROOF_TYPES.COMPLIANCE, FOREIGN),
    ]);
    expect(err).toBeInstanceOf(BatchEventCountError);
    const count = err as BatchEventCountError;
    expect(count.txHash).toBe(BATCH_TX);
    expect(count.expected).toBe(2);
    expect(count.events).toEqual([
      { proofHash: proofHashOf(0), proofType: PROOF_TYPES.COMPLIANCE },
    ]);
  });

  it("refuses a recorded proofType other than the submitted one, keeping the landed events", async () => {
    const err = await batchError(2, [
      verifiedLog(0, PROOF_TYPES.COMPLIANCE),
      verifiedLog(1, PROOF_TYPES.RISK_SCORE),
    ]);
    expect(err).toBeInstanceOf(BatchProofTypeMismatchError);
    expect(err).toBeInstanceOf(BatchReceiptError);
    const mismatch = err as BatchProofTypeMismatchError;
    expect(mismatch.txHash).toBe(BATCH_TX);
    expect(mismatch.expectedProofType).toBe(PROOF_TYPES.COMPLIANCE);
    expect(mismatch.events).toEqual([
      { proofHash: proofHashOf(0), proofType: PROOF_TYPES.COMPLIANCE },
      { proofHash: proofHashOf(1), proofType: PROOF_TYPES.RISK_SCORE },
    ]);
  });

  it("names a pre-ERC-8262#54 Oracle and returns the recorded proofHashes", async () => {
    const err = await batchError(2, [legacyLog(0), legacyLog(1)]);
    expect(err).toBeInstanceOf(OracleEventVersionError);
    const legacy = err as OracleEventVersionError;
    expect(legacy.txHash).toBe(BATCH_TX);
    expect(legacy.proofHashes).toEqual([proofHashOf(0), proofHashOf(1)]);
    expect(legacy.message).toMatch(/predates ERC-8262#54.*the proofs are recorded/);
  });

  it("pins the legacy topic0 to the 6-field event", () => {
    expect(toEventSelector(LEGACY_EVENT)).toBe(LEGACY_COMPLIANCE_VERIFIED_TOPIC);
  });

  it("reports a count mismatch when this Oracle emitted no ComplianceVerified at all", async () => {
    const err = await batchError(1, []);
    expect(err).toBeInstanceOf(BatchEventCountError);
    expect((err as BatchEventCountError).events).toEqual([]);
  });
});
