import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";

import { deriveErc8499Root } from "../src/erc8499-root";

const phrase24 = [...Array<string>(23).fill("abandon"), "art"].join(" ");
const phrase12 = "legal winner thank year wave sausage worth useful legal winner thank yellow";

// Root rows in the ERC-8499 draft pinned in erc8499-root.ts.
const root24WithoutPassphrase =
  "31a48aa502c800ed2e98d6ea19e8121861876ac755601b53f3772c4c910cc292" +
  "e8f1650268f6df3f7b7f030536b6b4e55a13b0d673b24e7e6a8fdecb9c5854ed";

describe("ERC-8499 phrase-to-root", () => {
  it.each([
    [phrase24, "", root24WithoutPassphrase],
    [
      phrase24,
      "TREZOR",
      "36115dbd5c9909f705901905fdfcd5b59af8a03773b107a4cbc01de190810425" +
        "edabf87db6ceaebf3684dbfaf5ea46ec34d2b91a0d7661310b03b4ec1b5202bf",
    ],
    [
      phrase12,
      "TREZOR",
      "c9f92a198541dcb5caf89f801827ef3baa8aafadcd3cee67d973ddbced8edad2" +
        "30dd8e77b5d30e60650c5d6ac22328a701b0e87ef959ea6a78c7e170354c3fbf",
    ],
  ])("matches published root %#", (phrase, passphrase, expected) => {
    expect(bytesToHex(deriveErc8499Root(phrase, passphrase))).toBe(expected);
  });

  it("canonicalizes case, whitespace and unambiguous English prefixes", () => {
    const abbreviated = phrase24.replaceAll("abandon", "aban").toUpperCase().replaceAll(" ", "\t ");
    expect(bytesToHex(deriveErc8499Root(` \n${abbreviated}  `))).toBe(root24WithoutPassphrase);
  });

  it.each([
    phrase24.replace(/^abandon/u, "ab"),
    phrase24.replace(/^abandon/u, "nonword"),
    phrase24.replace(/art$/u, "abandon"),
    "abandon art",
    "",
  ])("refuses an ambiguous, unknown or invalid phrase %#", (phrase) => {
    expect(() => deriveErc8499Root(phrase)).toThrow("Invalid English BIP-39 mnemonic");
  });

  it("applies NFKD to the passphrase and retains case and whitespace", () => {
    expect(deriveErc8499Root(phrase12, "é")).toEqual(deriveErc8499Root(phrase12, "e\u0301"));
    const root = deriveErc8499Root(phrase12, "TREZOR");
    expect(deriveErc8499Root(phrase12, "trezor")).not.toEqual(root);
    expect(deriveErc8499Root(phrase12, " TREZOR ")).not.toEqual(root);
  });
});
