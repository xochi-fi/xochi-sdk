import { describe, expect, it } from "vitest";
import { handleForPayee, peerPayeeHash, recipientIsPayee } from "./payeeHash.js";

// The Revolut deposit `and7080` registered (Base, deposit 11298): its on-chain
// payeeDetailsHash, as Peer's indexer lists it.
const AND7080 = "0xc6dee44a6d80c2b5ea41734bfeb18f0f76dd0c34587d40f8e81449dc9b78531b";

describe("Peer's payee hash", () => {
  it("is keccak256 of the handle, as the deposit recorded it", () => {
    expect(peerPayeeHash("and7080")).toBe(AND7080);
    expect(peerPayeeHash("@and7080")).not.toBe(AND7080);
  });

  it.each([
    "and7080",
    " and7080 ",
    "@and7080",
    "@AND7080",
    "https://revolut.me/and7080",
    "revolut.me/and7080/",
  ])("shows %j as the handle that hashes to the payee", (handle) => {
    expect(handleForPayee(handle, AND7080)).toBe("and7080");
  });

  it("finds no form of another handle", () => {
    expect(handleForPayee("and7081", AND7080)).toBeUndefined();
    expect(handleForPayee("", AND7080)).toBeUndefined();
  });

  it.each([
    ["and7080", true],
    // Peer hashes the username as listed: any other form fails its attestation.
    ["@and7080", false],
    ["AND7080", false],
    [" and7080", false],
    ["and7081", false],
    ["", false],
    [undefined, false],
    [7080, false],
  ] as const)("reads a Revolut recipient %j as the payee: %s", (recipient, expected) => {
    expect(recipientIsPayee(recipient, AND7080)).toBe(expected);
  });
});
