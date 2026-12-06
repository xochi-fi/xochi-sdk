/**
 * `readReceiptRecord` against a local JSON-RPC server: a transaction the
 * chain does not know is no record, but an RPC failure is an error the panel
 * shows with a retry, never "not on this device".
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createPublicClient, http, type PublicClient } from "viem";
import { afterEach, describe, expect, it } from "vitest";

import { readReceiptRecord } from "./receipt.js";

const KEY = {
  chainId: 84532,
  oracle: "0xC07a6Cb873135474674c3eFb4769573583558386",
  jurisdictionId: 0,
  holder: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
} as const;
const TX = `0x6055${"0".repeat(56)}22f5` as const;
const PIH = `0x${"ab".repeat(32)}` as const;

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

/** A node answering every call with `answer(method)`: a JSON-RPC result, or an HTTP status. */
async function node(
  answer: (method: string) => { result: unknown } | number,
): Promise<PublicClient> {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const call = JSON.parse(body) as { id: number; method: string };
      const reply = answer(call.method);
      if (typeof reply === "number") {
        res.writeHead(reply).end("upstream down");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: reply.result }));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return createPublicClient({
    transport: http(`http://127.0.0.1:${String(port)}`, { retryCount: 0 }),
  });
}

describe("readReceiptRecord", () => {
  it("reads a transaction the chain does not know as no record", async () => {
    const publicClient = await node(() => ({ result: null }));
    await expect(
      readReceiptRecord({ publicClient, key: KEY, txHash: TX, publicInputsHash: PIH }),
    ).resolves.toBeNull();
  });

  it("throws on an RPC failure, so the panel can offer a retry", async () => {
    const publicClient = await node(() => 503);
    await expect(
      readReceiptRecord({ publicClient, key: KEY, txHash: TX, publicInputsHash: PIH }),
    ).rejects.toThrow();
  });
});
