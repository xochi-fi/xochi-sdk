// Stealth identity v2 (`stealth-identity.ts`) against three sources this package does not write:
//
//   - NIST ACVP FIPS 203 keyGen cases (`vectors/fips203-keygen-acvp.json`, vendored verbatim)
//     for the ML-KEM library, at ML-KEM-768 and ML-KEM-1024;
//   - ERC-8441's own keygen rows (`vectors/erc8441-keygen.json`, vendored verbatim);
//   - `@xochi/spec`'s stealth-identity.json, which its generator computes with noble directly.
//
// A mismatch with the first two means the library or the keygen is wrong; with the third, that
// this package moved without the spec or the vectors were edited by hand.

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { ml_kem1024, ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

import {
  computeMetaAddressFromKeys,
  computeStealthAddress,
  deriveErc8441KeygenSeed,
  deriveStealthIdentityV2,
  deriveStealthOwner,
  encodeErc8441MetaAddress,
  encodeMetaAddress,
  erc8441Keygen,
  erc8441MetaAddressBytes,
  generateStealthMasterSecret,
  ML_KEM_SIZES,
  STEALTH_IDENTITY_V2,
  STEALTH_V2_ML_KEM,
  StealthIdentityError,
  stealthIdentityId,
  zeroStealthIdentity,
  ERC8441_REVISION,
  type MlKemParameterSet,
} from "@xochi/signer";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (p: string): any => JSON.parse(fs.readFileSync(path.join(HERE, p), "utf8"));
const acvp = load("vectors/fips203-keygen-acvp.json");
const erc = load("vectors/erc8441-keygen.json").vectors;
const spec = load("../../spec/conformance/stealth-identity.json");

const bytes = (h: string) => hexToBytes(h.startsWith("0x") ? h.slice(2) : h);
const hex = (b: Uint8Array) => bytesToHex(b);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AcvpCase = { parameterSet: string; tcId: number } & Record<string, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Named = { name: string } & Record<string, any>;
const SETS: MlKemParameterSet[] = ["ML-KEM-768", "ML-KEM-1024"];

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(StealthIdentityError);
    return (e as StealthIdentityError).code;
  }
  throw new Error("expected a refusal");
}

describe("ML-KEM against NIST ACVP FIPS 203 keyGen", () => {
  const KEM = { "ML-KEM-768": ml_kem768, "ML-KEM-1024": ml_kem1024 } as const;

  it("vendors three cases of each parameter set", () => {
    const counts = SETS.map(
      (set) => acvp.cases.filter((c: { parameterSet: string }) => c.parameterSet === set).length,
    );
    expect(counts).toEqual([3, 3]);
  });

  it.each(
    (acvp.cases as AcvpCase[]).map((c): [string, number, AcvpCase] => [c.parameterSet, c.tcId, c]),
  )("%s tcId %i: KeyGen_internal(d, z) gives NIST's ek and dk", (set, _tcId, c) => {
    const { publicKey, secretKey } = KEM[set as MlKemParameterSet].keygen(
      new Uint8Array([...bytes(c.d), ...bytes(c.z)]),
    );
    expect(hex(publicKey)).toBe(c.ek.toLowerCase());
    expect(hex(secretKey)).toBe(c.dk.toLowerCase());
    expect(publicKey.length).toBe(ML_KEM_SIZES[set as MlKemParameterSet].encapsulationKey);
    expect(secretKey.length).toBe(ML_KEM_SIZES[set as MlKemParameterSet].decapsulationKey);
  });

  it.each(
    (acvp.cases as AcvpCase[]).map((c): [string, number, AcvpCase] => [c.parameterSet, c.tcId, c]),
  )("%s tcId %i: erc8441Keygen puts NIST's ek in the meta-address", (set, _tcId, c) => {
    const seed = new Uint8Array([
      ...bytes("11".repeat(32)),
      ...bytes("33".repeat(32)),
      ...bytes(c.d),
      ...bytes(c.z),
    ]);
    const keys = erc8441Keygen(seed, set as MlKemParameterSet);
    expect(hex(keys.encapsulationKey)).toBe(c.ek.toLowerCase());
    expect(hex(keys.metaAddress.subarray(66))).toBe(c.ek.toLowerCase());
    expect(keys.metaAddress.length).toBe(erc8441MetaAddressBytes(set as MlKemParameterSet));
  });
});

describe("ERC-8441 §2.1 keygen against the ERC's vectors", () => {
  it("pins the ERC revision the parameter set follows", () => {
    expect(ERC8441_REVISION).toBe(spec.erc8441_revision);
    expect(STEALTH_V2_ML_KEM).toBe(spec.parameter_set);
    expect(load("vectors/erc8441-keygen.json").source).toContain(
      "4878022015ce5cbaed9ad6c4c8afe4cca95b1983",
    );
  });

  it("V3-09: keygen is deterministic in the seed and gives the ERC's three outputs", () => {
    const v = erc["V3-09"];
    expect(STEALTH_V2_ML_KEM).toBe("ML-KEM-768"); // the ERC's vectors are ML-KEM-768
    for (let run = 0; run < 2; run++) {
      const keys = erc8441Keygen(bytes(v.given.keygen_seed));
      expect(hex(keys.metaAddress)).toBe(v.expect.meta_address);
      expect(keys.metaAddress.length).toBe(v.expect.meta_address_bytes);
      expect(keys.spendingPubKey).toBe("0x" + v.expect.spending_pk);
      expect(keys.viewingPubKey).toBe("0x" + v.expect.viewing_pk_ec);
      expect(hex(keys.trackingKey)).toBe(v.expect.tracking);
      expect(hex(keys.spendingKey)).toBe(v.expect.master);
    }
  });

  it("returns independent secret copies from a Node Buffer", () => {
    const seed = Buffer.from(bytes(erc["V3-09"].given.keygen_seed));
    const expected = Uint8Array.from(seed);
    const keys = erc8441Keygen(seed);
    seed.fill(0);
    expect(keys.spendingKey).toEqual(expected.slice(0, 32));
    expect(keys.viewingKey).toEqual(expected.slice(32, 64));
    expect(keys.kemSeed).toEqual(expected.slice(64));
  });

  it("refuses an invalid Buffer seed without wiping the caller's bytes", () => {
    const seed = Buffer.from(bytes(erc["V3-09"].given.keygen_seed));
    seed.fill(0, 0, 32);
    const original = Buffer.from(seed);
    expect(refusal(() => erc8441Keygen(seed))).toBe("scalar_out_of_range");
    expect(seed).toEqual(original);
  });

  it("V3-01: a seed of any length but 128 is refused, never padded or cut", () => {
    const { seeds } = erc["V3-01"].given;
    expect(() => erc8441Keygen(bytes(seeds["128"]))).not.toThrow();
    expect(refusal(() => erc8441Keygen(bytes(seeds["96"])))).toBe("seed_length");
    expect(refusal(() => erc8441Keygen(bytes(seeds["127"])))).toBe("seed_length");
  });

  it("V3-02 / V3-02a: a spending seed equal to the viewing seed, d or z is refused", () => {
    const v = erc["V3-02"].given;
    for (const delegated of Object.values(v.delegated_objects_by_component) as string[]) {
      expect(refusal(() => erc8441Keygen(bytes(v.spending_seed + delegated)))).toBe(
        "component_reuse",
      );
    }
    const ok = erc["V3-02a"].given;
    expect(() => erc8441Keygen(bytes(ok.spending_seed + ok.delegated))).not.toThrow();
  });

  it("V3-10: scalars out of range are refused, never reduced; n - 1 is accepted", () => {
    const { seeds } = erc["V3-10"].given;
    expect(refusal(() => erc8441Keygen(bytes(seeds.spending_seed_0)))).toBe("scalar_out_of_range");
    expect(refusal(() => erc8441Keygen(bytes(seeds.spending_seed_n)))).toBe("scalar_out_of_range");
    expect(() => erc8441Keygen(bytes(seeds.spending_seed_n_minus_1))).not.toThrow();
    expect(refusal(() => erc8441Keygen(bytes(seeds.viewing_ec_seed_0)))).toBe(
      "scalar_out_of_range",
    );
  });

  it("refuses a parameter set it does not know", () => {
    const seed = bytes(erc["V3-09"].given.keygen_seed);
    expect(refusal(() => erc8441Keygen(seed, "ML-KEM-512" as MlKemParameterSet))).toBe(
      "unsupported_parameter_set",
    );
  });
});

describe("identity v2 against @xochi/spec stealth-identity.json", () => {
  it.each((spec.vectors as Named[]).map((v): [string, Named] => [v.name, v]))("%s", (_name, v) => {
    const master = bytes(v.master_secret);
    expect(hex(deriveErc8441KeygenSeed(master))).toBe(v.keygen_seed.slice(2));
    expect(stealthIdentityId(master)).toBe(v.identity_id);
    for (const set of SETS) {
      const id = deriveStealthIdentityV2(master, set);
      expect(id.version).toBe(STEALTH_IDENTITY_V2);
      expect(id.identityId).toBe(v.identity_id);
      expect("0x" + hex(id.keys.spendingKey)).toBe(v.spending_key);
      expect("0x" + hex(id.keys.viewingKey)).toBe(v.viewing_key);
      expect(id.keys.spendingPubKey).toBe(v.spending_pub_key);
      expect(id.keys.viewingPubKey).toBe(v.viewing_pub_key);
      expect(id.pq.spendingPubKey).not.toBe(id.keys.spendingPubKey);
      expect(id.pq.viewingPubKey).not.toBe(id.keys.viewingPubKey);
      expect("0x" + hex(id.pq.spendingKey)).toBe(v.keygen_seed.slice(0, 66));
      expect("0x" + hex(id.pq.viewingKey)).toBe("0x" + v.keygen_seed.slice(66, 130));
      expect("0x" + hex(id.pq.kemSeed)).toBe(v.mlkem_d + v.mlkem_z.slice(2));
      expect("0x" + hex(id.pq.trackingKey)).toBe(v.tracking_key);
      expect("0x" + hex(id.pq.encapsulationKey)).toBe(v.ml_kem[set].encapsulation_key);
      expect("0x" + hex(id.pq.metaAddress)).toBe(v.ml_kem[set].meta_address);
      expect(id.pq.metaAddress.length).toBe(v.ml_kem[set].meta_address_bytes);
      expect(encodeMetaAddress(computeMetaAddressFromKeys(id.keys, 1))).toBe(
        v.scheme1_meta_address,
      );
    }
  });

  it.each((spec.refusals as Named[]).map((r): [string, Named] => [r.name, r]))(
    "refuses %s",
    (_name, r) => {
      expect(refusal(() => deriveStealthIdentityV2(bytes(r.master_secret)))).toBe(r.expected_error);
    },
  );
});

describe("one seed, both ML-KEM parameter sets", () => {
  const master = bytes(spec.vectors[0].master_secret);

  it("ML-KEM-768 and ML-KEM-1024 share the curve keys and (d, z); only ek and the meta-address differ", () => {
    const a = deriveStealthIdentityV2(master, "ML-KEM-768");
    const b = deriveStealthIdentityV2(master, "ML-KEM-1024");
    expect(hex(a.keys.spendingKey)).toBe(hex(b.keys.spendingKey));
    expect(hex(a.keys.viewingKey)).toBe(hex(b.keys.viewingKey));
    expect(hex(a.pq.kemSeed)).toBe(hex(b.pq.kemSeed));
    expect(a.pq.encapsulationKey.length).toBe(1184);
    expect(b.pq.encapsulationKey.length).toBe(1568);
    expect(a.pq.metaAddress.length).toBe(1250);
    expect(b.pq.metaAddress.length).toBe(1634);
    expect(erc8441MetaAddressBytes("ML-KEM-768")).toBe(1250);
    expect(erc8441MetaAddressBytes("ML-KEM-1024")).toBe(1634);
    expect(encodeErc8441MetaAddress(b.pq.metaAddress)).toMatch(/^st:eth:0x[0-9a-f]{3268}$/);
  });

  it("the default parameter set is STEALTH_V2_ML_KEM", () => {
    expect(deriveStealthIdentityV2(master).pq.parameterSet).toBe(STEALTH_V2_ML_KEM);
  });
});

describe("identity v2 serves scheme 1 unchanged", () => {
  it("a sender's scheme 1 payment to the v2 meta-address is found and spendable with v2 keys", () => {
    const id = deriveStealthIdentityV2(bytes(spec.vectors[2].master_secret));
    const ephemeral = bytes("42".repeat(32));
    const settlement = computeStealthAddress(computeMetaAddressFromKeys(id.keys, 8453), ephemeral);
    const owner = deriveStealthOwner(
      { ephemeralPubKey: settlement.ephemeralPubKey },
      id.keys.spendingKey,
      id.keys.viewingKey,
    );
    expect(owner.stealthEOA.toLowerCase()).toBe(settlement.stealthAddress.toLowerCase());
  });
});

describe("master secret and erasure", () => {
  it("generateStealthMasterSecret draws 32 fresh bytes", () => {
    const a = generateStealthMasterSecret();
    const b = generateStealthMasterSecret();
    expect(a.length).toBe(32);
    expect(hex(a)).not.toBe(hex(b));
  });

  it("refuses a master secret that is not 32 bytes, or not bytes", () => {
    expect(refusal(() => deriveStealthIdentityV2(new Uint8Array(31)))).toBe(
      "master_secret_invalid",
    );
    expect(refusal(() => stealthIdentityId("00".repeat(32) as unknown as Uint8Array))).toBe(
      "master_secret_invalid",
    );
  });

  it("zeroStealthIdentity clears both schemes’ secret arrays", () => {
    const id = deriveStealthIdentityV2(bytes(spec.vectors[1].master_secret));
    zeroStealthIdentity(id);
    for (const secret of [
      id.keys.spendingKey,
      id.keys.viewingKey,
      id.pq.spendingKey,
      id.pq.viewingKey,
      id.pq.kemSeed,
      id.pq.trackingKey,
    ]) {
      expect(secret.every((x) => x === 0)).toBe(true);
    }
  });
});
