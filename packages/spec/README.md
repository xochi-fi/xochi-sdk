# @xochi/spec

[![npm](https://img.shields.io/npm/v/@xochi/spec)](https://www.npmjs.com/package/@xochi/spec)

The Xochi/Riddler wire contract: `SPEC.md` (normative signing, fee and HTTP spec), its companion
RFCs, and the byte-equality vector sets every signer implementation (TypeScript, Elixir
`raxol_payments`, Python/Go/Rust ports) must reproduce exactly.

## Contents

- **`SPEC.md`**: the normative document; EIP-712 signing and fees are pinned by the vectors, the HTTP
  surface by `wire/openapi.json`.
- **`SOLVER-RFC.md`**: maker-side sealed-bid RFQ (SPEC §7), versioned independently; makers gate on
  `SOLVER_RFC_VERSION` from `@xochi/solver-sdk`.
- **`ESCROW-RFC.md`**: non-custodial escrow. `[RESERVED]` and inert.
- **`PASSKEY-RECIPIENT.md`**: **APPROVED** passkey recipients; claims stay default-off until every
  CSP and host rollout prerequisite in §6 is satisfied.
- **`conformance/`**: signing vectors (`conformance.json`), SolverBid v2, escrow, XSP, capability
  routes, token approval by signature (`token-permit.json`), the stealth sets (`stealth.json`, `stealth-7702.json`, `userop-eip7702.json`, `claim-sweep.json`) and the shielded sets (inert; `shielded-terms.json` is **PROPOSED**, `shielded-terms-v2.json` **APPROVED**), each with a
  `.schema.json`. Public test keys only.
- **`conformance/` route contract** (SPEC 0.15): `capability-routes-v2.json`, `quote-guarantee.json`,
  `mandate-binding.json`, `asset-ids.json`, `route-cost.json`, `long-tail-seller.json` and
  `http-cases.json` (SPEC §8.5). V1 tests full selectable endpoints: every accepted row's assets
  resolve in its document; partial case documents merge over the base per its `composition` field.
- **`fee/`**: fee vectors (SPEC §4), the rate schedule and the `fee_breakdown` schema.
- **`erc8262/`**: the ERC-8262 provider protocol schemas (SPEC §10), provider vectors and
  proof-bundle vectors.
- **`sweep/`**: the StealthSweeper claim messages (SPEC §2.7): the `sweep3009` nonce and
  authorization, `SweepTerms`, and the AnnounceHook encoding. Off by default on the venue.
- **`wire/openapi.json`** + **`wire/openapi.sha256`**: the served `/xochi/openapi.json` and its
  digest, plus the differ `wire/compare.mjs`; see [`wire/README.md`](./wire/README.md).

Every file, set by set: [docs/vectors.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/docs/vectors.md#contents).

Every file is exported by path, e.g. `@xochi/spec/conformance/conformance.json`.

## Who is authoritative

- `conformance.json`, `xsp.json`, `shielded*.json`, the route-contract sets, `fee/*`, `erc8262/*`, `sweep/*`: this repo (fees mirror
  Riddler's `FeePolicy` in lockstep).
- `solver-bid-v2.json` and the escrow sets: parity with Riddler; digests must match on both sides.
- `token-permit.json` is generated here and shared byte for byte with the venue (§3.10).
- `claim-sweep.json` (PROVISIONAL): this repo for the ops and verdicts; Riddler for the sweep proof challenge, which
  must agree with its `/xochi/vectors/claim-prepare-proof.json`.
- `wire/openapi.json`: the server. Nothing here edits it.

A changed vector is a wire change. Never regenerate one to make a check pass.
`npm run generate -w @xochi/spec` regenerates every set; CI runs
`npm run check:vectors -w @xochi/spec`, which regenerates and fails on any diff. `conformance.json`
is the byte-equality contract with `raxol_payments`: a change to `@xochi/signer`'s signing or to
`packages/reference/src/config.ts` regenerates it in the same PR. Per-set rules and generator
commands: [docs/vectors.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/docs/vectors.md#per-set-authority).

## Consuming the spec

Pin an exact version; never read a sibling checkout:

```bash
npm install --save-dev --save-exact @xochi/spec@0.18.0
```

```ts
import conformance from "@xochi/spec/conformance/conformance.json" with { type: "json" };
```

Non-JS CI:

```bash
npm pack @xochi/spec@0.18.0 && tar -xzf xochi-spec-0.18.0.tgz   # -> package/conformance/..., package/fee/...
```

## Verifying an implementation

Signing: for each vector, sign its `quote`/`domain`/`message` (erc3009/permit2) or `eip712` (xochi)
fields, assert byte-equality with `expected_digest`, `expected_signature` and
`expected_signed_object`, and check that `(expected_digest, expected_signature)` recovers
`expected_signer`. Validate unknown shapes against the matching `.schema.json`. SolverBid and
escrow sets also ship `encode_type`/`typehash`/`domain_separator`; compare those first so a mismatch
points at the wrong layer.

Fees: reproduce every `expected` in `fee/vectors.json` from its `input` (SPEC §4.4/§4.5). The
reference is `computeFeeBreakdown` / `FEE_SCHEDULE` in `@xochi/client`; `total_fee` is the
sum of independently floored layers.

Wire: check `openapi.json` against `openapi.sha256`; compare a served document with `compare.mjs`.

ERC-8262 providers: what a provider or consumer reproduces from `erc8262/vectors.json` is SPEC
§10.8. The reference runner is
[`packages/spec/test/erc8262-provider.test.ts`](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/test/erc8262-provider.test.ts). Proof bundles: reproduce each
`bundle-vectors.json` case's `provider` outputs from its request and test key, its
`sdk.public_inputs` from the circuit inputs, and `oracle.decoded` from those words; the runners
are `bundle-vectors.test.ts` in `@xochi/provider` and `@xochi/sdk`.

Reference runners live in the repo:
[`packages/reference/test`](https://github.com/xochi-fi/xochi-sdk/tree/main/packages/reference/test).

Changes: [CHANGELOG.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/CHANGELOG.md).

## License

MIT
