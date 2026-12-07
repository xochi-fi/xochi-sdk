/**
 * Reading a just-issued root back from a lagging, load-balanced RPC: a stub
 * transport answers `isValidCredentialRoot` with false a set number of times
 * (a node a few blocks behind the issuer's publish), then true.
 */

import { readFileSync } from "node:fs";
import type { IssuedCredential } from "@xochi/sdk";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import { parseDeployment } from "@xochi/sdk/deployments";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  type PublicClient,
} from "viem";
import { describe, expect, it } from "vitest";

import { ROOT_READ_BACK_DELAYS_MS, proveCredential, waitForLiveRoot } from "./flow.js";

const DEPLOYMENT = parseDeployment(
  JSON.parse(
    readFileSync(
      new URL("../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json", import.meta.url),
      "utf8",
    ),
  ) as unknown,
  84532,
);
const ROOT = `0x${"2a".repeat(32)}` as Hex;

/** A node that reports `ROOT` not live for the first `stale` reads, then live. */
function laggingNode(stale: number): { publicClient: PublicClient; reads: () => number } {
  let reads = 0;
  const publicClient = createPublicClient({
    transport: custom({
      request: ({ method, params }: { method: string; params?: unknown }) => {
        if (method !== "eth_call") throw new Error(`unexpected ${method}`);
        const [call] = params as [{ to: string; data: Hex }];
        expect(call.to.toLowerCase()).toBe(DEPLOYMENT.contracts.ERC8262Oracle.toLowerCase());
        const decoded = decodeFunctionData({ abi: ORACLE_ABI, data: call.data });
        expect(decoded.functionName).toBe("isValidCredentialRoot");
        expect(decoded.args).toEqual([ROOT]);
        reads += 1;
        return Promise.resolve(
          encodeFunctionResult({
            abi: ORACLE_ABI,
            functionName: "isValidCredentialRoot",
            result: reads > stale,
          }),
        );
      },
    }),
  });
  return { publicClient, reads: () => reads };
}

describe("waitForLiveRoot", () => {
  it("is bounded: 5 reads over 10 s by default", () => {
    expect(ROOT_READ_BACK_DELAYS_MS).toHaveLength(4);
    expect(ROOT_READ_BACK_DELAYS_MS.reduce((sum, ms) => sum + ms, 0)).toBe(10_000);
  });

  it("reads a live root once", async () => {
    const node = laggingNode(0);
    const slept: number[] = [];
    const live = await waitForLiveRoot({
      publicClient: node.publicClient,
      deployment: DEPLOYMENT,
      root: ROOT,
      sleep: (ms) => (slept.push(ms), Promise.resolve()),
    });
    expect(live).toBe(true);
    expect(node.reads()).toBe(1);
    expect(slept).toEqual([]);
  });

  it("rides out a node that lags for three reads", async () => {
    const node = laggingNode(3);
    const slept: number[] = [];
    const live = await waitForLiveRoot({
      publicClient: node.publicClient,
      deployment: DEPLOYMENT,
      root: ROOT,
      sleep: (ms) => (slept.push(ms), Promise.resolve()),
    });
    expect(live).toBe(true);
    expect(node.reads()).toBe(4);
    expect(slept).toEqual(ROOT_READ_BACK_DELAYS_MS.slice(0, 3));
  });

  it("reports not live once every read says so", async () => {
    const node = laggingNode(Number.POSITIVE_INFINITY);
    const slept: number[] = [];
    const live = await waitForLiveRoot({
      publicClient: node.publicClient,
      deployment: DEPLOYMENT,
      root: ROOT,
      sleep: (ms) => (slept.push(ms), Promise.resolve()),
    });
    expect(live).toBe(false);
    expect(node.reads()).toBe(ROOT_READ_BACK_DELAYS_MS.length + 1);
    expect(slept).toEqual(ROOT_READ_BACK_DELAYS_MS);
  });
});

describe("proveCredential against a lagging node", () => {
  const credential = { credentialRoot: ROOT } as IssuedCredential;

  it("keeps the user-facing message when the root never turns live", async () => {
    const node = laggingNode(Number.POSITIVE_INFINITY);
    await expect(
      proveCredential({
        deployment: DEPLOYMENT,
        credential,
        jurisdictionId: 0,
        publicClient: node.publicClient,
        proofTimestamp: 0,
        rootReadBackDelaysMs: [0, 0, 0, 0],
      }),
    ).rejects.toThrow("The credential's root is not live on the Oracle; request a new credential");
    expect(node.reads()).toBe(5);
  });
});
