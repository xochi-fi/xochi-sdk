/**
 * Standard ERC-5564 scheme-1 payments to `address(P')`, held to ScopeLift.
 *
 * `vectors/scopelift-stealth-vectors.json` was produced by
 * `@scopelift/stealth-address-sdk` (generator in `vectors/generators/`): the stealth
 * address, view tag, stealth key and 57-byte metadata are ScopeLift's output, so every
 * equality below has a side this repo cannot edit.
 */

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { ethers } from "ethers";
import {
  ERC5564_NATIVE_SELECTOR,
  ERC5564_NATIVE_TOKEN,
  STANDARD_METADATA_BYTES,
  announcedPayout,
  checkViewTag,
  computeMetaAddress,
  computeStealthAddress,
  decodeAnnouncementMetadata,
  decodeStandardAnnouncementMetadata,
  deriveStealthOwner,
  type StealthAnnouncement,
} from "@xochi/signer";

interface ScopeLiftVector {
  name: string;
  spending_priv: string;
  viewing_priv: string;
  spending_pub: string;
  viewing_pub: string;
  ephemeral_priv: string;
  ephemeral_pub: string;
  stealth_address: string;
  view_tag: string;
  stealth_priv: string;
  metadata: string;
  parsed_metadata: {
    viewTag: string;
    functionIdentifier: string;
    contractAddress: string;
    amount: string;
  };
}

const { vectors } = JSON.parse(
  readFileSync(new URL("./vectors/scopelift-stealth-vectors.json", import.meta.url), "utf8"),
) as { vectors: ScopeLiftVector[] };

const announcementOf = (v: ScopeLiftVector): StealthAnnouncement => ({
  schemeId: 1,
  stealthAddress: v.stealth_address,
  caller: "0x0000000000000000000000000000000000000000",
  ephemeralPubKey: v.ephemeral_pub,
  metadata: v.metadata,
  blockNumber: 0,
  txHash: "0x00",
  logIndex: 0,
});

/** A 109-byte Xochi blob: [viewTag][token][selector][amount][factory][salt]. */
const LEGACY_METADATA =
  "0x65" +
  "a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" +
  "a9059cbb" +
  (1_965_845).toString(16).padStart(64, "0") +
  "13e9ed32155810fdbd067d4522c492d6f68e5944" +
  "0".repeat(64);

describe("ScopeLift scheme-1 vectors", () => {
  it("covers ERC-20 and native ETH", () => {
    expect(vectors.map((v) => v.name)).toEqual(["erc20-usdc", "erc20-usdc-2", "eth-native"]);
  });

  for (const v of vectors) {
    describe(v.name, () => {
      it("is found by the Xochi receiver: view tag, then address(P') equals the announcement", () => {
        const announcement = announcementOf(v);
        expect(checkViewTag(announcement, v.viewing_priv)).toBe(true);
        const owner = deriveStealthOwner(announcement, v.spending_priv, v.viewing_priv);
        expect(owner.stealthEOA.toLowerCase()).toBe(v.stealth_address.toLowerCase());
        expect(ethers.hexlify(owner.stealthPrivKey)).toBe(v.stealth_priv);
      });

      it("is what the Xochi sender side derives for the same keys", () => {
        const sent = computeStealthAddress(
          computeMetaAddress(v.spending_pub, v.viewing_pub, 1),
          v.ephemeral_priv,
        );
        expect(sent.stealthAddress).toBe(v.stealth_address.toLowerCase());
        expect(sent.ephemeralPubKey).toBe(v.ephemeral_pub);
        expect(sent.viewTag).toBe(parseInt(v.view_tag, 16));
      });

      it("decodes the 57-byte metadata as ScopeLift's parseMetadata does", () => {
        const decoded = decodeStandardAnnouncementMetadata(v.metadata);
        expect(decoded).toEqual({
          viewTag: parseInt(v.parsed_metadata.viewTag, 16),
          selector: v.parsed_metadata.functionIdentifier.toLowerCase(),
          token: v.parsed_metadata.contractAddress.toLowerCase(),
          amount: BigInt(v.parsed_metadata.amount),
        });
        expect((v.metadata.length - 2) / 2).toBe(STANDARD_METADATA_BYTES);
      });

      it("is unreadable as the 109-byte Xochi layout", () => {
        expect(decodeAnnouncementMetadata(v.metadata)).toBeNull();
      });
    });
  }

  it("names native ETH with ERC-5564's selector and token", () => {
    const eth = vectors.find((v) => v.name === "eth-native")!;
    const decoded = decodeStandardAnnouncementMetadata(eth.metadata)!;
    expect(decoded.selector).toBe(ERC5564_NATIVE_SELECTOR);
    expect(decoded.token).toBe(ERC5564_NATIVE_TOKEN);
  });
});

describe("decodeStandardAnnouncementMetadata", () => {
  const v = vectors[0]!;

  it("is null below 57 bytes or on non-hex", () => {
    expect(decodeStandardAnnouncementMetadata(v.metadata.slice(0, -2))).toBeNull();
    expect(decodeStandardAnnouncementMetadata("0x65")).toBeNull();
    expect(decodeStandardAnnouncementMetadata("0x" + "zz".repeat(57))).toBeNull();
  });

  it("ignores bytes a sender appends past the 57", () => {
    expect(decodeStandardAnnouncementMetadata(v.metadata + "deadbeef")).toEqual(
      decodeStandardAnnouncementMetadata(v.metadata),
    );
  });
});

describe("announcedPayout reads the layout the matched scheme implies", () => {
  const v = vectors[0]!;
  const usdc = v.parsed_metadata.contractAddress.toLowerCase();

  it("eip7702: the 57-byte layout", () => {
    const announcement = announcementOf(v);
    expect(announcedPayout({ announcement, accountScheme: "eip7702" })).toEqual({
      token: usdc,
      amount: 1_965_845n,
    });
    // The same bytes under the legacy layout are too short to read.
    expect(announcedPayout({ announcement, accountScheme: "simple_account" })).toBeNull();
  });

  it("simple_account, or no scheme: the 109-byte layout", () => {
    const announcement = { ...announcementOf(v), metadata: LEGACY_METADATA };
    const expected = { token: usdc, amount: 1_965_845n };
    expect(announcedPayout({ announcement, accountScheme: "simple_account" })).toEqual(expected);
    expect(announcedPayout({ announcement })).toEqual(expected);
    // Under the standard layout the token and selector swap places: not USDC.
    expect(announcedPayout({ announcement, accountScheme: "eip7702" })?.token).not.toBe(usdc);
  });
});
