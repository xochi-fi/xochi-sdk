/**
 * `findReceiptTx` against a local JSON-RPC node: it estimates the recording
 * block from the attestation's timestamp, asks for the Oracle's
 * `ComplianceVerified` log by holder, jurisdiction and proof hash in a narrow
 * window, and widens once when the chain's block time drifted. The real
 * Oracle path is in `credentialProof.anvil.test.ts`.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  encodeAbiParameters,
  encodeEventTopics,
  numberToHex,
  type Hex,
  type PublicClient,
  createPublicClient,
  http,
} from "viem";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import { afterEach, describe, expect, it } from "vitest";

import { RECEIPT_LOG_WINDOWS, findReceiptTx } from "./receipt.js";

const KEY = {
  chainId: 84532,
  oracle: "0xC07a6Cb873135474674c3eFb4769573583558386",
  jurisdictionId: 1,
  holder: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
} as const;
const PROOF_HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x6055${"0".repeat(56)}22f5` as const;
const HEAD = 1_000_000;
const GENESIS = 1_700_000_000;

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

interface LogQuery {
  fromBlock: number;
  toBlock: number;
  topics: (Hex | null)[];
  address: string;
}

/**
 * A chain of `HEAD` blocks whose block `n` is at `time(n)`, with one
 * `ComplianceVerified` log at `at` (or none). Records every log query.
 */
async function chain(time: (n: number) => number, at: number | null) {
  const queries: LogQuery[] = [];
  const block = (n: number) => ({
    number: numberToHex(n),
    timestamp: numberToHex(time(n)),
    hash: numberToHex(n, { size: 32 }),
    parentHash: numberToHex(Math.max(0, n - 1), { size: 32 }),
    transactions: [],
  });
  const topics = encodeEventTopics({
    abi: ORACLE_ABI,
    eventName: "ComplianceVerified",
    args: { subject: KEY.holder, jurisdictionId: KEY.jurisdictionId, proofHash: PROOF_HASH },
  });
  const data = encodeAbiParameters(
    [{ type: "bool" }, { type: "uint256" }, { type: "uint256" }],
    [true, 86_400n, 0n],
  );
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const call = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      let result: unknown = null;
      if (call.method === "eth_getBlockByNumber") {
        const tag = call.params[0] as string;
        result = block(tag === "latest" ? HEAD : Number(tag));
      } else if (call.method === "eth_getLogs") {
        const filter = call.params[0] as {
          fromBlock: Hex;
          toBlock: Hex;
          topics: (Hex | null)[];
          address: string;
        };
        const query = {
          fromBlock: Number(filter.fromBlock),
          toBlock: Number(filter.toBlock),
          topics: filter.topics,
          address: filter.address,
        };
        queries.push(query);
        result =
          at !== null && query.fromBlock <= at && at <= query.toBlock
            ? [
                {
                  address: KEY.oracle,
                  topics,
                  data,
                  blockNumber: numberToHex(at),
                  blockHash: numberToHex(at, { size: 32 }),
                  transactionHash: TX,
                  transactionIndex: "0x0",
                  logIndex: "0x0",
                  removed: false,
                },
              ]
            : [];
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const publicClient: PublicClient = createPublicClient({
    transport: http(`http://127.0.0.1:${String(port)}`, { retryCount: 0 }),
  });
  return { publicClient, queries, topics };
}

describe("findReceiptTx", () => {
  it("finds the recording tx in one narrow query around the estimated block", async () => {
    const time = (n: number) => GENESIS + 2 * n;
    const { publicClient, queries, topics } = await chain(time, 900_000);
    await expect(
      findReceiptTx({ publicClient, key: KEY, proofHash: PROOF_HASH, recordedAt: time(900_000) }),
    ).resolves.toBe(TX);
    expect(queries).toHaveLength(1);
    const [query] = queries;
    expect(query?.address.toLowerCase()).toBe(KEY.oracle.toLowerCase());
    expect(query?.topics).toEqual(topics);
    expect((query?.toBlock ?? 0) - (query?.fromBlock ?? 0)).toBe(
      2 * Number(RECEIPT_LOG_WINDOWS[0]),
    );
  });

  it("widens once when the block time drifted from the head's", async () => {
    // Slow blocks for the first 950k, fast after: a head-rate estimate lands 50k blocks off.
    const time = (n: number) =>
      n <= 950_000 ? GENESIS + 2 * n : GENESIS + 2 * 950_000 + (n - 950_000);
    const { publicClient, queries } = await chain(time, 900_000);
    await expect(
      findReceiptTx({ publicClient, key: KEY, proofHash: PROOF_HASH, recordedAt: time(900_000) }),
    ).resolves.toBe(TX);
    expect(queries.length).toBeLessThanOrEqual(2);
  });

  it("reads as no tx when no log matches, after the wide query", async () => {
    const time = (n: number) => GENESIS + 2 * n;
    const { publicClient, queries } = await chain(time, null);
    await expect(
      findReceiptTx({ publicClient, key: KEY, proofHash: PROOF_HASH, recordedAt: time(900_000) }),
    ).resolves.toBeNull();
    expect(queries).toHaveLength(RECEIPT_LOG_WINDOWS.length);
    const last = queries.at(-1);
    expect((last?.toBlock ?? 0) - (last?.fromBlock ?? 0)).toBe(2 * Number(RECEIPT_LOG_WINDOWS[1]));
  });
});
