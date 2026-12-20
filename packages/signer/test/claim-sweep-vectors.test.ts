// The full sweep and the full-balance claim (Riddler item 535) against `@xochi/spec`'s
// `conformance/claim-sweep.json`. The spec generator builds every op with ethers' ABI encoder
// and hashes it with viem, importing nothing from this package, so agreement here is not
// circular.
//
// The `proofs` section is PROVISIONAL: Riddler is authoritative for the claim-prepare
// challenge and adds sweep cases to `/xochi/vectors/claim-prepare-proof.json`. When that copy
// is re-vendored into `test/vectors/claim_prepare_proof.json`, its `sweep` vectors run below
// too, and must agree with the spec set.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";

import {
  assertPreparedClaimMatchesRequest,
  claimPrepareChallenge,
  signClaimPrepareProof,
  signClaimSweepProof,
  verifySweepUserOp,
  XochiClaimMismatchError,
  type UserOperationV08,
} from "@xochi/signer";

const here = path.dirname(fileURLToPath(import.meta.url));
const SET = JSON.parse(
  fs.readFileSync(path.resolve(here, "../../spec/conformance/claim-sweep.json"), "utf8"),
);
const RIDDLER = JSON.parse(
  fs.readFileSync(path.join(here, "vectors", "claim_prepare_proof.json"), "utf8"),
);

type Proof = {
  name: string;
  inputs: { chain_id: number; counterfactual: string; recipient: string; issued_at: number };
  challenge: string;
  digest: string;
  signature: string;
  signer: string;
  private_key: string;
};

const proofParams = (v: Proof) => ({
  chainId: v.inputs.chain_id,
  counterfactualAddress: v.inputs.counterfactual,
  recipientAddress: v.inputs.recipient,
  issuedAt: v.inputs.issued_at,
});

describe("claim-sweep.json proofs (action: sweep, v2 challenge)", () => {
  it.each((SET.proofs as Proof[]).map((v) => [v.name, v] as const))("%s", (_n, v) => {
    const params = proofParams(v);
    expect(claimPrepareChallenge({ ...params, action: "sweep" })).toBe(v.challenge);
    expect(ethers.keccak256(ethers.toUtf8Bytes(v.challenge))).toBe(v.digest);
    const sig = signClaimSweepProof(v.private_key, params);
    expect(sig).toBe(v.signature);
    expect(signClaimPrepareProof(v.private_key, { ...params, action: "sweep" })).toBe(sig);
    expect(ethers.recoverAddress(v.digest, sig).toLowerCase()).toBe(v.signer);
  });

  it("a sweep proof authorises neither a transfer nor an approve_permit2", () => {
    const base = (SET.proofs as Proof[]).find((p) => p.name === "sweep_binds_action_v2")!;
    const params = proofParams(base);
    const digests = new Set(
      (["transfer", "approve_permit2", "sweep"] as const).map((action) =>
        ethers.keccak256(ethers.toUtf8Bytes(claimPrepareChallenge({ ...params, action }))),
      ),
    );
    expect(digests.size).toBe(3);
  });

  it("matches Riddler's sweep_binds_action_v2 byte for byte (item 535 branch, not yet vendored)", () => {
    // Copied from Riddler `priv/conformance/claim_prepare_proof.json` on its item 535 branch.
    const riddler = {
      challenge:
        "xochi-claim-prepare-v2:8453:0xb2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2:sweep:0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1:1788400000",
      digest: "0xfe9c5ef45e40b1cd82b2035b0a2506e44d0d1ac3611fcca373b9e1f67bd66052",
      signature:
        "0xc62047c4d04edcfb37e003c7d9ecace74e7078a8435ccedc7823a0bec3f9dd7144af9c46a3625437b355b8323c126d6a25c9c22b7da46696504c0d49b440507b1b",
    };
    const ours = (SET.proofs as Proof[]).find((p) => p.name === "sweep_binds_action_v2")!;
    expect({ challenge: ours.challenge, digest: ours.digest, signature: ours.signature }).toEqual(
      riddler,
    );
    expect(signClaimSweepProof(ours.private_key, proofParams(ours))).toBe(riddler.signature);
  });

  it("agrees with any sweep vector Riddler's vendored set carries", () => {
    const riddler = (RIDDLER.vectors as (Proof & { inputs: { action: string } })[]).filter(
      (v) => v.inputs.action === "sweep",
    );
    for (const v of riddler) {
      const sig = signClaimSweepProof(v.private_key, proofParams(v));
      expect(claimPrepareChallenge({ ...proofParams(v), action: "sweep" })).toBe(v.challenge);
      expect(sig.toLowerCase()).toBe(v.signature.toLowerCase());
    }
  });
});

type SweepCase = {
  name: string;
  chain_id: number;
  served_chain_id: number;
  entry_point: string;
  sender: string;
  recipient: string;
  user_operation: UserOperationV08 | null;
  user_op_hash: string;
  sweep: unknown;
  live_balances: { token: string; balance: string }[];
  expect: { ok: true; calls: { token: string; amount: string }[] } | { ok: false; code: string };
};

describe("claim-sweep.json sweep_userops: verifySweepUserOp", () => {
  const cases = SET.sweep_userops as SweepCase[];

  it("covers accept and refuse cases", () => {
    expect(cases.some((c) => c.expect.ok)).toBe(true);
    expect(cases.some((c) => !c.expect.ok)).toBe(true);
  });

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_n, c) => {
    const result = verifySweepUserOp({
      userOperation: c.user_operation ?? undefined,
      entryPoint: c.entry_point,
      servedUserOpHash: c.user_op_hash,
      servedChainId: c.served_chain_id,
      expectedChainId: c.chain_id,
      senderAddress: c.sender,
      recipientAddress: c.recipient,
      sweep: c.sweep,
      liveBalances: c.live_balances.map((b) => ({ token: b.token, balance: BigInt(b.balance) })),
    });
    if (c.expect.ok) {
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;
      expect(result.calls.map((x) => ({ token: x.token, amount: String(x.amount) }))).toEqual(
        c.expect.calls,
      );
    } else {
      expect(result).toMatchObject({ ok: false, code: c.expect.code });
    }
  });
});

type FullCase = {
  name: string;
  chain_id: number;
  entry_point: string;
  sender: string;
  recipient: string;
  user_operation: UserOperationV08;
  user_op_hash: string;
  payout_amount: string | null;
  expected_token: string;
  full_balance: { announced_amount: string; live_balance: string } | null;
  expect: { ok: true; token: string; amount: string } | { ok: false };
};

describe("claim-sweep.json full_balance_userops: assertPreparedClaimMatchesRequest", () => {
  const cases = SET.full_balance_userops as FullCase[];

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_n, c) => {
    const run = () =>
      assertPreparedClaimMatchesRequest(
        {
          userOpHash: c.user_op_hash,
          chainId: c.chain_id,
          entryPoint: c.entry_point,
          userOperation: c.user_operation,
          ...(c.payout_amount === null ? {} : { payoutAmount: c.payout_amount }),
        },
        {
          recipient: c.recipient,
          counterfactualAddress: c.sender,
          settlementChainId: c.chain_id,
          expectedToken: c.expected_token,
          fullBalance: c.full_balance && {
            announcedAmount: BigInt(c.full_balance.announced_amount),
            liveBalance: BigInt(c.full_balance.live_balance),
          },
          requireVerified: true,
        },
      );
    if (c.expect.ok) {
      const r = run();
      expect(r.verified).toBe(true);
      expect(r.token?.toLowerCase()).toBe(c.expect.token);
      expect(r.amount).toBe(c.expect.amount);
    } else {
      expect(run).toThrow(XochiClaimMismatchError);
      expect(run).not.toThrow(/hashes to/);
    }
  });
});
