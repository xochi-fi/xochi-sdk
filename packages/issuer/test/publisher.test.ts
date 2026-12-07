/**
 * The read-back after a landed publish, against a lagging, load-balanced RPC:
 * a stub transport answers `isValidCredentialRoot` at the receipt's block with
 * stale data (not live, or the node has not seen the block) a set number of
 * times, then live. No chain, no anvil.
 */

import type { ERC8262Oracle } from "@xochi/sdk";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  type PublicClient,
} from "viem";
import { describe, expect, it } from "vitest";

import { createLogger } from "../src/log.ts";
import { READ_BACK_DELAYS_MS, RootPublisher } from "../src/publisher.ts";

const ORACLE = "0xC07a6Cb873135474674c3eFb4769573583558386";
const ROOT = `0x${"2a".repeat(32)}` as Hex;
const TX = `0x${"77".repeat(32)}` as Hex;
const RECEIPT_BLOCK = 0x1234n;
const CHAIN_ID = 11155111;

type Stale = "not-live" | "unknown-block";

/** A node whose first reads of the root are `stale`, then live. */
function laggingNode(stale: Stale[]) {
  const blocks: string[] = [];
  const transport = custom(
    {
      request: ({ method, params }: { method: string; params?: unknown }) => {
        switch (method) {
          case "eth_chainId":
            return Promise.resolve(`0x${CHAIN_ID.toString(16)}`);
          case "eth_blockNumber":
            return Promise.resolve(`0x${(RECEIPT_BLOCK + 1n).toString(16)}`);
          case "eth_getTransactionReceipt":
            return Promise.resolve({
              transactionHash: TX,
              transactionIndex: "0x0",
              blockHash: `0x${"bb".repeat(32)}`,
              blockNumber: `0x${RECEIPT_BLOCK.toString(16)}`,
              from: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
              to: ORACLE,
              cumulativeGasUsed: "0x1",
              gasUsed: "0x1",
              effectiveGasPrice: "0x1",
              contractAddress: null,
              logs: [],
              logsBloom: `0x${"00".repeat(256)}`,
              status: "0x1",
              type: "0x2",
            });
          case "eth_call": {
            const [call, block] = params as [{ to: string; data: Hex }, string];
            expect(call.to.toLowerCase()).toBe(ORACLE.toLowerCase());
            const decoded = decodeFunctionData({ abi: ORACLE_ABI, data: call.data });
            expect(decoded.functionName).toBe("isValidCredentialRoot");
            expect(decoded.args).toEqual([ROOT]);
            blocks.push(block);
            const answer = stale.shift();
            if (answer === "unknown-block") return Promise.reject(new Error("header not found"));
            return Promise.resolve(
              encodeFunctionResult({
                abi: ORACLE_ABI,
                functionName: "isValidCredentialRoot",
                result: answer === undefined,
              }),
            );
          }
          default:
            return Promise.reject(new Error(`unexpected ${method}`));
        }
      },
    },
    { retryCount: 0 },
  );
  const publicClient = createPublicClient({ transport, pollingInterval: 10 }) as PublicClient;
  return { publicClient, blocks };
}

function publisher(publicClient: PublicClient, readBackDelaysMs: readonly number[]) {
  const lines: Record<string, unknown>[] = [];
  const sends: number[] = [];
  const oracle = {
    publishCredentialRoot: () => {
      sends.push(1);
      return Promise.resolve(TX);
    },
  } as unknown as ERC8262Oracle;
  const rootPublisher = new RootPublisher({
    publicClient,
    oracle,
    oracleAddress: ORACLE,
    chainId: CHAIN_ID,
    providerId: 1,
    logger: createLogger(Buffer.alloc(32), (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    }),
    readBackDelaysMs,
  });
  return { rootPublisher, lines, sends };
}

const PUBLICATION = {
  root: ROOT,
  cid: "bafy",
  notBefore: 0n,
  notAfter: 1n,
  signature: `0x${"11".repeat(65)}` as Hex,
};

describe("RootPublisher read-back", () => {
  it("is bounded: 5 reads over 10 s by default", () => {
    expect(READ_BACK_DELAYS_MS).toHaveLength(4);
    expect(READ_BACK_DELAYS_MS.reduce((sum, ms) => sum + ms, 0)).toBe(10_000);
  });

  it("reads a landed root once, at the receipt's block", async () => {
    const node = laggingNode([]);
    const { rootPublisher, lines } = publisher(node.publicClient, [5, 5, 5, 5]);
    await expect(rootPublisher.publish(PUBLICATION)).resolves.toBe(TX);
    expect(node.blocks).toEqual([`0x${RECEIPT_BLOCK.toString(16)}`]);
    expect(lines).toEqual([]);
  });

  it("rides out stale reads and logs each retry with chain id and root", async () => {
    const node = laggingNode(["unknown-block", "not-live", "not-live"]);
    const { rootPublisher, lines, sends } = publisher(node.publicClient, [5, 5, 5, 5]);
    await expect(rootPublisher.publish(PUBLICATION)).resolves.toBe(TX);
    expect(sends).toHaveLength(1);
    expect(node.blocks).toEqual(Array(4).fill(`0x${RECEIPT_BLOCK.toString(16)}`));
    expect(lines.map((line) => line.event)).toEqual(Array(3).fill("publish_read_back_retry"));
    for (const [index, line] of lines.entries()) {
      expect(line).toMatchObject({
        level: "warn",
        chainId: CHAIN_ID,
        root: ROOT,
        tx: TX,
        block: RECEIPT_BLOCK.toString(),
        read: index + 1,
        reads: 5,
      });
    }
    expect(lines[0]?.outcome).toMatch(/header not found/);
    expect(lines[1]?.outcome).toBe("not live");
  });

  it("keeps a landed publish when every read is stale, with a warning", async () => {
    const node = laggingNode(Array<Stale>(5).fill("not-live"));
    const { rootPublisher, lines, sends } = publisher(node.publicClient, [5, 5, 5, 5]);
    // The status-1 receipt stands: the caller commits the publication, never resends.
    await expect(rootPublisher.publish(PUBLICATION)).resolves.toBe(TX);
    expect(sends).toHaveLength(1);
    expect(node.blocks).toHaveLength(5);
    expect(lines.map((line) => line.event)).toEqual([
      ...Array<string>(4).fill("publish_read_back_retry"),
      "publish_read_back_failed",
    ]);
    expect(lines.at(-1)).toMatchObject({
      level: "warn",
      chainId: CHAIN_ID,
      root: ROOT,
      tx: TX,
      reads: 5,
      outcome: "not live",
    });
  });

  it("keeps a landed publish when every read errors", async () => {
    const node = laggingNode(Array<Stale>(5).fill("unknown-block"));
    const { rootPublisher, lines } = publisher(node.publicClient, [5, 5, 5, 5]);
    await expect(rootPublisher.publish(PUBLICATION)).resolves.toBe(TX);
    expect(lines.at(-1)?.event).toBe("publish_read_back_failed");
    expect(lines.at(-1)?.outcome).toMatch(/header not found/);
  });
});
