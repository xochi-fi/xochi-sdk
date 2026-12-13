// The stealth `eip7702` payout against `@xochi/spec`'s stealth.json, stealth-7702.json and
// userop-eip7702.json (SPEC §2.4, §2.5): the files Riddler and the Xochi client vendor. The
// spec generator computes them with noble and viem, never with this package, so these checks
// are not circular.
//
// A mismatch means @xochi/signer moved without the spec, or the vectors were edited by hand.

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { ethers } from "ethers";

import {
  checkViewTag,
  computeEip7702AuthorizationHash,
  computeStealthAddress,
  computeUserOpHash,
  decodeStandardAnnouncementMetadata,
  deriveStealthKeys,
  deriveStealthOwner,
  encodeStandardAnnouncementMetadata,
  restealthDestination,
  restealthEphemeralKey,
  signEip7702Authorization,
  signUserOpHash,
  type UserOperationV08,
} from "@xochi/signer";

const CONFORMANCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../spec/conformance",
);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (f: string): any => JSON.parse(fs.readFileSync(path.join(CONFORMANCE, f), "utf8"));

const stealth = load("stealth.json");
const set = load("stealth-7702.json");
const userops = load("userop-eip7702.json");

describe("stealth.json", () => {
  for (const v of stealth.vectors) {
    if (v.type === "derive_keys") {
      it(`derive_keys ${v.name}`, () => {
        const k = deriveStealthKeys(v.signature);
        expect(ethers.hexlify(k.spendingKey)).toBe(v.spending_priv);
        expect(ethers.hexlify(k.viewingKey)).toBe(v.viewing_priv);
        expect(k.spendingPubKey).toBe(v.spending_pub);
        expect(k.viewingPubKey).toBe(v.viewing_pub);
      });
    } else {
      it(`generate ${v.name}`, () => {
        const g = computeStealthAddress(
          { spendingPubKey: v.spending_pub, viewingPubKey: v.viewing_pub, chainId: 1 },
          v.ephemeral_priv,
        );
        expect(g.stealthAddress).toBe(v.expected_stealth_address);
        expect(g.ephemeralPubKey).toBe(v.expected_ephemeral_pub);
        expect(g.viewTag).toBe(v.expected_view_tag);
      });
    }
  }
});

describe("stealth-7702.json metadata", () => {
  for (const v of set.metadata.vectors) {
    it(v.name, () => {
      const amount = BigInt(v.amount);
      expect(
        encodeStandardAnnouncementMetadata({ viewTag: v.view_tag, token: v.token, amount }),
      ).toBe(v.expected_metadata);
      expect(decodeStandardAnnouncementMetadata(v.expected_metadata)).toEqual({
        viewTag: v.view_tag,
        selector: v.selector,
        token: v.token,
        amount,
      });
    });
  }

  it("refuses a view tag that is not a byte and an amount past uint256", () => {
    const token = set.metadata.vectors[0].token;
    expect(() => encodeStandardAnnouncementMetadata({ viewTag: 256, token, amount: 1n })).toThrow();
    expect(() =>
      encodeStandardAnnouncementMetadata({ viewTag: 0, token, amount: 1n << 256n }),
    ).toThrow();
  });
});

describe("stealth-7702.json match", () => {
  const keys = stealth.vectors.find((v: { name: string }) => v.name === set.recipient);
  for (const v of set.match.vectors) {
    it(v.name, () => {
      const a = v.announcement;
      const tag = checkViewTag(
        { ephemeralPubKey: a.ephemeral_pub, metadata: a.metadata },
        keys.viewing_priv,
      );
      expect(tag).toBe(v.expected_view_tag_match);
      if (!tag) return;
      const owner = deriveStealthOwner(
        { ephemeralPubKey: a.ephemeral_pub },
        keys.spending_priv,
        keys.viewing_priv,
      );
      expect(owner.stealthEOA.toLowerCase()).toBe(v.expected_stealth_address);
      const matched = owner.stealthEOA.toLowerCase() === a.stealth_address;
      expect(matched).toBe(v.expected_address_match);
      if (matched) expect(ethers.hexlify(owner.stealthPrivKey)).toBe(v.expected_stealth_priv);
    });
  }
});

describe("stealth-7702.json restealth", () => {
  for (const v of set.restealth.vectors) {
    it(v.name, () => {
      expect(restealthEphemeralKey(v.viewing_priv, v.source_stealth_address)).toBe(
        v.expected_ephemeral_priv,
      );
      const dest = restealthDestination(
        {
          spendingKey: ethers.getBytes(v.spending_priv),
          viewingKey: ethers.getBytes(v.viewing_priv),
          spendingPubKey: v.spending_pub,
          viewingPubKey: v.viewing_pub,
        },
        v.source_stealth_address,
      );
      expect(dest.stealthAddress).toBe(v.expected_stealth_address);
      expect(dest.ephemeralPubKey).toBe(v.expected_ephemeral_pub);
      expect(dest.viewTag).toBe(v.expected_view_tag);
      // Recoverable from the keys alone.
      const owner = deriveStealthOwner(
        { ephemeralPubKey: dest.ephemeralPubKey },
        v.spending_priv,
        v.viewing_priv,
      );
      expect(owner.stealthEOA.toLowerCase()).toBe(v.expected_stealth_address);
      expect(ethers.hexlify(owner.stealthPrivKey)).toBe(v.expected_stealth_priv);
    });
  }

  it("refuses a source that is not an address", () => {
    expect(() => restealthEphemeralKey(set.restealth.vectors[0].viewing_priv, "0x1234")).toThrow();
  });

  // The stranded-funds case: a viewing key paired with someone else's meta-address. The
  // unchecked derivation would return a P'' that neither party can recover (R'' is never
  // announced), so a transfer to it loses the funds for everyone.
  it("refuses a viewing key paired with another recipient's public keys", () => {
    const mine = stealth.vectors.find((x: { name: string }) => x.name === "sig-a");
    const theirs = stealth.vectors.find((x: { name: string }) => x.name === "sig-b");
    const source = set.restealth.vectors[0].source_stealth_address;

    // What the unchecked derivation produced: unrecoverable by either party.
    const r = restealthEphemeralKey(mine.viewing_priv, source);
    const stranded = computeStealthAddress(
      { spendingPubKey: theirs.spending_pub, viewingPubKey: theirs.viewing_pub, chainId: 0 },
      r,
    );
    const byMine = deriveStealthOwner(
      { ephemeralPubKey: stranded.ephemeralPubKey },
      mine.spending_priv,
      mine.viewing_priv,
    );
    expect(byMine.stealthEOA.toLowerCase()).not.toBe(stranded.stealthAddress);
    const theirWalk = computeStealthAddress(
      { spendingPubKey: theirs.spending_pub, viewingPubKey: theirs.viewing_pub, chainId: 0 },
      restealthEphemeralKey(theirs.viewing_priv, source),
    );
    expect(theirWalk.stealthAddress).not.toBe(stranded.stealthAddress);

    // The checked derivation refuses both mixes.
    const keys = {
      spendingKey: ethers.getBytes(mine.spending_priv),
      viewingKey: ethers.getBytes(mine.viewing_priv),
    };
    expect(() =>
      restealthDestination(
        { ...keys, spendingPubKey: theirs.spending_pub, viewingPubKey: theirs.viewing_pub },
        source,
      ),
    ).toThrow(/recover/);
    expect(() =>
      restealthDestination(
        { ...keys, spendingPubKey: mine.spending_pub, viewingPubKey: theirs.viewing_pub },
        source,
      ),
    ).toThrow(/viewingPubKey/);
    expect(() =>
      restealthDestination(
        { ...keys, spendingPubKey: theirs.spending_pub, viewingPubKey: mine.viewing_pub },
        source,
      ),
    ).toThrow(/spendingPubKey/);
  });

  it("takes the keys deriveStealthKeys returns", () => {
    const sig = stealth.vectors.find((x: { name: string }) => x.name === "sig-a");
    const v = set.restealth.vectors[0];
    const dest = restealthDestination(deriveStealthKeys(sig.signature), v.source_stealth_address);
    expect(dest.stealthAddress).toBe(v.expected_stealth_address);
  });

  // The viewing key is hashed as raw bytes, so only the canonical form (32 bytes, in
  // [1, n-1]) is accepted: a short, zero or unreduced key would hash to another r.
  it("accepts only the canonical 32-byte viewing key", () => {
    const v = set.restealth.vectors[0];
    const source = v.source_stealth_address;
    const n = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
    const unreduced = "0x" + (BigInt(v.viewing_priv) + n).toString(16).padStart(64, "0");
    expect(restealthEphemeralKey(v.viewing_priv, source)).toBe(v.expected_ephemeral_priv);
    expect(restealthEphemeralKey(ethers.getBytes(v.viewing_priv), source)).toBe(
      v.expected_ephemeral_priv,
    );
    expect(() => restealthEphemeralKey(v.viewing_priv.slice(0, -2), source)).toThrow(/32 bytes/);
    expect(() => restealthEphemeralKey("0x" + "00".repeat(32), source)).toThrow(/canonical/);
    expect(() => restealthEphemeralKey("0x" + n.toString(16), source)).toThrow(/canonical/);
    if (BigInt(unreduced) < 1n << 256n) {
      expect(() => restealthEphemeralKey(unreduced, source)).toThrow(/canonical/);
    }
  });
});

describe("stealth-7702.json authorization", () => {
  const { stealth_priv, stealth_address } = set.authorization;
  for (const v of set.authorization.vectors) {
    it(v.name, () => {
      const tuple = { chainId: v.chain_id, address: v.address, nonce: v.nonce };
      expect(computeEip7702AuthorizationHash(tuple)).toBe(v.expected_digest);
      const signed = signEip7702Authorization(tuple, stealth_priv);
      expect(signed.r).toBe(v.expected_r);
      expect(signed.s).toBe(v.expected_s);
      expect(Number(signed.yParity)).toBe(v.expected_y_parity);
      expect(
        ethers.recoverAddress(v.expected_digest, { r: signed.r, s: signed.s, v: Number(signed.v) }),
      ).toBe(ethers.getAddress(stealth_address));
    });
  }
  it("refuses an authorization nonce of 2^64 or more", () => {
    const base = { chainId: 8453, address: set.constants.simple_7702 };
    expect(() => computeEip7702AuthorizationHash({ ...base, nonce: 1n << 64n })).toThrow(/2\^64/);
    expect(() => signEip7702Authorization({ ...base, nonce: 1n << 64n }, stealth_priv)).toThrow();
    expect(computeEip7702AuthorizationHash({ ...base, nonce: (1n << 64n) - 1n })).toMatch(
      /^0x[0-9a-f]{64}$/,
    );
  });

  for (const v of set.authorization.refusals) {
    it(`refuses ${v.name}`, () => {
      const tuple = { chainId: v.chain_id, address: v.address, nonce: v.nonce };
      expect(() => computeEip7702AuthorizationHash(tuple)).toThrow();
      expect(() => signEip7702Authorization(tuple, stealth_priv)).toThrow();
    });
  }
});

describe("userop-eip7702.json", () => {
  for (const c of userops.cases) {
    it(c.name, () => {
      const op = c.userOperation as UserOperationV08;
      expect(computeUserOpHash(op, userops.entryPoint, c.chainId)).toBe(c.userOpHash);
      expect(signUserOpHash(c.userOpHash, userops.ownerPrivateKey)).toBe(c.signature);
      if (c.authorization) {
        const tuple = {
          chainId: c.authorization.chainId,
          address: c.authorization.address,
          nonce: c.authorization.nonce,
        };
        expect(computeEip7702AuthorizationHash(tuple)).toBe(c.authorization.digest);
        const signed = signEip7702Authorization(tuple, userops.ownerPrivateKey);
        expect([signed.r, signed.s]).toEqual([c.authorization.r, c.authorization.s]);
      }
    });
  }
});
