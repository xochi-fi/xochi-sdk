// Properties of the committed shielded-terms.json that byte-equality alone does not pin.
// Determinism: generators.test.ts; schema: schemas.test.ts.

import { describe, it, expect } from "vitest";
import { ethers } from "ethers";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const SPEC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const committed = (f: string) => fs.readFileSync(path.join(SPEC, "conformance", f), "utf8");

describe("shielded-terms.json", () => {
  it("every manifest, preview and terms digest is distinct", () => {
    type V = { digest?: string; manifestDigest?: string };
    const set = JSON.parse(committed("shielded-terms.json")) as {
      manifest: { vectors: V[] };
      preview: { vectors: V[] };
      terms: { vectors: V[] };
    };
    const all = [...set.manifest.vectors, ...set.preview.vectors, ...set.terms.vectors].map(
      (v) => v.digest ?? v.manifestDigest,
    );
    expect(new Set(all).size).toBe(all.length);
  });

  it("a preview is never signable terms: other type, version and domain", () => {
    const set = JSON.parse(committed("shielded-terms.json")) as {
      constants: Record<string, string>;
      types: Record<string, { encodeType: string }>;
    };
    expect(set.types.preview!.encodeType.startsWith("ShieldedPreviewV1(")).toBe(true);
    expect(set.constants.previewDomainName).not.toBe(set.constants.termsDomainName);
    expect(set.constants.previewProtocolVersion).not.toBe(set.constants.termsProtocolVersion);
  });

  // The two 6 -> 18 rounding vectors exist to fail named wrong implementations. A policy or
  // floor change that lets the gas floor bind would make them agree with those implementations
  // and still regenerate byte-for-byte, so pin the property itself.
  it("the 6-to-18 rounding vectors still separate the wrong implementations", () => {
    type Preview = {
      name: string;
      inputs: {
        manifest: { sourceUnits: string; destinationUnits: string };
        policy: Record<"gasFloor" | "solverFeeBps" | "venueFeeBps" | "routingFeeBps", string>;
        caller: { amount: string };
      };
      message: { source: { amount: string }; feeBreakdown: { totalFee: string } };
    };
    const set = JSON.parse(committed("shielded-terms.json")) as {
      preview: { vectors: Preview[] };
    };
    const byName = (name: string) => {
      const v = set.preview.vectors.find((p) => p.name === name);
      if (!v) throw new Error(`missing preview vector ${name}`);
      return v;
    };
    const fees = (v: Preview, base: bigint) => {
      const bps = [
        v.inputs.policy.solverFeeBps,
        v.inputs.policy.venueFeeBps,
        v.inputs.policy.routingFeeBps,
      ].map(BigInt);
      const floor = BigInt(v.inputs.policy.gasFloor);
      const atLeastFloor = (x: bigint) => (x > floor ? x : floor);
      const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
      return {
        layers: sum(bps.map((b) => (base * b) / 10000n)),
        perLayerFloor: atLeastFloor(sum(bps.map((b) => (base * b) / 10000n))),
        combinedFloor: atLeastFloor((base * sum(bps)) / 10000n),
        perLayerCeil: atLeastFloor(sum(bps.map((b) => (base * b + 9999n) / 10000n))),
        floor,
      };
    };
    const bases = (v: Preview) => {
      const amount = BigInt(v.inputs.caller.amount);
      const su = BigInt(v.inputs.manifest.sourceUnits);
      const du = BigInt(v.inputs.manifest.destinationUnits);
      return { up: (amount * su + du - 1n) / du, down: (amount * su) / du };
    };

    const moves = byName("six-to-eighteen-round-up-moves-layers");
    const m = bases(moves);
    const served = BigInt(moves.message.feeBreakdown.totalFee);
    expect(fees(moves, m.up).layers > fees(moves, m.up).floor).toBe(true);
    expect(served).toBe(fees(moves, m.up).perLayerFloor);
    expect(fees(moves, m.down).perLayerFloor).not.toBe(served);

    const rem = byName("six-to-eighteen-layer-remainders");
    const r = bases(rem);
    const f = fees(rem, r.up);
    expect(f.layers > f.floor).toBe(true);
    expect(BigInt(rem.message.feeBreakdown.totalFee)).toBe(f.perLayerFloor);
    expect(new Set([f.perLayerFloor, f.combinedFloor, f.perLayerCeil]).size).toBe(3);
    expect(BigInt(rem.message.source.amount)).toBe(r.up + f.perLayerFloor);
    expect(r.up).not.toBe(r.down);
  });
});

describe("shielded-terms-v2.json", () => {
  type Ctx = {
    now?: number;
    quote: { from_chain_id: number; min_sale_proceeds?: { chain_id: number } };
  };
  type TypeEntry = { encodeType: string };
  type Msg = Record<string, unknown> & {
    source: { chainId: string; wallet: string; amount: string };
    refundAddress: string;
    refundAmount: string;
    sourceKind: string;
    originChainId: string;
    originRef: string;
  };
  const v1 = JSON.parse(committed("shielded-terms.json")) as {
    types: Record<string, TypeEntry>;
    manifest: { vectors: { manifestDigest: string }[] };
    preview: { vectors: { digest: string }[] };
    terms: { vectors: { digest: string }[] };
  };
  const v2 = JSON.parse(committed("shielded-terms-v2.json")) as {
    constants: { executionMembers: string[] };
    types: Record<string, TypeEntry>;
    manifest: { vectors: { message: { revision: string }; manifestDigest: string }[] };
    manifestV1: { refusals: { message: { revision: string }; error: { code: string } }[] };
    preview: {
      vectors: {
        digest: string;
        message: Record<string, unknown>;
        domain: { chainId: string };
        recipientBinding: { domain: { chainId: string } };
      }[];
    };
    terms: {
      vectors: {
        name: string;
        digest: string;
        message: Msg;
        domain: { chainId: string };
        originRefInputs: { sourceAuthorizationDigest: string; saleId: string; originSalt: string };
      }[];
      refusals: {
        name: string;
        context: Ctx;
        message: Msg & { settlementServiceDeadline: string };
        error: { code: string; field: string };
      }[];
      accepts: {
        name: string;
        context: Ctx;
        message: Msg & { settlementServiceDeadline: string };
      }[];
    };
  };
  const primary = (t: TypeEntry) => t.encodeType.slice(0, t.encodeType.indexOf(")") + 1);
  const membersOf = (t: TypeEntry) => primary(t).slice(primary(t).indexOf("(") + 1, -1);
  const REFUND = "address refundToken,uint8 refundTokenDecimals";

  it("each V2 primary type is its V1 type with the V2 tail appended", () => {
    expect(membersOf(v2.types.terms!)).toBe(
      membersOf(v1.types.terms!) +
        `,string sourceKind,address sourceFunder,uint256 originChainId,bytes32 originRef,${REFUND}`,
    );
    expect(membersOf(v2.types.preview!)).toBe(
      membersOf(v1.types.preview!) +
        `,string sourceKind,address sourceFunder,uint256 originChainId,${REFUND}`,
    );
    expect(membersOf(v2.types.manifest!)).toBe(
      membersOf(v1.types.manifest!) + ",string sourceKind,address sourceFunder",
    );
    // The referenced types are V1's, byte for byte.
    for (const k of ["terms", "preview", "manifest"]) {
      const tail = (t: TypeEntry) => t.encodeType.slice(primary(t).length);
      expect(tail(v2.types[k]!)).toBe(tail(v1.types[k]!));
    }
  });

  it("originRef is an execution member: in the terms, never in the preview", () => {
    expect(v2.constants.executionMembers).toContain("originRef");
    for (const p of v2.preview.vectors) expect(p.message).not.toHaveProperty("originRef");
    for (const t of v2.terms.vectors) expect(t.message).toHaveProperty("originRef");
  });

  it("originRef is salted: the authorization and sale id alone do not reproduce it", () => {
    const coder = ethers.AbiCoder.defaultAbiCoder();
    for (const t of v2.terms.vectors) {
      const i = t.originRefInputs;
      expect(i.sourceAuthorizationDigest).toBe(t.message.sourceAuthorizationDigest);
      expect(
        ethers.keccak256(
          coder.encode(
            ["bytes32", "bytes32", "bytes32"],
            [i.sourceAuthorizationDigest, ethers.id(i.saleId), i.originSalt],
          ),
        ),
      ).toBe(t.message.originRef);
      expect(
        ethers.keccak256(
          coder.encode(["bytes32", "bytes32"], [i.sourceAuthorizationDigest, ethers.id(i.saleId)]),
        ),
      ).not.toBe(t.message.originRef);
    }
  });

  it("no originSalt is shared by two intents", () => {
    const intentBySalt = new Map<string, string>();
    for (const t of v2.terms.vectors) {
      const salt = t.originRefInputs.originSalt;
      const intent = t.message.intentId as string;
      expect(intentBySalt.get(salt) ?? intent, `${t.name} reuses ${salt}`).toBe(intent);
      intentBySalt.set(salt, intent);
    }
  });

  it("the taker signs the binding, the preview and the terms on originChainId", () => {
    for (const p of v2.preview.vectors) {
      expect(p.domain.chainId).toBe(p.message.originChainId);
      expect(p.recipientBinding.domain.chainId).toBe(p.message.originChainId);
    }
    for (const t of v2.terms.vectors) expect(t.domain.chainId).toBe(t.message.originChainId);
  });

  it("refunds go to the origin wallet, and solver_funded refunds are not in source units", () => {
    const solver = v2.terms.vectors.filter((t) => t.message.sourceKind === "solver_funded");
    expect(solver.length).toBeGreaterThan(0);
    for (const t of v2.terms.vectors) {
      expect(t.message.refundAddress).toBe(t.message.source.wallet);
      if (t.message.sourceKind === "user_pull") {
        expect(t.message.originChainId).toBe(t.message.source.chainId);
        expect(t.message.refundAmount).toBe(t.message.source.amount);
      }
    }
    for (const t of solver) {
      expect(t.message.refundAmount).not.toBe(t.message.source.amount);
      expect(t.message.refundTokenDecimals).not.toBe("18");
      // One network: an Ethereum mainnet source with a mainnet origin.
      expect(t.message.source.chainId).toBe("1");
      expect(["42161", "8453"]).toContain(t.message.originChainId);
    }
  });

  it("solver_funded settlementServiceDeadline sanity cap is inclusive (0.19)", () => {
    const cap = (now: number) => BigInt(now) + 86400n - 14400n;
    expect(v2.terms.accepts.map((a) => a.name)).toEqual([
      "solver-funded-settlement-deadline-at-cap",
    ]);
    for (const a of v2.terms.accepts) {
      expect(BigInt(a.message.settlementServiceDeadline)).toBe(cap(a.context.now!));
    }
    const solverCtx = v2.terms.refusals.filter((r) => r.message.sourceKind === "solver_funded");
    for (const r of solverCtx) expect(r.context.now).toBeTypeOf("number");
    for (const r of solverCtx.filter((x) => x.error.code !== "settlement_deadline_too_far")) {
      expect(BigInt(r.message.settlementServiceDeadline)).toBeLessThanOrEqual(cap(r.context.now!));
    }
    const tooFar = v2.terms.refusals.filter((r) => r.error.code === "settlement_deadline_too_far");
    expect(tooFar.map((r) => r.name)).toEqual([
      "solver-funded-settlement-deadline-past-terminal-bound",
    ]);
    for (const r of tooFar) {
      expect(r.error.field).toBe("settlementServiceDeadline");
      expect(BigInt(r.message.settlementServiceDeadline)).toBe(cap(r.context.now!) + 1n);
    }
  });

  it("every solver_funded refusal context is a well-formed quote on its own origin", () => {
    for (const r of v2.terms.refusals.filter((x) => x.message.sourceKind === "solver_funded")) {
      const q = r.context.quote;
      expect(q.min_sale_proceeds?.chain_id).toBe(q.from_chain_id);
    }
  });

  it("every V2 manifest is revision 3 or later; a V1 manifest at 3 or later is refused", () => {
    for (const m of v2.manifest.vectors) expect(BigInt(m.message.revision)).toBeGreaterThan(2n);
    for (const r of v2.manifestV1.refusals) {
      expect(BigInt(r.message.revision)).toBeGreaterThan(2n);
      expect(r.error.code).toBe("manifest_type_mismatch");
    }
  });

  it("no V2 digest is a V1 digest", () => {
    const v1Digests = new Set([
      ...v1.manifest.vectors.map((v) => v.manifestDigest),
      ...v1.preview.vectors.map((v) => v.digest),
      ...v1.terms.vectors.map((v) => v.digest),
    ]);
    const v2Digests = [
      ...v2.manifest.vectors.map((v) => v.manifestDigest),
      ...v2.preview.vectors.map((v) => v.digest),
      ...v2.terms.vectors.map((v) => v.digest),
    ];
    expect(new Set(v2Digests).size).toBe(v2Digests.length);
    for (const d of v2Digests) expect(v1Digests.has(d)).toBe(false);
  });
});
