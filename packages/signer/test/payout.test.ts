import { base58, bech32, bech32m } from "@scure/base";
import { ed25519 } from "@noble/curves/ed25519";
import { describe, expect, it } from "vitest";
import {
  assertFirmPayoutFloor,
  isBitcoinRecipient,
  isSolanaRecipient,
  sameBitcoinRecipient,
} from "../src/payout";

describe("item 312 recipient encodings", () => {
  it.each([20, 32])("checks mainnet SegWit v0 programs of %i bytes", (size) => {
    const words = [0, ...bech32.toWords(new Uint8Array(size).fill(7))];
    const mainnet = bech32.encode("bc", words);
    expect(isBitcoinRecipient(mainnet)).toBe(true);
    expect(sameBitcoinRecipient(mainnet, mainnet.toUpperCase())).toBe(true);
    expect(isBitcoinRecipient(mainnet.replace("bc", "BC"))).toBe(false);
    expect(isBitcoinRecipient(bech32.encode("tb", words))).toBe(false);
    expect(isBitcoinRecipient(bech32m.encode("bc", words))).toBe(false);
  });

  it("checks mainnet Taproot version, checksum and program size", () => {
    const words = [1, ...bech32m.toWords(new Uint8Array(32).fill(5))];
    expect(isBitcoinRecipient(bech32m.encode("bc", words))).toBe(true);
    expect(isBitcoinRecipient(bech32.encode("bc", words))).toBe(false);
    expect(isBitcoinRecipient(bech32m.encode("bc", words.slice(0, -2)))).toBe(false);
  });

  it("requires a Solana owner public key", () => {
    expect(isSolanaRecipient(base58.encode(ed25519.getPublicKey(new Uint8Array(32))))).toBe(true);
    expect(isSolanaRecipient(base58.encode(new Uint8Array(31)))).toBe(false);
    expect(isSolanaRecipient("11111111111111111111111111111111")).toBe(false);
  });
});

describe("item 312 signed floor", () => {
  const valid = {
    delivery: "at_least",
    guaranteedToAmount: "995",
    expectedToAmount: "1000",
    toAmount: "995",
    signedToAmount: "995",
    expiresAt: 1796000000,
    signedDeadline: "1796000000",
  };
  it("requires the guarantee to match the signed payout and the expiry to match the signed deadline", () => {
    expect(assertFirmPayoutFloor(valid)).toBe("995");
    for (const fields of [
      { signedDeadline: "1796000001" },
      { expectedToAmount: "994" },
      { signedToAmount: "994" },
      { delivery: "exact" },
    ]) {
      expect(() => assertFirmPayoutFloor({ ...valid, ...fields })).toThrow();
    }
  });
  it.each(["0", "-1", "1e6", "1,000", "01", 1000])(
    "rejects malformed atomic amount %s",
    (amount) => {
      expect(() => assertFirmPayoutFloor({ ...valid, guaranteedToAmount: amount })).toThrow();
    },
  );
});
