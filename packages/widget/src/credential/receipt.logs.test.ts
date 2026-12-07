/**
 * `findReceiptTx` against a local JSON-RPC node shaped like the public Base
 * Sepolia ones: history below `PRUNED` is gone (`eth_getBlockByNumber`
 * errors, as sepolia.base.org and publicnode do), and `eth_getLogs` refuses
 * a range over 50 blocks (1rpc's cap; sepolia.base.org's is 200). It finds
 * the recording block by the attestation's timestamp back from the head and
 * asks for the Oracle's `ComplianceVerified` log, current or pre-ERC-8262#54,
 * in one capped window. The
 * real Oracle path is in `credentialProof.anvil.test.ts`.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  encodeAbiParameters,
  encodeEventTopics,
  numberToHex,
  parseAbiItem,
  toEventSelector,
  type Hex,
  type PublicClient,
  createPublicClient,
  http,
} from "viem";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import { afterEach, describe, expect, it } from "vitest";

import { CREDENTIAL_PROOF_TYPE } from "./flow.js";
import { RECEIPT_LOG_SPAN, findReceiptTx } from "./receipt.js";

const KEY = {
  chainId: 84532,
  oracle: "0xC07a6Cb873135474674c3eFb4769573583558386",
  jurisdictionId: 1,
  holder: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
} as const;
const PROOF_HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x6055${"0".repeat(56)}22f5` as const;
const HEAD = 60_000_000;
const PRUNED = 55_000_000;
const LOG_CAP = 50;
const GENESIS = 1_700_000_000;

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

interface LogQuery {
  fromBlock: number;
  toBlock: number;
  topics: (Hex | Hex[] | null)[];
  address: string;
}

const LEGACY_EVENT = parseAbiItem(
  "event ComplianceVerified(address indexed subject, uint8 indexed jurisdictionId, bool meetsThreshold, bytes32 indexed proofHash, uint256 expiresAt, uint256 previousExpiresAt)",
);
const INDEXED_ARGS = {
  subject: KEY.holder,
  jurisdictionId: KEY.jurisdictionId,
  proofHash: PROOF_HASH,
};
/** What `findReceiptTx` asks for: either event's topic0, then the indexed args. */
const QUERY_TOPICS = (() => {
  const [current, ...indexed] = encodeEventTopics({
    abi: ORACLE_ABI,
    eventName: "ComplianceVerified",
    args: INDEXED_ARGS,
  });
  return [[current, toEventSelector(LEGACY_EVENT)], ...indexed];
})();

/**
 * A chain of `HEAD` blocks whose block `n` is at `time(n)`, with one
 * `ComplianceVerified` log at `at` (or none), the pre-ERC-8262#54 event when
 * `legacy`. Records every block read and
 * log query; refuses pruned blocks and log ranges over `LOG_CAP`.
 */
async function chain(time: (n: number) => number, at: number | null, legacy = false) {
  const queries: LogQuery[] = [];
  const reads: number[] = [];
  const block = (n: number) => ({
    number: numberToHex(n),
    timestamp: numberToHex(time(n)),
    hash: numberToHex(n, { size: 32 }),
    parentHash: numberToHex(Math.max(0, n - 1), { size: 32 }),
    transactions: [],
  });
  const topics = legacy
    ? encodeEventTopics({
        abi: [LEGACY_EVENT],
        eventName: "ComplianceVerified",
        args: INDEXED_ARGS,
      })
    : encodeEventTopics({ abi: ORACLE_ABI, eventName: "ComplianceVerified", args: INDEXED_ARGS });
  const data = legacy
    ? encodeAbiParameters(
        [{ type: "bool" }, { type: "uint256" }, { type: "uint256" }],
        [true, 86_400n, 0n],
      )
    : encodeAbiParameters(
        [{ type: "bool" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" }],
        [true, 86_400n, 0n, CREDENTIAL_PROOF_TYPE],
      );
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const call = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      const reply = (payload: object) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, ...payload }));
      };
      if (call.method === "eth_getBlockByNumber") {
        const tag = call.params[0] as string;
        const n = tag === "latest" ? HEAD : Number(tag);
        reads.push(n);
        if (n < PRUNED) {
          reply({ error: { code: -32000, message: `earliest available block ${String(PRUNED)}` } });
          return;
        }
        reply({ result: block(n) });
        return;
      }
      if (call.method === "eth_getLogs") {
        const filter = call.params[0] as {
          fromBlock: Hex;
          toBlock: Hex;
          topics: (Hex | Hex[] | null)[];
          address: string;
        };
        const query = {
          fromBlock: Number(filter.fromBlock),
          toBlock: Number(filter.toBlock),
          topics: filter.topics,
          address: filter.address,
        };
        queries.push(query);
        if (query.toBlock - query.fromBlock + 1 > LOG_CAP) {
          reply({ error: { code: -32600, message: `block range exceeds ${String(LOG_CAP)}` } });
          return;
        }
        const hit = at !== null && query.fromBlock <= at && at <= query.toBlock;
        reply({
          result: hit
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
            : [],
        });
        return;
      }
      reply({ result: null });
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const publicClient: PublicClient = createPublicClient({
    transport: http(`http://127.0.0.1:${String(port)}`, { retryCount: 0 }),
  });
  return { publicClient, queries, reads };
}

const find = (publicClient: PublicClient, recordedAt: number) =>
  findReceiptTx({ publicClient, key: KEY, proofHash: PROOF_HASH, recordedAt });

describe("findReceiptTx on a pruned, range-capped node", () => {
  it("finds the recording block back from the head and asks for its log in one capped query", async () => {
    const time = (n: number) => GENESIS + 2 * n;
    const at = HEAD - 40_000; // about a day back on a 2 s chain
    const { publicClient, queries, reads } = await chain(time, at);
    await expect(find(publicClient, time(at))).resolves.toBe(TX);
    expect(queries).toHaveLength(1);
    const [query] = queries;
    expect(query?.address.toLowerCase()).toBe(KEY.oracle.toLowerCase());
    expect(query?.topics).toEqual(QUERY_TOPICS);
    expect((query?.toBlock ?? 0) - (query?.fromBlock ?? 0) + 1).toBe(Number(RECEIPT_LOG_SPAN));
    expect(Math.min(...reads)).toBeGreaterThanOrEqual(PRUNED);
    expect(reads.length).toBeLessThanOrEqual(4);
  });

  it("converges when the block time drifted from the head's", async () => {
    // 2 s blocks up to 59.95M, 1 s after: the head's rate guesses 50k blocks off.
    const time = (n: number) =>
      n <= 59_950_000 ? GENESIS + 2 * n : GENESIS + 2 * 59_950_000 + (n - 59_950_000);
    const at = 59_900_000;
    const { publicClient, queries, reads } = await chain(time, at);
    await expect(find(publicClient, time(at))).resolves.toBe(TX);
    expect(queries).toHaveLength(1);
    expect(Math.min(...reads)).toBeGreaterThanOrEqual(PRUNED);
  });

  it("covers blocks that share the attestation's timestamp", async () => {
    // Ten blocks a second: the log sits a few blocks past the first match.
    const time = (n: number) => GENESIS + Math.floor(n / 10);
    const at = HEAD - 5_003;
    const { publicClient, queries } = await chain(time, at);
    await expect(find(publicClient, time(at))).resolves.toBe(TX);
    expect(queries.every((q) => q.toBlock - q.fromBlock + 1 <= LOG_CAP)).toBe(true);
  });

  it("finds the pre-ERC-8262#54 log a v2 Oracle emits", async () => {
    const time = (n: number) => GENESIS + 2 * n;
    const at = HEAD - 1_000;
    const { publicClient, queries } = await chain(time, at, true);
    await expect(find(publicClient, time(at))).resolves.toBe(TX);
    expect(queries.map((q) => q.topics)).toEqual([QUERY_TOPICS]);
  });

  it("reads as no tx when the block has no matching log", async () => {
    const time = (n: number) => GENESIS + 2 * n;
    const { publicClient, queries } = await chain(time, null);
    await expect(find(publicClient, time(HEAD - 1_000))).resolves.toBeNull();
    expect(queries).toHaveLength(1);
  });

  it("asks for no logs when no block has the timestamp", async () => {
    const time = (n: number) => GENESIS + 2 * n;
    const { publicClient, queries } = await chain(time, HEAD - 1_000);
    await expect(find(publicClient, time(HEAD - 1_000) + 1)).resolves.toBeNull();
    expect(queries).toHaveLength(0);
  });
});
