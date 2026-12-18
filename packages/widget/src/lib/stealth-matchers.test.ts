/**
 * Both scheme-1 matchers are permanent (`@xochi/spec` SPEC §2.4, item 416): a build
 * that drops either hides real payouts, and a client rollback to such a build is
 * forbidden once any chain pays `eip7702`. This file fails if either matcher, or
 * their order, goes. Vectors: `conformance/stealth-7702.json` (`match`).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { hexToBytes, type Hex, type PublicClient } from "viem";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { scanAnnouncements, type MatchedSource } from "./stealth.js";
import { privateDestination } from "./restealth.js";
import { hasStealthSponsorPath } from "../hooks/useStealthScanner.js";

const spec = JSON.parse(
  readFileSync(new URL("../../../spec/conformance/stealth-7702.json", import.meta.url), "utf8"),
) as {
  restealth: {
    vectors: {
      spending_priv: Hex;
      viewing_priv: Hex;
      spending_pub: string;
      viewing_pub: string;
      source_stealth_address: string;
      expected_stealth_address: string;
    }[];
  };
  match: {
    vectors: {
      name: string;
      announcement: { stealth_address: string; ephemeral_pub: string; metadata: string };
      expected_stealth_address: string | null;
      expected_address_match: boolean;
    }[];
  };
};
const SPENDING = hexToBytes(spec.restealth.vectors[0].spending_priv);
const VIEWING = hexToBytes(spec.restealth.vectors[0].viewing_priv);
const vector = (name: string) => spec.match.vectors.find((v) => v.name === name)!;

const announcement = (name: string, logIndex: number) => {
  const v = vector(name).announcement;
  return {
    schemeId: 1,
    stealthAddress: v.stealth_address,
    caller: "0x0000000000000000000000000000000000000000",
    ephemeralPubKey: v.ephemeral_pub,
    metadata: v.metadata,
    blockNumber: 1,
    txHash: `0x${"aa".repeat(32)}`,
    logIndex,
  };
};

/** The factory answers the legacy vector's announced address for the vector's owner. */
function client() {
  const owner = vector("legacy-counterfactual-falls-through").expected_stealth_address!;
  const counterfactual = vector("legacy-counterfactual-falls-through").announcement.stealth_address;
  const readContract = vi.fn((args: { functionName: string; args: [string] }) => {
    if (args.functionName === "getAddress")
      return Promise.resolve(
        args.args[0].toLowerCase() === owner ? counterfactual : `0x${"00".repeat(20)}`,
      );
    return Promise.resolve(1_000_000n);
  });
  return { client: { readContract } as unknown as PublicClient, readContract };
}

const scan = (c: PublicClient) =>
  scanAnnouncements(
    [
      announcement("eip7702-payout-matches", 0),
      announcement("legacy-counterfactual-falls-through", 1),
      announcement("other-recipient-view-tag-miss", 2),
      announcement("other-recipient-view-tag-collision", 3),
    ],
    SPENDING,
    VIEWING,
    c,
    SIMPLE_ACCOUNT_FACTORY as Hex,
    8453,
  );

describe("both stealth matchers stay (do not remove either)", () => {
  it("address(P') == announced matches as eip7702, with no factory read", async () => {
    const { client: c, readContract } = client();
    const payments = await scanAnnouncements(
      [announcement("eip7702-payout-matches", 0)],
      SPENDING,
      VIEWING,
      c,
      SIMPLE_ACCOUNT_FACTORY as Hex,
      8453,
    );
    expect(payments.map((p) => p.accountScheme)).toEqual(["eip7702"]);
    expect(readContract.mock.calls.filter(([args]) => args.functionName === "getAddress")).toEqual(
      [],
    );
  });

  it("counterfactual(owner) under a trusted factory still matches as simple_account", async () => {
    const { client: c } = client();
    const payments = await scan(c);
    expect(payments.find((p) => p.announcement.logIndex === 1)?.accountScheme).toBe(
      "simple_account",
    );
  });

  it("matches exactly the vectors that expect a match", async () => {
    const { client: c } = client();
    const payments = await scan(c);
    expect(payments.map((p) => p.announcement.logIndex).sort()).toEqual([0, 1]);
  });

  it("the source keeps the address(P') check ahead of the counterfactual read", () => {
    const source = readFileSync(new URL("./stealth.ts", import.meta.url), "utf8");
    const body = source.slice(source.indexOf("async function matchAnnouncement("));
    const standard = body.indexOf("stealthEOA.toLowerCase() === announced");
    const legacy = body.indexOf("computeCounterfactualAddress(");
    expect(standard).toBeGreaterThan(-1);
    expect(legacy).toBeGreaterThan(-1);
    expect(standard).toBeLessThan(legacy);
    // The default is on: no caller can drop the standard matcher by forgetting it.
    expect(source).toContain("{ standardPayouts = true }: StealthScanOptions");
  });

  it("discovers standard payouts even where there is no sponsored path", async () => {
    const hook = readFileSync(new URL("../hooks/useStealthScanner.ts", import.meta.url), "utf8");
    expect(hook).toContain("{ standardPayouts: true, sources, settled }");
    expect(hook).not.toMatch(/STEALTH_EIP7702_PAYOUT|stealthPayout/);
    expect(hook).toContain("TRUSTED_STEALTH_FACTORIES[chainId]");

    const chainId = 10;
    const { client: c } = client();
    const [payment] = await scanAnnouncements(
      [announcement("eip7702-payout-matches", 0)],
      SPENDING,
      VIEWING,
      c,
      [],
      chainId,
    );
    expect(payment?.accountScheme).toBe("eip7702");
    expect(hasStealthSponsorPath({ ...payment!, chainId })).toBe(false);
  });

  it("restealth roots are address(P'), the owner EOA, for both schemes (matches the CLI)", async () => {
    // SPEC §2.4: a legacy payout restealths from its OWNER, never the counterfactual.
    const { client: c } = client();
    const sources: MatchedSource[] = [];
    // The legacy row in the Xochi 109-byte layout, as a real SimpleAccount payout
    // is announced (the vector's fixture carries the 57-byte one).
    const legacy = announcement("legacy-counterfactual-falls-through", 1);
    legacy.metadata =
      "0x85" +
      "833589fcd6edb6e08f4c7c32d4f71b54bda02913" +
      "a9059cbb" +
      (1_000_000).toString(16).padStart(64, "0") +
      SIMPLE_ACCOUNT_FACTORY.slice(2).toLowerCase() +
      "0".repeat(64);
    await scanAnnouncements(
      [announcement("eip7702-payout-matches", 0), legacy],
      SPENDING,
      VIEWING,
      c,
      SIMPLE_ACCOUNT_FACTORY as Hex,
      8453,
      { sources },
    );
    const owner = vector("legacy-counterfactual-falls-through").expected_stealth_address!;
    expect(sources.map((s) => s.owner.toLowerCase())).toEqual([owner, owner]);
    const restealth = spec.restealth.vectors[0];
    expect(restealth.source_stealth_address).toBe(owner);
    const keys = {
      spendingKey: SPENDING,
      viewingKey: VIEWING,
      spendingPubKey: restealth.spending_pub,
      viewingPubKey: restealth.viewing_pub,
    };
    for (const source of sources)
      expect(privateDestination(keys, source.owner).toLowerCase()).toBe(
        restealth.expected_stealth_address,
      );
  });
});
