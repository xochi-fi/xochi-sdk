/**
 * Publisher keystore decryption against a keystore written by Foundry
 * (`cast wallet import`, scrypt), the format the role provisions.
 */

import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadPublisherAccount } from "../src/keystore.ts";

const KEYSTORE = fileURLToPath(new URL("./fixtures/publisher.keystore.json", import.meta.url));

describe("publisher keystore", () => {
  it("decrypts a Foundry keystore to its account (anvil dev account 4)", () => {
    expect(loadPublisherAccount(KEYSTORE, "fixture-password").address).toBe(
      "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
    );
  });

  it("refuses a wrong password through the MAC", () => {
    expect(() => loadPublisherAccount(KEYSTORE, "wrong-password")).toThrow(/MAC mismatch/);
  });
});
