// Properties of the stealth sets that byte-equality alone does not pin.
// Determinism: generators.test.ts; schema: schemas.test.ts.

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const SPEC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(SPEC, "../..");
const json = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));

describe("stealth.json", () => {
  // Riddler vendored the signer's file at 6da48e4b (test/fork/xochi/fixtures/
  // xochi_sdk_stealth_vectors.json); the published set must stay those vectors.
  it("carries exactly @xochi/signer's stealth_vectors.json", () => {
    const signer = json(path.join(REPO, "packages/signer/test/vectors/stealth_vectors.json"));
    const spec = json(path.join(SPEC, "conformance/stealth.json"));
    expect(spec.vectors).toEqual(Array.isArray(signer) ? signer : signer.vectors);
  });
});

describe("stealth-7702.json", () => {
  const set = json(path.join(SPEC, "conformance/stealth-7702.json"));

  it("pins the authorization digest on 8453, 42161, 84532 and 1, never chainId 0", () => {
    const chains = set.authorization.vectors.map((v: { chain_id: number }) => v.chain_id);
    for (const c of [8453, 42161, 84532, 1]) expect(chains).toContain(c);
    expect(chains).not.toContain(0);
    const digests = set.authorization.vectors.map(
      (v: { expected_digest: string }) => v.expected_digest,
    );
    expect(new Set(digests).size).toBe(digests.length);
  });

  it("restealth does not depend on the source address spelling", () => {
    const [a, b] = set.restealth.vectors;
    expect(a.source_stealth_address).not.toBe(b.source_stealth_address);
    expect(a.expected_stealth_address).toBe(b.expected_stealth_address);
  });

  it("every metadata blob is 57 bytes", () => {
    for (const v of set.metadata.vectors) expect((v.expected_metadata.length - 2) / 2).toBe(57);
  });
});
