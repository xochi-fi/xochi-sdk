// SPEC §2.2: the XochiIntent domain's `chainId` is the intent's `fromChainId`. Graded over every
// intent `@xochi/spec` records, so the check is held to orders it did not write.

import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "fs";

import { assertIntentMatchesRequest, XochiIntentMismatchError } from "../src/index";

type Signable = { domain: Record<string, any>; message: Record<string, any> };

/** Every typed XochiIntent under `node`, in file order. */
function intents(node: any): Signable[] {
  if (node === null || typeof node !== "object") return [];
  const own = node.domain && node.message?.fromChainId !== undefined ? [node as Signable] : [];
  return [...own, ...Object.values(node).flatMap(intents)];
}

const recorded = (file: string) =>
  intents(
    JSON.parse(fs.readFileSync(new URL(`../../spec/conformance/${file}`, import.meta.url), "utf8")),
  );

const verify = (eip712: Signable, from_chain_id?: number) => {
  const { wallet, recipient, settlementPreference, deadline } = eip712.message;
  vi.setSystemTime(Number(deadline) * 1000);
  assertIntentMatchesRequest(
    {
      wallet,
      recipient_address: recipient,
      settlement_preference: settlementPreference,
      from_chain_id,
    },
    { eip712 },
  );
};

describe("the intent's signing domain is on its origin chain", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["conformance.json", 17, ["public", "stealth"]],
    ["atomic-sale-order-id.json", 55, ["public", "shielded", "stealth"]],
    ["quote-guarantee.json", 71, ["public", "shielded", "stealth"]],
  ])("%s: every recorded intent verifies, and none on another chain", (file, count, modes) => {
    const all = recorded(file);
    expect(all).toHaveLength(count);
    expect([...new Set(all.map((s) => s.message.settlementPreference))].sort()).toEqual(modes);
    for (const signable of all) {
      expect(() => verify(signable)).not.toThrow();
      const { fromChainId, toChainId } = signable.message;
      // The destination chain is the likeliest wrong answer; a same-chain order has none.
      const other = String(toChainId) === String(fromChainId) ? 1 : toChainId;
      for (const chainId of [other, undefined])
        expect(() => verify({ ...signable, domain: { ...signable.domain, chainId } })).toThrow(
          XochiIntentMismatchError,
        );
    }
  });

  it("a message and domain moved to another chain together are refused by the fromChainId check", () => {
    const [{ domain, message }] = recorded("conformance.json") as [Signable];
    const moved = {
      domain: { ...domain, chainId: 56 },
      message: { ...message, fromChainId: 56 },
    };
    expect(() => verify(moved, message.fromChainId)).toThrow("intent fromChainId is 56");
    expect(() => verify({ domain, message }, message.fromChainId)).not.toThrow();
  });
});
