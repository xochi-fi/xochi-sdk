// @vitest-environment jsdom
/**
 * A settled announcement costs a scan nothing: no factory `getAddress`, no balance
 * read, so it is never listed and never prepared. Its restealth root is still
 * collected, and what is stored cannot be tied to an announcement without the
 * viewing key.
 *
 * The RPC boundary is a counting stub; key derivation and matching stay real,
 * driven by the shared reverse-stealth vectors.
 */
import type { Hex, PublicClient } from "viem";
import { hexToBytes } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveStealthOwner, type StealthAnnouncement } from "@xochi/signer";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { STORAGE_KEYS } from "../constants.js";
import vectors from "./reverse-stealth-vectors.json";
import { scanAnnouncements, type MatchedSource } from "./stealth.js";
import {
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

const scan = (client: PublicClient, sources?: MatchedSource[]) =>
  scanAnnouncements([announcement], SPENDING, VIEWING, client, SIMPLE_ACCOUNT_FACTORY, BASE, {
    sources,
    settled: readStealthSettled(),
  });

afterEach(() => {
  localStorage.clear();
  resetStealthSettledMemory();
  vi.restoreAllMocks();
});

describe("settled Stealth announcements are skipped", () => {
  it("reads the chain for an announcement that is not marked", async () => {
    const { client, calls } = countingClient(1_983_259n);
    const payments = await scan(client);
    expect(payments).toHaveLength(1);
    expect(calls).toEqual(["getAddress", "balanceOf"]);
  });

  it("makes no RPC call for a marked announcement and lists nothing", async () => {
    markStealthSettled(VIEWING, BASE, announcement, "simple_account");
    const { client, calls } = countingClient(198n);
    const sources: MatchedSource[] = [];

    const payments = await scan(client, sources);

    expect(payments).toEqual([]);
    expect(calls).toEqual([]);
    // The claim may have parked the payout at the user's own P'': its root stays.
    const { stealthEOA } = deriveStealthOwner(announcement, SPENDING, VIEWING);
    expect(sources).toEqual([{ owner: stealthEOA, token: USDC_BASE }]);
  });

  it("does not skip a mark made under another identity, chain or log", async () => {
    markStealthSettled(OTHER_VIEWING, BASE, announcement, "simple_account");
    markStealthSettled(VIEWING, 1, announcement, "simple_account");
    markStealthSettled(VIEWING, BASE, { ...announcement, logIndex: 4 }, "simple_account");
    const { client, calls } = countingClient(1_983_259n);

    expect(await scan(client)).toHaveLength(1);
    expect(calls).toEqual(["getAddress", "balanceOf"]);
  });

  it("stores only viewing-key-keyed hashes", () => {
    markStealthSettled(VIEWING, BASE, announcement, "simple_account");
    const stored = localStorage.getItem(STORAGE_KEYS.stealthSettled) ?? "";
    const { ids } = JSON.parse(stored) as { ids: string[] };

    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/^0x[0-9a-f]{64}$/);
    expect(stored).not.toContain(ANNOUNCE_TX.slice(2));
    expect(stored.toLowerCase()).not.toContain(COUNTERFACTUAL.slice(2).toLowerCase());
    expect(stored).not.toContain(USDC_BASE.slice(2));
  });

  it("keeps the newest marks within the cap", () => {
    for (let logIndex = 0; logIndex <= MAX_ENTRIES; logIndex++)
      markStealthSettled(VIEWING, BASE, { txHash: ANNOUNCE_TX, logIndex }, "eip7702");
    expect(readStealthSettled().size).toBe(MAX_ENTRIES);
  });

  it("still skips for this page when storage refuses the write", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    markStealthSettled(VIEWING, BASE, announcement, "simple_account");
    const { client, calls } = countingClient(198n);

    expect(await scan(client)).toEqual([]);
    expect(calls).toEqual([]);
  });
});
