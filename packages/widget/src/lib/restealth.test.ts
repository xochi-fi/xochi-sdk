/**
 * The private default destination and the restealth scan set (item 416 stage 0).
 * Destinations from `@xochi/spec` `conformance/stealth-7702.json` (`restealth`).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { hexToBytes, type Hex, type PublicClient } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { heldPrivateKey } from "./heldMove/keys.js";
import { MAX_RESTEALTH_HOPS, privateDestination, scanRestealth } from "./restealth.js";

interface RestealthVector {
  name: string;
  spending_priv: Hex;
  viewing_priv: Hex;
  spending_pub: string;
  viewing_pub: string;
  source_stealth_address: string;
  expected_stealth_address: string;
}
const { restealth } = JSON.parse(
  readFileSync(new URL("../../../spec/conformance/stealth-7702.json", import.meta.url), "utf8"),
) as { restealth: { vectors: RestealthVector[] } };
const keysOf = (v: RestealthVector) => ({
  spendingKey: hexToBytes(v.spending_priv),
  viewingKey: hexToBytes(v.viewing_priv),
  spendingPubKey: v.spending_pub,
  viewingPubKey: v.viewing_pub,
});
const V = restealth.vectors[0];
const KEYS = keysOf(V);
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

function chain(balances: Record<string, bigint>, nonces: Record<string, number> = {}) {
  const readContract = vi.fn((args: { args: [string] }) =>
    Promise.resolve(balances[args.args[0].toLowerCase()] ?? 0n),
  );
  const getTransactionCount = vi.fn((args: { address: string }) =>
    Promise.resolve(nonces[args.address.toLowerCase()] ?? 0),
  );
  return {
    client: { readContract, getTransactionCount } as unknown as PublicClient,
    readContract,
    getTransactionCount,
  };
}

describe("privateDestination", () => {
  it.each(restealth.vectors)("is the spec's P'': $name", (v) => {
    expect(privateDestination(keysOf(v), v.source_stealth_address).toLowerCase()).toBe(
      v.expected_stealth_address,
    );
  });

  it("refuses keys whose public halves are not theirs (a P'' nobody recovers)", () => {
    expect(() =>
      privateDestination({ ...KEYS, viewingPubKey: KEYS.spendingPubKey }, V.source_stealth_address),
    ).toThrow();
  });
});

describe("scanRestealth", () => {
  const P2 = V.expected_stealth_address;
  const source = { owner: V.source_stealth_address as Hex, token: USDC };

  it("lists a funded P'' and stops at an unclaimed hop", async () => {
    const { client, getTransactionCount } = chain({ [P2]: 5n });
    const held = await scanRestealth([source, source], KEYS, client, 8453);
    expect(held).toEqual([
      { chainId: 8453, address: P2, source: source.owner.toLowerCase(), token: USDC, amount: 5n },
    ]);
    // Deduplicated: one walk per source, one hop each.
    expect(getTransactionCount).toHaveBeenCalledTimes(1);
  });

  it("walks past a claimed P'' to P''' (SPEC §2.4: recovery walks every hop)", async () => {
    const P3 = privateDestination(KEYS, P2).toLowerCase();
    const { client } = chain({ [P3]: 7n }, { [P2]: 1 });
    const held = await scanRestealth([source], KEYS, client, 8453);
    expect(held).toEqual([{ chainId: 8453, address: P3, source: P2, token: USDC, amount: 7n }]);
  });

  it("names every address that has sent an op, empty or not", async () => {
    const P3 = privateDestination(KEYS, P2).toLowerCase();
    const { client } = chain({ [P3]: 7n }, { [P2]: 1 });
    const moved: Parameters<typeof scanRestealth>[4] = [];
    await scanRestealth([source], KEYS, client, 8453, moved);
    expect(moved.map((row) => [row.address, row.amount])).toEqual([[P2, 0n]]);
  });

  it("stops after MAX_RESTEALTH_HOPS", async () => {
    const { client, getTransactionCount } = chain({});
    getTransactionCount.mockResolvedValue(1);
    await scanRestealth([source], KEYS, client, 8453);
    expect(getTransactionCount).toHaveBeenCalledTimes(MAX_RESTEALTH_HOPS);
  });

  it("throws on a failed read: an unread hop is never reported empty", async () => {
    const { client, readContract } = chain({});
    readContract.mockRejectedValueOnce(new Error("rpc down"));
    await expect(scanRestealth([source], KEYS, client, 8453)).rejects.toThrow("rpc down");
  });
});

describe("heldPrivateKey", () => {
  it.each(restealth.vectors)("controls the spec's P'': $name", (v) => {
    const key = heldPrivateKey(keysOf(v), {
      address: v.expected_stealth_address,
      source: v.source_stealth_address,
    });
    expect(privateKeyToAddress(key).toLowerCase()).toBe(v.expected_stealth_address);
  });

  it("refuses a row these keys did not find", () => {
    expect(() =>
      heldPrivateKey(KEYS, { address: USDC, source: V.source_stealth_address }),
    ).toThrow();
  });
});
