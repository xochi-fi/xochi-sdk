// @vitest-environment jsdom

import { beforeEach, expect, it } from "vitest";
import { readRecentRecipientEntries, readRecentRecipients, rememberRecipient } from "./recent.js";

beforeEach(() => localStorage.clear());

it("keeps the five newest unique recipients, newest first", () => {
  for (const input of ["one.eth", "two.eth", "three.eth", "four.eth", "five.eth", "six.eth"]) {
    rememberRecipient({ input, kind: "ens" });
  }
  rememberRecipient({ input: "two.eth", kind: "ens" });
  expect(readRecentRecipients()).toEqual([
    "two.eth",
    "six.eth",
    "five.eth",
    "four.eth",
    "three.eth",
  ]);
});

it("ignores malformed storage", () => {
  localStorage.setItem("xochi.swap.recentRecipients", "{");
  expect(readRecentRecipients()).toEqual([]);
  localStorage.setItem(
    "xochi.swap.recentRecipients",
    JSON.stringify(["alice.eth", {}, " ", "alice.eth"]),
  );
  expect(readRecentRecipients()).toEqual(["alice.eth"]);
});

it("recalls a gateway name without its possibly single-use address", () => {
  const address = "0x1111111111111111111111111111111111111111";
  rememberRecipient({ input: "pay.fkey.id", kind: "ens", address, gatewayAddress: true });
  rememberRecipient({ input: "vitalik.eth", kind: "ens", address });
  expect(readRecentRecipientEntries()).toEqual([
    { input: "vitalik.eth", kind: "ens", name: "vitalik.eth", address },
    { input: "pay.fkey.id", kind: "ens", name: "pay.fkey.id", address: undefined },
  ]);
});
