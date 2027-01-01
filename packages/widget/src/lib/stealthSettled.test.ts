// @vitest-environment jsdom
/**
 * An announcement mark (a final claim from this browser) costs a scan nothing: no
 * factory `getAddress`, no balance read, never listed. Its restealth root is still
 * collected. An address mark (the service said already claimed) skips nothing and
 * holds only while the balance is below the announced amount. A history scan reads
 * past every mark and clears what it disproves. Nothing stored can be tied to an
 * announcement without the viewing key.
 *
 * The RPC boundary is a counting stub; key derivation and matching stay real,
 * driven by the shared reverse-stealth vectors.
 */
import type { Hex, PublicClient } from "viem";
import { claimEvent } from "../test/claimEvent.js";
import { concat, sha256, stringToBytes, hexToBytes } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveStealthOwner, type StealthAnnouncement } from "@xochi/signer";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { STORAGE_KEYS } from "../constants.js";
import vectors from "./reverse-stealth-vectors.json";
import { scanAnnouncements, type MatchedSource } from "./stealth.js";
import {
  addressMarkId,
  announcementMarkId,
  clearStealthSettled,
  markSettledWhenFinal,
  markStealthSettled,
  MAX_ENTRIES,
  readStealthSettled,
  resetStealthSettledMemory,
} from "./stealthSettled.js";

interface ReverseVector {
  spending_priv: string;
  viewing_priv: string;
  ephemeral_pub: string;
  view_tag: number;
}

const [v] = vectors as ReverseVector[];
const SPENDING = hexToBytes(v.spending_priv as Hex);
const VIEWING = hexToBytes(v.viewing_priv as Hex);
const OTHER_VIEWING = hexToBytes(`0x${"07".repeat(32)}`);

const BASE = 8453;
const COUNTERFACTUAL = "0x00000000000000000000000000000000cAfEBabe" as Hex;
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ANNOUNCE_TX = `0x072e591c${"0".repeat(56)}` as Hex;

const announcement: StealthAnnouncement = {
  schemeId: 1,
  stealthAddress: COUNTERFACTUAL,
  caller: "0x8d7d8acfc25e999273394f7ab44c239806724e2b",
  ephemeralPubKey: v.ephemeral_pub,
  metadata:
    "0x" +
    v.view_tag.toString(16).padStart(2, "0") +
    USDC_BASE.slice(2) +
    "a9059cbb" +
    1_983_259n.toString(16).padStart(64, "0") +
    SIMPLE_ACCOUNT_FACTORY.slice(2).toLowerCase() +
    "0".repeat(64),
  blockNumber: 52_940_191,
  txHash: ANNOUNCE_TX,
  logIndex: 3,
};

/** Counts every `eth_call`; the factory answers the counterfactual, the token a balance. */
function countingClient(balance: bigint) {
  const calls: string[] = [];
  const readContract = (params: { functionName: string }): Promise<unknown> => {
    calls.push(params.functionName);
    return Promise.resolve(params.functionName === "balanceOf" ? balance : COUNTERFACTUAL);
  };
  return { client: { readContract } as unknown as PublicClient, calls };
}

const scan = (
  client: PublicClient,
  options: { sources?: MatchedSource[]; ignoreSettled?: boolean; disproved?: Hex[] } = {},
  rows: StealthAnnouncement[] = [announcement],
) =>
  scanAnnouncements(rows, SPENDING, VIEWING, client, SIMPLE_ACCOUNT_FACTORY, BASE, {
    ...options,
    settled: readStealthSettled(),
  });

const claimed = (viewingKey = VIEWING, chainId = BASE, row = announcement) =>
  markStealthSettled(announcementMarkId(viewingKey, chainId, row, "simple_account"));

afterEach(() => {
  localStorage.clear();
  resetStealthSettledMemory();
  vi.restoreAllMocks();
});

describe("announcement marks: a final claim from this browser", () => {
  it("reads the chain for an announcement that is not marked", async () => {
    const { client, calls } = countingClient(1_983_259n);
    expect(await scan(client)).toHaveLength(1);
    expect(calls).toEqual(["getAddress", "balanceOf"]);
  });

  it("makes no RPC call for a marked announcement and lists nothing", async () => {
    claimed();
    const { client, calls } = countingClient(198n);
    const sources: MatchedSource[] = [];

    expect(await scan(client, { sources })).toEqual([]);
    expect(calls).toEqual([]);
    // The claim may have parked the payout at the user's own P'': its root stays.
    const { stealthEOA } = deriveStealthOwner(announcement, SPENDING, VIEWING);
    expect(sources).toEqual([{ owner: stealthEOA, token: USDC_BASE }]);
  });

  it("keeps the restealth root of a marked eip7702 payment, with no RPC", async () => {
    const { stealthEOA } = deriveStealthOwner(announcement, SPENDING, VIEWING);
    const standard: StealthAnnouncement = {
      ...announcement,
      stealthAddress: stealthEOA,
      // [viewTag][selector][token][amount]: the 57-byte ERC-5564 layout.
      metadata:
        "0x" +
        v.view_tag.toString(16).padStart(2, "0") +
        "a9059cbb" +
        USDC_BASE.slice(2) +
        1_983_259n.toString(16).padStart(64, "0"),
    };
    markStealthSettled(announcementMarkId(VIEWING, BASE, standard, "eip7702"));
    const { client, calls } = countingClient(198n);
    const sources: MatchedSource[] = [];

    expect(await scan(client, { sources }, [standard])).toEqual([]);
    expect(calls).toEqual([]);
    expect(sources).toEqual([{ owner: stealthEOA, token: USDC_BASE }]);
  });

  it("does not skip a mark made under another identity, chain or log", async () => {
    claimed(OTHER_VIEWING);
    claimed(VIEWING, 1);
    claimed(VIEWING, BASE, { ...announcement, logIndex: 4 });
    const { client, calls } = countingClient(1_983_259n);

    expect(await scan(client)).toHaveLength(1);
    expect(calls).toEqual(["getAddress", "balanceOf"]);
  });
});

describe("v1 announcement marks across reloads", () => {
  // Reproduce the old writer independently of the current id implementation.
  const legacy = sha256(
    concat([
      stringToBytes("xochi-stealth-settled:v1"),
      VIEWING,
      stringToBytes(`${BASE}:${ANNOUNCE_TX}:3:simple_account`),
    ]),
  );
  async function reload(client: PublicClient, history = false) {
    resetStealthSettledMemory();
    const disproved: Hex[] = [];
    const rows = await scan(client, { disproved, ignoreSettled: history });
    clearStealthSettled(disproved);
    return rows;
  }

  it.each([1n, 1_983_259n])("keeps a positive balance of %s visible", async (amount) => {
    markStealthSettled(legacy);
    const { client } = countingClient(amount);
    expect(await reload(client)).toMatchObject([{ amount: amount.toString() }]);
    expect(readStealthSettled().size).toBe(0);
    expect(await reload(client)).toHaveLength(1);
  });

  it("retries an unreadable balance and caches only a verified zero until history finds funds", async () => {
    markStealthSettled(legacy);
    const { client, calls } = countingClient(0n);
    vi.spyOn(client, "readContract")
      .mockResolvedValueOnce(COUNTERFACTUAL)
      .mockRejectedValueOnce(new Error("offline"));
    await expect(reload(client)).rejects.toThrow();
    expect([...readStealthSettled()]).toEqual([legacy]);
    expect(await reload(client)).toEqual([]);
    expect(readStealthSettled().has(legacy)).toBe(false);
    expect(
      readStealthSettled().has(announcementMarkId(VIEWING, BASE, announcement, "simple_account")),
    ).toBe(false);
    expect(await reload(client)).toEqual([]);
    expect(calls).toEqual(["getAddress", "balanceOf"]);
    const funded = countingClient(1n);
    expect(await reload(funded.client, true)).toHaveLength(1);
    expect(await reload(funded.client)).toHaveLength(1);
  });
});

describe("address marks: the service said already claimed", () => {
  const markAddress = () =>
    markStealthSettled(addressMarkId(VIEWING, BASE, announcement.stealthAddress));

  it("still reads the balance, and flags a row below the announced amount", async () => {
    markAddress();
    const { client, calls } = countingClient(198n);
    const [row] = await scan(client);

    expect(calls).toEqual(["getAddress", "balanceOf"]);
    expect(row).toMatchObject({ amount: "198", serviceClaimed: true });
  });

  it("is disproved by a balance that reaches the announced amount (a reused address)", async () => {
    markAddress();
    const disproved: Hex[] = [];
    const { client } = countingClient(1_983_259n);
    const [row] = await scan(client, { disproved });

    expect(row.serviceClaimed).toBeUndefined();
    expect(disproved).toEqual([addressMarkId(VIEWING, BASE, announcement.stealthAddress)]);
  });
});

describe("history scan: the reset path", () => {
  it("reads past an announcement mark and reports it disproved by a full balance", async () => {
    claimed();
    const disproved: Hex[] = [];
    const { client, calls } = countingClient(1_983_259n);

    expect(await scan(client, { ignoreSettled: true, disproved })).toHaveLength(1);
    expect(calls).toEqual(["getAddress", "balanceOf"]);
    expect(disproved).toEqual([announcementMarkId(VIEWING, BASE, announcement, "simple_account")]);

    clearStealthSettled(disproved);
    expect(readStealthSettled().size).toBe(0);
  });

  it("keeps an announcement mark whose balance stays below the announced amount", async () => {
    claimed();
    const disproved: Hex[] = [];
    const { client } = countingClient(198n);

    expect(await scan(client, { ignoreSettled: true, disproved })).toHaveLength(1);
    expect(disproved).toEqual([]);
  });
});

describe("finality: a claim marks only once it is deep enough", () => {
  const TX = `0x${"34".repeat(32)}` as Hex;
  const OP = `0x${"56".repeat(32)}` as Hex;
  const ID = announcementMarkId(VIEWING, BASE, announcement, "simple_account");
  const noWait = { pollMs: 0, sleep: () => Promise.resolve() };

  function chain(
    receipts: ({
      status: "success" | "reverted";
      blockNumber: bigint;
      logs?: unknown;
      transactionHash?: Hex;
    } | null)[],
    heads: bigint[],
  ) {
    let r = 0;
    let h = 0;
    return {
      getTransactionReceipt: () => {
        const receipt = receipts[Math.min(r++, receipts.length - 1)];
        return receipt
          ? Promise.resolve({ transactionHash: TX, logs: [claimEvent(OP)], ...receipt })
          : Promise.reject(new Error("not found"));
      },
      getBlockNumber: () => Promise.resolve(heads[Math.min(h++, heads.length - 1)]),
    } as unknown as Pick<PublicClient, "getTransactionReceipt" | "getBlockNumber">;
  }

  it("writes the mark once the receipt is twelve blocks deep", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const client = chain([null, { status: "success", blockNumber: 100n }], [100n, 105n, 111n]);
    expect(await markSettledWhenFinal(client, TX, OP, ID, noWait)).toBe(true);
    resetStealthSettledMemory();
    expect([...readStealthSettled()]).toEqual([ID]);
    const funded = countingClient(1_983_259n);
    expect(await scan(funded.client)).toEqual([]);
    expect(funded.calls).toEqual([]);
  });

  it.each([
    ["failed operation", { logs: [claimEvent(OP, false)] }],
    ["missing event", { logs: [] }],
    ["malformed logs", { logs: null }],
    ["malformed event", { logs: [{ ...claimEvent(OP), data: "0x" }] }],
    ["wrong emitter", { logs: [{ ...claimEvent(OP), address: COUNTERFACTUAL }] }],
    ["wrong operation", { logs: [claimEvent(TX)] }],
    ["wrong transaction", { transactionHash: OP }],
    ["wrong log transaction", { logs: [{ ...claimEvent(OP), transactionHash: OP }] }],
    ["removed event", { logs: [{ ...claimEvent(OP), removed: true }] }],
  ] as const)("keeps funded claims discoverable after %s", async (_, override) => {
    const client = chain([{ status: "success", blockNumber: 100n, ...override }], [111n]);
    const onFinal = vi.fn();
    expect(await markSettledWhenFinal(client, TX, OP, ID, { ...noWait, onFinal })).toBe(false);
    expect(onFinal).not.toHaveBeenCalled();
    resetStealthSettledMemory();
    expect(await scan(countingClient(1_983_259n).client)).toHaveLength(1);
  });

  it("writes nothing for a reverted receipt", async () => {
    const client = chain([{ status: "reverted", blockNumber: 100n }], [200n]);
    expect(await markSettledWhenFinal(client, TX, OP, ID, noWait)).toBe(false);
    expect(readStealthSettled().size).toBe(0);
    expect(await scan(countingClient(1_983_259n).client)).toHaveLength(1);
  });

  it("writes nothing when the claim never gets deep enough before the deadline", async () => {
    let t = 0;
    const client = chain([{ status: "success", blockNumber: 100n }], [100n]);
    const result = await markSettledWhenFinal(client, TX, OP, ID, {
      ...noWait,
      timeoutMs: 10,
      now: () => (t += 5),
    });
    expect(result).toBe(false);
    expect(readStealthSettled().size).toBe(0);
    expect(await scan(countingClient(1_983_259n).client)).toHaveLength(1);
  });

  it("writes nothing once aborted", async () => {
    const controller = new AbortController();
    const client = chain([{ status: "success", blockNumber: 100n }], [200n]);
    client.getBlockNumber = async () => {
      controller.abort();
      return 200n;
    };
    expect(
      await markSettledWhenFinal(client, TX, OP, ID, { ...noWait, signal: controller.signal }),
    ).toBe(false);
    expect(readStealthSettled().size).toBe(0);
    expect(await scan(countingClient(1_983_259n).client)).toHaveLength(1);
  });
});

describe("storage", () => {
  it("stores only viewing-key-keyed hashes", () => {
    claimed();
    markStealthSettled(addressMarkId(VIEWING, BASE, announcement.stealthAddress));
    const stored = localStorage.getItem(STORAGE_KEYS.stealthSettled) ?? "";
    const { ids } = JSON.parse(stored) as { ids: string[] };

    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(/^0x[0-9a-f]{64}$/);
    expect(stored).not.toContain(ANNOUNCE_TX.slice(2));
    expect(stored.toLowerCase()).not.toContain(COUNTERFACTUAL.slice(2).toLowerCase());
    expect(stored).not.toContain(USDC_BASE.slice(2));
  });

  it("keeps the newest marks within the cap", () => {
    for (let logIndex = 0; logIndex <= MAX_ENTRIES; logIndex++)
      markStealthSettled(
        announcementMarkId(VIEWING, BASE, { txHash: ANNOUNCE_TX, logIndex }, "eip7702"),
      );
    expect(readStealthSettled().size).toBe(MAX_ENTRIES);
  });

  it("still skips for this page when storage refuses the write", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    claimed();
    const { client, calls } = countingClient(198n);

    expect(await scan(client)).toEqual([]);
    expect(calls).toEqual([]);
  });
});
