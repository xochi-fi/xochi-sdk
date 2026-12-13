// The CLI's own assembly, pinned to `@xochi/spec` (SPEC §2.4, §2.5): the matcher order,
// the restealth hops a scan walks, and the first-op fields and calldata of a 7702 claim.
// Read from the in-repo spec, which the signer is tested against too.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ethers } from "ethers";
import {
  computeUserOpHash,
  decodeErc20TransferExecute,
  deriveStealthKeys,
  restealthDestination,
  signEip7702Authorization,
  signUserOpHash,
  type UserOperationV08,
} from "@xochi/signer";
import { encodeExecuteTransfer, recoverStealthKey } from "../src/common.js";
import { ENTRYPOINT_V08_ADDRESS } from "../src/constants.js";
import { matchAnnouncement } from "../src/scan.js";
import { firstOpFields } from "../src/userop.js";

const spec = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../packages/spec/conformance/${name}`, import.meta.url), "utf8"),
  );
const stealth = spec("stealth.json") as { vectors: Array<Record<string, string>> };
const s7702 = spec("stealth-7702.json");
const userop = spec("userop-eip7702.json");

const recipient = stealth.vectors.find((v) => v.name === s7702.recipient)!;
const keys = deriveStealthKeys(recipient.signature!);
// No vector reaches the chain: a 57-byte announcement never decodes as a legacy one.
const offline = {} as ethers.JsonRpcProvider;

describe("stealth-7702.json match: address(P') first, view tag alone is not a match", () => {
  for (const v of s7702.match.vectors) {
    it(v.name, async () => {
      const announcement = {
        schemeId: 1,
        stealthAddress: v.announcement.stealth_address,
        caller: ethers.ZeroAddress,
        ephemeralPubKey: v.announcement.ephemeral_pub,
        metadata: v.announcement.metadata,
        blockNumber: 0,
        txHash: ethers.ZeroHash,
        logIndex: 0,
      };
      const match = await matchAnnouncement(offline, 8453, announcement, keys);
      if (!v.expected_address_match) {
        expect(match).toBeNull();
        return;
      }
      expect(match).toMatchObject({ scheme: "eip7702", hop: 0 });
      expect(match!.account.toLowerCase()).toBe(v.expected_stealth_address);
      const key = recoverStealthKey(keys, v.announcement.ephemeral_pub, match!.stealthEOA);
      expect(key.privateKey).toBe(v.expected_stealth_priv);
    });
  }
});

describe("stealth-7702.json restealth: every hop is recoverable and claimable", () => {
  for (const v of s7702.restealth.vectors) {
    it(v.name, () => {
      expect(v.spending_pub).toBe(keys.spendingPubKey);
      const dest = restealthDestination(keys, v.source_stealth_address);
      expect(dest.stealthAddress).toBe(v.expected_stealth_address);
      expect(dest.ephemeralPubKey).toBe(v.expected_ephemeral_pub);
      // What `scan` prints for the hop is what `claim` takes back.
      const key = recoverStealthKey(keys, dest.ephemeralPubKey, v.expected_stealth_address);
      expect(key.privateKey).toBe(v.expected_stealth_priv);
    });
  }

  it("walks P' -> P'' -> P''' with the same keys", () => {
    let source = s7702.restealth.vectors[0].source_stealth_address as string;
    const seen = new Set<string>();
    for (let hop = 0; hop < 3; hop++) {
      const dest = restealthDestination(keys, source);
      recoverStealthKey(keys, dest.ephemeralPubKey, dest.stealthAddress);
      expect(seen.has(dest.stealthAddress)).toBe(false);
      seen.add(dest.stealthAddress);
      source = dest.stealthAddress;
    }
  });
});

describe("userop-eip7702.json: the claim op the CLI assembles", () => {
  for (const c of userop.cases) {
    it(c.name, () => {
      const op = c.userOperation as UserOperationV08 & { eip7702Auth?: Record<string, string> };
      // callData: execute(token, 0, transfer(to, amount)), rebuilt from its decoded parts.
      const call = decodeErc20TransferExecute(op.callData);
      expect(encodeExecuteTransfer(call.token, call.to, call.amount)).toBe(op.callData);

      if (op.eip7702Auth) {
        const fields = firstOpFields(
          signEip7702Authorization(
            { chainId: c.chainId, address: userop.delegate, nonce: c.authorization.nonce },
            userop.ownerPrivateKey,
          ),
        );
        const wire = c.authorization.wire as Record<string, string>;
        expect(fields.factory).toBe("0x7702000000000000000000000000000000000000");
        expect(fields.factoryData).toBe("0x");
        for (const k of ["address", "r", "s"]) {
          expect(fields.eip7702Auth[k]!.toLowerCase()).toBe(wire[k]!.toLowerCase());
        }
        for (const k of ["chainId", "nonce", "yParity"]) {
          expect(BigInt(fields.eip7702Auth[k]!)).toBe(BigInt(wire[k]!));
        }
      }

      const hash = computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, c.chainId);
      expect(hash).toBe(c.userOpHash);
      expect(signUserOpHash(hash, userop.ownerPrivateKey)).toBe(c.signature);
    });
  }
});
