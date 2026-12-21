// Runner for the SPEC 0.15.0 route-contract sets: every case in V1-V5, the long-tail seller set
// and the consumer side of H1-H8, graded by the reference evaluator in ./route-contract.ts.

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { ethers } from "ethers";
import { parseCapabilities, XOCHI_TYPES } from "@xochi/signer";
// The H6 pinned parser is the PUBLISHED @xochi/signer@0.10.0, not the workspace
// source, which may move ahead of it under the same version number.
import { parseCapabilities as parsePinnedCapabilities } from "@xochi/signer-0.10.0";

import {
  after409,
  checkMandate,
  MANDATE_DOMAIN,
  checkQuote,
  checkSeller,
  decodeBase58,
  decodeSegwit,
  lookupRoute,
  parseRoutes,
  previewVerdict,
  reRaceCovers,
  recipientKey,
  routeMetrics,
  sameAsset,
  signedTokenSpelling,
  type AcceptedRoute,
  type CostInput,
  type Legacy,
  type LegacyClass,
  type Execution,
  type MandateCase,
  type MandateCrypto,
  type QuoteCase,
  type SellerPins,
} from "./route-contract.js";

type Json = Record<string, unknown>;

const CONFORMANCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../conformance");
const load = <T = Json>(name: string): T =>
  JSON.parse(fs.readFileSync(path.join(CONFORMANCE, name), "utf8")) as T;

// --- V1 --------------------------------------------------------------------------------------

type V1Case = {
  name: string;
  requested: "0.14" | "0.15";
  document: "document_0_14" | "document_0_15" | Json;
  row_networks: ("mainnet" | "testnet")[];
  expected: { routes: AcceptedRoute[]; mainnet_picker: { routes: AcceptedRoute[] } };
  lookups?: {
    name: string;
    origin: Json;
    destination: Json;
    privacy_mode: string;
    expected: string;
  }[];
};
type V1 = {
  routes_0_14: string;
  endpoints_0_14: Json;
  legacy_route_classes: LegacyClass[];
  legacy_networks: Legacy["networks"];
  legacy_stealth_destinations: number[];
  document_0_15: Json;
  parity: { legacy_indices_0_15: number[] };
  cases: V1Case[];
};

const v1 = load<V1>("capability-routes-v2.json");
const legacy: Legacy = {
  classes: v1.legacy_route_classes,
  networks: v1.legacy_networks,
  stealth_destinations: v1.legacy_stealth_destinations,
};
const fixture014 = load<{ routes: Json[] }>(path.basename(v1.routes_0_14));
const document014: Json = {
  spec_version: "0.14.0",
  ...v1.endpoints_0_14,
  routes: fixture014.routes,
};
const endpoints015: Json = {
  chains: v1.document_0_15.chains,
  tokens: v1.document_0_15.tokens,
};
/** The fixture's composition rule: a case object merges over its own version's endpoints. */
const resolveDocument = (d: V1Case["document"]): Json =>
  d === "document_0_14"
    ? document014
    : d === "document_0_15"
      ? v1.document_0_15
      : { ...(d.spec_version === "0.15.0" ? endpoints015 : v1.endpoints_0_14), ...d };

/** Where an accepted row's endpoint fails to resolve in its document, or null. */
const unresolved = (doc: Json, route: AcceptedRoute): string | null => {
  const row = (doc.routes as Json[])[route.index]!;
  const chains = new Set((doc.chains as Json[]).map((c) => c.chain_id));
  const tokens = doc.tokens as { symbol: string; addresses: Record<string, string> }[];
  const endpoints = [row.origin as Json, row.destination as Json].filter(
    (e) => e.kind !== "zk_money",
  );
  for (const e of endpoints) {
    if (!chains.has(e.chain_id)) return `chain ${String(e.chain_id)}`;
    const address = tokens.find((t) => t.symbol === e.token)?.addresses[String(e.chain_id)];
    if (address === undefined) return `token ${String(e.token)} on ${String(e.chain_id)}`;
    if (route.basis === "explicit" && !sameAsset(address, e.asset_id)) {
      return `asset ${String(e.asset_id)} != ${address}`;
    }
  }
  return null;
};

const projection = (doc: Json, accepted: readonly AcceptedRoute[]) =>
  accepted
    .map(({ index, quote, execute }) => {
      const row = (doc.routes as Json[])[index]!;
      const o = row.origin as Json;
      const d = row.destination as Json;
      return JSON.stringify([
        o.chain_id,
        o.token,
        d.kind,
        d.chain_id,
        d.token,
        row.privacy_modes,
        quote,
        execute,
      ]);
    })
    .sort();

describe("V1 capability-routes-v2.json", () => {
  it.each(v1.cases)("$name", (c) => {
    const doc = resolveDocument(c.document);
    const accepted = parseRoutes(doc, c.requested, legacy);
    expect(accepted).toEqual(c.expected.routes);
    expect(accepted.map((r) => unresolved(doc, r)).filter((x) => x !== null)).toEqual([]);
    const rows = Array.isArray(doc.routes) ? (doc.routes as Json[]) : [];
    const network = (row: Json) =>
      [row.origin as Json, row.destination as Json].some((e) =>
        v1.legacy_networks.testnet.includes(e?.chain_id as number),
      )
        ? "testnet"
        : "mainnet";
    expect(rows.map(network)).toEqual(c.row_networks);
    expect(accepted.filter((r) => network(rows[r.index]!) === "mainnet")).toEqual(
      c.expected.mainnet_picker.routes,
    );
    for (const q of c.lookups ?? []) {
      expect(lookupRoute(doc, accepted, q), q.name).toBe(q.expected);
    }
  });

  it("a: the 0.14 and 0.15 documents of one deploy yield the same legacy route set", () => {
    const legacyIdx = new Set(v1.parity.legacy_indices_0_15);
    const from014 = parseRoutes(document014, "0.14", legacy);
    const from015 = parseRoutes(v1.document_0_15, "0.15", legacy).filter((r) =>
      legacyIdx.has(r.index),
    );
    expect(from014).toHaveLength(fixture014.routes.length);
    expect(projection(v1.document_0_15, from015)).toEqual(projection(document014, from014));
  });

  it("b: every non-legacy 0.15 row is a pair the 0.14 document never lists", () => {
    const legacyIdx = new Set(v1.parity.legacy_indices_0_15);
    const pair = (row: Json) => {
      const o = row.origin as Json;
      const d = row.destination as Json;
      return `${o.chain_id}:${o.token}->${d.kind}:${d.chain_id}:${d.token}`;
    };
    const pairs014 = new Set(fixture014.routes.map(pair));
    const fresh = (v1.document_0_15.routes as Json[]).filter((_, i) => !legacyIdx.has(i));
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.filter((row) => pairs014.has(pair(row)))).toEqual([]);
  });

  it("every legacy row in the 0.15 document is a frozen legacy route class once stripped", () => {
    const stripped = (v1.document_0_15.routes as Json[])
      .filter((_, i) => v1.parity.legacy_indices_0_15.includes(i))
      .map((row) => ({
        origin: { chain_id: (row.origin as Json).chain_id, token: (row.origin as Json).token },
        destination: Object.fromEntries(
          Object.entries(row.destination as Json).filter(([k]) => k !== "asset_id"),
        ),
        privacy_modes: row.privacy_modes,
      }));
    const doc = { spec_version: "0.14.0", ...v1.endpoints_0_14, routes: stripped };
    expect(parseRoutes(doc, "0.14", legacy)).toHaveLength(stripped.length);
  });
});

// --- V2 --------------------------------------------------------------------------------------

const v2 = load<{ reasons: string[]; cases: (QuoteCase & { name: string; expected: Json })[] }>(
  "quote-guarantee.json",
);

describe("V2 quote-guarantee.json", () => {
  it.each(v2.cases)("$name", (c) => {
    expect(checkQuote(c)).toEqual(c.expected);
  });

  it("every listed reason is exercised and no case names an unlisted one", () => {
    const used = new Set(v2.cases.flatMap((c) => (c.expected.reason ? [c.expected.reason] : [])));
    expect([...used].sort()).toEqual([...v2.reasons].sort());
  });
});

// --- V3 --------------------------------------------------------------------------------------

const v3 = load<{
  item_314_encode_type: string;
  item_314_digest: string;
  mandate_types: Record<string, { name: string; type: string }[]>;
  reasons: string[];
  cases: (MandateCase & {
    name: string;
    source?: string;
    expected_mandate_digest?: string;
    expected: Json;
  })[];
}>("mandate-binding.json");

const mandateCrypto: MandateCrypto = {
  digest: (domain, message) => ethers.TypedDataEncoder.hash(domain, v3.mandate_types, message),
  recover: (digest, signature) => ethers.recoverAddress(digest, signature),
};

describe("V3 mandate-binding.json", () => {
  it.each(v3.cases)("$name", (c) => {
    expect(checkMandate(c, mandateCrypto)).toEqual(c.expected);
  });

  it.each(v3.cases.filter((c) => c.expected_mandate_digest !== undefined))(
    "$name: mandate digest over the fixed domain",
    (c) => {
      expect(mandateCrypto.digest(MANDATE_DOMAIN, c.mandate.message)).toBe(
        c.expected_mandate_digest,
      );
    },
  );

  it("the item 314 positive case is the unmodified three-key wire envelope", () => {
    const c = v3.cases.find((x) => x.name === "item-314-vector-binds-stored-order")!;
    expect(Object.keys(c.mandate).sort()).toEqual(["message", "signature", "version"]);
    expect(c.expected).toMatchObject({ verdict: "accept" });
  });

  type Step = {
    actor: string;
    phase: "authorize" | "pre_pull";
    signed_intent: Json;
    stored_order: Json;
    now?: number;
    claim_holder?: boolean;
    re_race?: Json;
  };
  type Race = {
    name: string;
    mandate: MandateCase["mandate"];
    executions: Execution[];
    steps: Step[];
    expected: Json[];
  };
  const upsert = (ledger: Execution[], r: Execution): Execution[] => [
    ...ledger.filter(
      (x) => !(x.mandate_digest === r.mandate_digest && x.intent_id === r.intent_id),
    ),
    r,
  ];
  it.each((v3 as unknown as { races: Race[] }).races)(
    "race $name: an atomic store serializes the claims",
    (race) => {
      const outcomes = race.steps.reduce<{ ledger: Execution[]; verdicts: Json[] }>(
        ({ ledger, verdicts }, st) => {
          const verdict = checkMandate(
            {
              phase: st.phase,
              now: st.now ?? v3.cases[0]!.now,
              mandate: race.mandate,
              signed_intent: st.signed_intent,
              stored_order: st.stored_order,
              pull_amount: String(st.signed_intent.fromAmount),
              executions: ledger,
              ...(st.re_race === undefined ? {} : { re_race: st.re_race }),
              ...(st.claim_holder === undefined ? {} : { claim_holder: st.claim_holder }),
            },
            mandateCrypto,
          );
          const next =
            verdict.record && verdict.verdict !== "replay"
              ? upsert(ledger, verdict.record)
              : ledger;
          return { ledger: next, verdicts: [...verdicts, verdict] };
        },
        { ledger: race.executions, verdicts: [] },
      );
      expect(outcomes.verdicts).toEqual(race.expected);
    },
  );

  it("the item 314 vector reproduces: encodeType, digest and signer", () => {
    expect(ethers.TypedDataEncoder.from(v3.mandate_types).encodeType("RouteMandate")).toBe(
      v3.item_314_encode_type,
    );
    const sourced = v3.cases.filter((c) => c.source !== undefined);
    expect(sourced.length).toBeGreaterThanOrEqual(2);
    for (const c of sourced) {
      expect(c.expected_mandate_digest).toBe(v3.item_314_digest);
      expect(mandateCrypto.recover(v3.item_314_digest, c.mandate.signature).toLowerCase()).toBe(
        c.mandate.message.human_wallet,
      );
      expect("quote_id" in c.mandate.message || "intent_id" in c.mandate.message).toBe(false);
    }
  });

  it("every listed reason is exercised and no case names an unlisted one", () => {
    const used = new Set(v3.cases.flatMap((c) => (c.expected.reason ? [c.expected.reason] : [])));
    expect([...used].sort()).toEqual([...v3.reasons].sort());
  });

  it("the boundary arithmetic is the one SPEC §3.7 quotes", () => {
    expect(10000n * 995n).toBe(9_950_000n);
    expect((10000n - 50n) * 1000n).toBe(9_950_000n);
    expect((10000n - 50n) * 1001n).toBe(9_959_950n);
  });
});

// --- V4 --------------------------------------------------------------------------------------

type TokenVector = {
  name: string;
  discovery: string;
  signed_to_token: string;
  message: Json;
  expected_struct_hash: string;
  expected_digest: string;
  wrong_spelling?: string;
  wrong_spelling_struct_hash?: string;
};
const v4 = load<{
  types: Record<string, { name: string; type: string }[]>;
  domain_version: string;
  tokens: TokenVector[];
  comparisons: { name: string; a: string; b: string; equal: boolean }[];
  recipients: { name: string; chain_id: number; a: string; b: string; expected: string }[];
  decoded: { address: string; witness_version: number | null; program: string }[];
}>("asset-ids.json");

describe("V4 asset-ids.json", () => {
  it("the XochiIntent type is @xochi/signer's, field for field", () => {
    expect(v4.types).toEqual({ XochiIntent: XOCHI_TYPES.XochiIntent });
    expect(XOCHI_TYPES.XochiIntent).toBeDefined();
  });

  it.each(v4.tokens)("$name: signed spelling, struct hash and digest", (t) => {
    expect(signedTokenSpelling(t.discovery)).toBe(t.signed_to_token);
    expect(t.message.toToken).toBe(t.signed_to_token);
    const types = { XochiIntent: XOCHI_TYPES.XochiIntent ?? [] };
    expect(ethers.TypedDataEncoder.hashStruct("XochiIntent", types, t.message)).toBe(
      t.expected_struct_hash,
    );
    const domain = {
      name: "Xochi",
      version: v4.domain_version,
      chainId: t.message.fromChainId as number,
      salt: ethers.keccak256(ethers.toUtf8Bytes(v4.domain_version)),
    };
    expect(ethers.TypedDataEncoder.hash(domain, types, t.message)).toBe(t.expected_digest);
    if (t.wrong_spelling !== undefined) {
      expect(t.wrong_spelling_struct_hash).not.toBe(t.expected_struct_hash);
      expect(
        ethers.TypedDataEncoder.hashStruct("XochiIntent", types, {
          ...t.message,
          toToken: t.wrong_spelling,
        }),
      ).toBe(t.wrong_spelling_struct_hash);
    }
  });

  it.each(v4.comparisons)("compare $name", (c) => {
    expect(sameAsset(c.a, c.b)).toBe(c.equal);
  });

  it.each(v4.recipients)("recipient $name", (c) => {
    const a = recipientKey(c.chain_id, c.a);
    const b = recipientKey(c.chain_id, c.b);
    expect(a).not.toBeNull();
    const verdict = b === null ? "invalid" : a === b ? "equal" : "different";
    expect(verdict).toBe(c.expected);
  });

  it.each(v4.decoded)("decode $address", (d) => {
    if (d.witness_version === null) {
      const bytes = decodeBase58(d.address);
      expect(bytes && ethers.hexlify(bytes)).toBe(d.program);
    } else {
      expect(decodeSegwit(d.address)).toEqual({ version: d.witness_version, program: d.program });
    }
  });
});

// --- V5 --------------------------------------------------------------------------------------

const v5 = load<{ cases: { name: string; input: CostInput; expected: Json }[] }>("route-cost.json");

describe("V5 route-cost.json", () => {
  it.each(v5.cases)("$name", (c) => {
    expect(routeMetrics(c.input)).toEqual(c.expected);
  });
});

// --- Long-tail seller ------------------------------------------------------------------------

type SellerCase = { name: string; venue: string; now: number; quote: Json; expected: Json };
const lts = load<{
  types: Record<string, { name: string; type: string }[]>;
  pins: SellerPins;
  advertised_sellers: Record<string, { seller: string }[]>;
  pull_recipients: Record<string, { permit2: string }>;
  reasons: string[];
  cases: SellerCase[];
  substitution: {
    signer: string;
    signed_message: Json;
    signed_digest: string;
    signature: string;
    substituted_message: Json;
    substituted_digest: string;
    recovered_from_substituted: string;
  };
}>("long-tail-seller.json");

describe("long-tail-seller.json", () => {
  it.each(lts.cases)("$name", (c) => {
    const { digest, ...verdict } = c.expected;
    expect(checkSeller(lts.pins, c.venue, c.now, c.quote)).toEqual(verdict);
    const auth = c.quote.pull_authorization as { domain: Json; message: Json };
    expect(ethers.TypedDataEncoder.hash(auth.domain, lts.types, auth.message)).toBe(digest);
  });

  it("discovery never widens the pin: advertised sellers outside the pin refuse", () => {
    const windows = Object.values(lts.pins).flatMap((byChain) => Object.values(byChain).flat());
    const pinned = new Set(windows.map((w) => w.seller.toLowerCase()));
    const extra = Object.values(lts.advertised_sellers)
      .flat()
      .filter((w) => !pinned.has(w.seller.toLowerCase()));
    expect(extra.length).toBeGreaterThan(0);
    for (const [chainId, { permit2 }] of Object.entries(lts.pull_recipients)) {
      for (const byChain of Object.values(lts.pins)) {
        expect(byChain[chainId]?.some((w) => sameAsset(w.seller, permit2)) ?? false).toBe(false);
      }
    }
  });

  it("a substituted spender fails Permit2 signature verification", () => {
    const s = lts.substitution;
    const domain = (lts.cases[0]!.quote.pull_authorization as { domain: Json }).domain;
    expect(ethers.TypedDataEncoder.hash(domain, lts.types, s.signed_message)).toBe(s.signed_digest);
    expect(ethers.TypedDataEncoder.hash(domain, lts.types, s.substituted_message)).toBe(
      s.substituted_digest,
    );
    expect(ethers.recoverAddress(s.signed_digest, s.signature)).toBe(s.signer);
    const recovered = ethers.recoverAddress(s.substituted_digest, s.signature);
    expect(recovered).toBe(s.recovered_from_substituted);
    expect(recovered).not.toBe(s.signer);
  });
});

// --- H1-H8, H1b, H1c (consumer side) --------------------------------------------------------------------

type HttpCase = Json & { id: string; runner: string };
const http = load<{ cases: HttpCase[] }>("http-cases.json");
const httpCase = (id: string): HttpCase => http.cases.find((c) => c.id === id)!;

describe("http-cases.json", () => {
  it("lists H1-H8, H1b and H1c once each", () => {
    expect(http.cases.map((c) => c.id)).toEqual([
      "H1",
      "H1b",
      "H1c",
      "H2",
      "H7",
      "H8",
      "H3",
      "H4",
      "H5",
      "H6",
    ]);
  });

  it("H7: no long-tail scenario moves the origin token without a fill", () => {
    const h7 = httpCase("H7") as HttpCase & {
      scenarios: { name: string; expect: Json }[];
      expect: Json;
    };
    expect(h7.expect).toEqual({
      pull_in_separate_tx_from_sale: 0,
      partial_pulls: 0,
      pulls_per_intent_max: 1,
      solver_fronted_pull_before_payout_final: 0,
      atomic_shielded_funding_before_origin_final: 0,
      refunds_per_order_max: 1,
      payout_and_refund_both: 0,
      refund_before_payout_dead: 0,
      refund_while_credit_right_live: 0,
      pull_or_funding_before_signed_terms: 0,
      terminal_within_seconds_of_pull: 86400,
    });
    for (const sc of h7.scenarios) {
      // A refund is owed only where the token moved; where it did not, nothing is owed.
      if (sc.expect.origin_token_moved === false)
        expect(sc.expect.refund_owed ?? false).toBe(false);
    }
    const reverted = h7.scenarios.filter((sc) => sc.expect.tx_reverted === true);
    expect(reverted.map((sc) => sc.name)).toEqual([
      "atomic-sale-below-minimum-reverts",
      "atomic-sale-partial-fill-reverts",
      "solver-fronted-same-chain-one-tx",
    ]);
    // A solver_fronted pull never precedes a final payout, never shares a cross-chain tx and
    // never owes a refund; the only refund is an atomic pull whose payout then failed.
    const byName = new Map(h7.scenarios.map((sc) => [sc.name, sc] as const));
    for (const sc of h7.scenarios) {
      const order = (sc as unknown as { execution_order: string }).execution_order;
      if (order === "solver_fronted") {
        expect(sc.expect.refund_owed ?? false).toBe(false);
        expect(sc.expect.pull_before_payout_final ?? false).toBe(false);
      }
    }
    const crossChain = byName.get("solver-fronted-cross-chain-pull-after-final-payout")!;
    expect(crossChain.expect.pull_same_tx_as_payout).toBe(false);
    expect(byName.get("solver-fronted-payout-included-not-final")!.expect).toEqual({
      origin_token_moved: false,
      pull_calls: 0,
    });
    expect(
      h7.scenarios.filter((sc) => sc.expect.refund_owed === true).map((sc) => sc.name),
    ).toEqual([
      "atomic-sale-payout-fails-after-pull",
      "atomic-sale-shielded-payout-expires",
      "atomic-sale-shielded-payout-would-land-after-refund-start",
      "atomic-sale-shielded-payout-reorged-before-final",
      "atomic-sale-shielded-portal-deposit-pending-at-deadline",
    ]);
    // Per order, not only in total: every scenario owes at most one refund, a refund scenario
    // exactly one, a no-refund scenario none.
    for (const sc of h7.scenarios) {
      const refunds = (sc.expect.refunds ?? 0) as number;
      expect(refunds).toBeLessThanOrEqual(1);
      expect(refunds).toBe(sc.expect.refund_owed === true ? 1 : 0);
    }
    // SPEC 0.19 §2.3: a refund only ever follows an atomic pull.
    for (const sc of h7.scenarios.filter((x) => x.expect.refund_owed === true)) {
      expect((sc as unknown as { execution_order: string }).execution_order).toBe("atomic_sale");
      expect(sc.expect.terminal_within_seconds_of_pull).toBe(86400);
    }
    const shielded = h7.scenarios.filter(
      (sc) => (sc as unknown as { settlement?: string }).settlement === "shielded",
    );
    expect(shielded.map((sc) => sc.name)).toEqual([
      "atomic-sale-shielded-funds-after-origin-final",
      "atomic-sale-shielded-origin-reorged-before-final",
      "atomic-sale-shielded-payout-final-without-ack",
      "atomic-sale-shielded-payout-expires",
      "atomic-sale-shielded-payout-would-land-after-refund-start",
      "atomic-sale-shielded-payout-included-not-final-at-deadline",
      "atomic-sale-shielded-payout-reorged-before-final",
      "atomic-sale-shielded-portal-deposit-pending-at-deadline",
      "atomic-sale-shielded-l1-cancel-leaves-message-consumable",
      "atomic-sale-shielded-portal-deposit-consumed-before-reclaim",
      "atomic-sale-shielded-unreclaimable-rail-refused",
      "atomic-sale-shielded-pull-before-signed-terms",
      "solver-fronted-shielded-pull-after-aztec-and-l1-final",
      "solver-fronted-shielded-l2-final-l1-checkpoint-not-final",
    ]);
    expect(byName.get("atomic-sale-shielded-funds-after-origin-final")!.expect).toMatchObject({
      pull_and_sale_same_tx: true,
      corridor_funded_before_origin_final: false,
      corridor_funded_by: "sourceFunder",
    });
    expect(byName.get("atomic-sale-shielded-origin-reorged-before-final")!.expect).toEqual({
      corridor_funded: false,
      origin_token_moved: false,
      refund_owed: false,
    });
    // Delivered is Aztec finality as the venue observes it, never the recipient's ack.
    expect(byName.get("atomic-sale-shielded-payout-final-without-ack")!.expect).toMatchObject({
      delivered_on: "aztec_l2_finalized_and_l1_checkpoint_finalized",
      delivered_requires_recipient_ack: false,
      status: "completed",
      refund_owed: false,
    });
    // The payout expires by settlementServiceDeadline; the refund waits for it to be dead.
    expect(byName.get("atomic-sale-shielded-payout-expires")!.expect).toMatchObject({
      payout_valid_until_at_most: "settlementServiceDeadline",
      refund_starts_after: "aztec_final_block_past_settlementServiceDeadline_without_payout",
      refund_to: "origin_wallet",
      refund_token: "min_sale_proceeds.asset_id",
      refund_chain: "origin",
    });
    expect(
      byName.get("atomic-sale-shielded-payout-would-land-after-refund-start")!.expect,
    ).toMatchObject({ payout_included: false, payout_and_refund_both: false });
    expect(
      byName.get("atomic-sale-shielded-payout-included-not-final-at-deadline")!.expect,
    ).toMatchObject({ refund_started_before_payout_final_or_dead: false, status: "completed" });
    // Every credit right (L2 tx, L1-to-L2 message, claimable note) must be dead, observed
    // final, before the refund; a consumed right is a delivery.
    expect(
      byName.get("atomic-sale-shielded-portal-deposit-pending-at-deadline")!.expect,
    ).toMatchObject({
      refund_started_while_credit_right_live: false,
      credit_right_end: ["expired_by_protocol", "nullified", "reclaimed_by_venue"],
      credit_right_end_observed_final: true,
    });
    expect(byName.get("atomic-sale-shielded-l1-cancel-leaves-message-consumable")!.expect).toEqual({
      counts_as_reclaim: false,
      credit_right_live: true,
      refund_started: false,
    });
    expect(
      byName.get("atomic-sale-shielded-portal-deposit-consumed-before-reclaim")!.expect,
    ).toEqual({ status: "completed", refund_owed: false, refunds: 0 });
    expect(byName.get("atomic-sale-shielded-payout-reorged-before-final")!.expect).toMatchObject({
      payout_reincludable_after_refund_start: false,
      status: "refunded",
    });
    for (const n of [
      "atomic-sale-shielded-unreclaimable-rail-refused",
      "atomic-sale-shielded-pull-before-signed-terms",
    ]) {
      expect(byName.get(n)!.expect).toEqual({
        refused_before_pull: true,
        origin_token_moved: false,
        refund_owed: false,
      });
    }
    expect(
      byName.get("solver-fronted-shielded-pull-after-aztec-and-l1-final")!.expect,
    ).toMatchObject({
      pull_before_payout_final: false,
      finality_rule: "aztec_l2_finalized_and_l1_checkpoint_finalized",
    });
    expect(byName.get("solver-fronted-shielded-l2-final-l1-checkpoint-not-final")!.expect).toEqual({
      origin_token_moved: false,
      pull_calls: 0,
    });
  });

  it("H8: a Permit2 nonce another sale spent is a permanent, not-executed refusal", () => {
    type H8Case = {
      name: string;
      other_sale?: { same: string[]; state: string };
      request: { path: string };
      expect: Json & { details?: Json };
      client?: Json;
    };
    const h8 = httpCase("H8") as HttpCase & { cases: H8Case[] };
    const byName = new Map(h8.cases.map((c) => [c.name, c] as const));
    expect([...byName.keys()]).toEqual([
      "pull-nonce-spent",
      "nonce-recheck-after-claim-sale-not-sent",
      "other-sale-reverted-nonce-not-spent",
    ]);
    for (const c of h8.cases) {
      expect(c.request.path).toBe("/xochi/execute");
      if (c.other_sale)
        expect(c.other_sale.same).toEqual(["origin_chain", "owner", "permit2_nonce"]);
    }
    // SPEC §3.5: 422 validation_failed, refused before the claim and the pull, so it carries
    // the not-executed marker; the client re-quotes with a fresh nonce and never resends.
    const spent = byName.get("pull-nonce-spent")!;
    expect(spent.other_sale!.state).toBe("landed");
    expect(spent.expect).toEqual({
      status: 422,
      error: "validation_failed",
      details: { reason: "pull_nonce_spent", funds_moved: false },
      remedy: "request a new quote and sign it with a fresh Permit2 nonce",
      claimed: false,
      pull_calls: 0,
      origin_token_moved: false,
    });
    expect(spent.client).toEqual({
      resend_same_request: false,
      next: "requote_with_fresh_permit2_nonce",
    });
    // The race: the re-check after the claim carries no marker, so §3.5 reads it as in doubt;
    // the intent fails, the quote is spent, and the client re-quotes once status is failed.
    const race = byName.get("nonce-recheck-after-claim-sale-not-sent")!;
    expect(race.expect).toEqual({
      status: 503,
      error: "pull_failed",
      message: "The origin token's sale was not sent -- request a new quote to retry",
      details: { reason: "sale_not_sent" },
      markers_absent: ["funds_moved", "accepted"],
      claimed: true,
      pull_calls: 0,
      origin_token_moved: false,
      intent_status: "failed",
      retry_same_quote: { status: 409, error: "already_executed" },
    });
    expect(race.expect.details).not.toHaveProperty("funds_moved");
    expect(race.expect.details).not.toHaveProperty("accepted");
    expect((race as unknown as { recheck_refusals: string[] }).recheck_refusals).toContain(
      "pull_nonce_spent",
    );
    expect(race.client).toEqual({
      reads_as: "in_doubt",
      resend_same_request: false,
      next: "poll_status_then_requote_on_failed",
    });
    // A reverted sale never consumed its Permit2 nonce.
    const reverted = byName.get("other-sale-reverted-nonce-not-spent")!;
    expect(reverted.other_sale!.state).toBe("reverted");
    expect(reverted.expect).toEqual({ reason_never: "pull_nonce_spent" });
    // The venue's reason is never the client-side one.
    expect(JSON.stringify(h8)).not.toContain("pull_nonce_reused");
  });

  it("H1 is provider_route only; H1b pins the SPEC 0.18 §3.3 precedence per deploy state", () => {
    type Req = { body: { to_chain_id: number; from_token: string; settlement_preference: string } };
    type Deploy = {
      offered_settlements: string[];
      stealth_chains: number[];
      long_tail_private_settlement: boolean;
    };
    const h1 = httpCase("H1") as HttpCase & { requests: Req[]; expect: { details: Json } };
    const h1b = httpCase("H1b") as HttpCase & {
      cases: { deploy: Deploy; request: Req; expect: Json & { details?: Json } }[];
    };
    expect(new Set(h1.requests.map((r) => r.body.to_chain_id))).toEqual(
      new Set([8253038, 792703809]),
    );
    expect(h1.expect.details.reason).toBe("route_public_only");
    // The §3.3 order, steps 2-4, evaluated over each pinned deploy state.
    const verdict = (d: Deploy, r: Req) =>
      !d.offered_settlements.includes(r.body.settlement_preference)
        ? "settlement_not_allowed"
        : r.body.settlement_preference === "stealth" &&
            !d.stealth_chains.includes(r.body.to_chain_id)
          ? "stealth_requires_l1_destination"
          : !d.long_tail_private_settlement
            ? "route_private_not_enabled"
            : "accept";
    for (const c of h1b.cases) {
      expect(c.deploy.offered_settlements).not.toContain("shielded");
      const want = (c.expect.details?.reason as string | undefined) ?? c.expect.error;
      expect(verdict(c.deploy, c.request), JSON.stringify(c.deploy)).toBe(want);
    }
    const reasons = h1b.cases.map((c) => c.expect.details?.reason ?? c.expect.error);
    expect(new Set(reasons)).toEqual(
      new Set([
        "route_private_not_enabled",
        "settlement_not_allowed",
        "stealth_requires_l1_destination",
      ]),
    );
    const privateOff = h1b.cases.find(
      (c) => c.expect.details?.reason === "route_private_not_enabled",
    )!;
    expect(privateOff.expect).toMatchObject({ outbound_requests: 0, recipient_parsed: false });
    const longTail = new Set(h1b.cases.map((c) => c.request.body.from_token));
    expect(h1.requests.some((r) => longTail.has(r.body.from_token))).toBe(false);
  });

  it("H1c: the stealth keys it sends are the ones the response must not carry", () => {
    const h1c = httpCase("H1c") as HttpCase & {
      requests: { body: Json }[];
      expect: { status: number; response_never_contains: string[] };
    };
    const body = h1c.requests[0]!.body;
    expect(h1c.expect.status).toBe(200);
    expect(body.preview).toBe(true);
    expect(h1c.expect.response_never_contains).toEqual([
      body.stealth_spending_pub_key,
      body.stealth_viewing_pub_key,
    ]);
  });

  it("H1c pins a deploy state that passes every §3.3 refusal step", () => {
    const h1c = httpCase("H1c") as HttpCase & {
      requests: { body: Json }[];
      deploy: {
        offered_settlements: string[];
        stealth_chains: number[];
        long_tail_private_settlement: boolean;
        long_tail_private_order_cap_usd: number;
      };
    };
    const body = h1c.requests[0]!.body;
    expect(h1c.deploy.offered_settlements).toContain(body.settlement_preference);
    expect(h1c.deploy.stealth_chains).toContain(body.to_chain_id);
    expect(h1c.deploy.long_tail_private_settlement).toBe(true);
    expect(h1c.deploy.long_tail_private_order_cap_usd).toBeGreaterThan(0);
  });

  it("H3: a preview carrying a signable field is refused", () => {
    const h3 = httpCase("H3") as HttpCase & { responses: Json[]; expect: { consumer: string[] } };
    expect(h3.responses.map((r) => previewVerdict(r).verdict)).toEqual(h3.expect.consumer);
  });

  it("H5: the at_least re-race gate", () => {
    const h5 = httpCase("H5") as HttpCase & {
      at_least: {
        guaranteed_to_amount: string;
        slippage_bps: number;
        re_races: { expected_to_amount: string; verdict: string }[];
      };
    };
    const g = BigInt(h5.at_least.guaranteed_to_amount);
    const s = BigInt(h5.at_least.slippage_bps);
    for (const r of h5.at_least.re_races) {
      expect(reRaceCovers(g, BigInt(r.expected_to_amount), s) ? "accept" : "reject").toBe(
        r.verdict,
      );
    }
  });

  it("H5: after a 409 the client follows the original intent until it is terminal", () => {
    const h5 = httpCase("H5") as HttpCase & {
      after_409: { original_status: string; action: string }[];
    };
    for (const row of h5.after_409) {
      expect(after409(row.original_status), row.original_status).toBe(row.action);
    }
  });

  it("H5: post-pull status field names are exactly the SPEC §3.4 vocabulary", () => {
    const h5 = httpCase("H5") as HttpCase & { expect: Record<string, unknown> };
    expect(h5.expect.exact_sale_improves).toEqual({
      status_field: "deliveredAmount",
      equals: "guaranteedToAmount",
    });
    expect(h5.expect.completed_status_fields).toEqual([
      "deliveredAmount",
      "delivery",
      "guaranteedToAmount",
    ]);
    expect(h5.expect.provider_route_status_fields).toEqual(["provider", "providerOrderId"]);
    expect(h5.expect.refunded_status_fields).toEqual(["refundTxHash", "refundReason"]);
  });

  it("H5: post-pull status fields use the status object's camelCase convention", () => {
    const h5 = httpCase("H5") as HttpCase & { expect: Record<string, unknown> };
    const e = h5.expect as {
      exact_sale_improves: { status_field: string; equals: string };
      completed_status_fields: string[];
      provider_route_status_fields: string[];
      refunded_status_fields: string[];
    };
    const fields = [
      e.exact_sale_improves.status_field,
      e.exact_sale_improves.equals,
      ...e.completed_status_fields,
      ...e.provider_route_status_fields,
      ...e.refunded_status_fields,
    ];
    expect(fields.filter((f) => !/^[a-z][a-zA-Z0-9]*$/.test(f))).toEqual([]);
  });

  describe("H6", () => {
    type Parser = {
      name: string;
      runner: string;
      document_0_14?: { accepted: boolean; routes: number };
      document_0_15: {
        accepted: boolean;
        routes?: number;
        unusable_chain_ids?: number[];
        reads_new_corridors_as_routes?: boolean;
      };
    };
    const h6 = httpCase("H6") as HttpCase & {
      expect: { default_routes: string; strip_to_0_15_client: { routes: number } };
      parsers: Parser[];
    };

    it("the default body's routes are the 0.14 route fixture", () => {
      expect(h6.expect.default_routes).toBe(v1.routes_0_14);
      expect(parseRoutes(document014, "0.14", legacy)).toHaveLength(fixture014.routes.length);
    });

    it("strip and cache-poisoned bodies leave a 0.15 client no expanded route", () => {
      const legacyIdx = new Set(v1.parity.legacy_indices_0_15);
      const stripped = v1.cases.find((c) => c.name === "d2-strip-every-row-in-0.15")!;
      expect(parseRoutes(resolveDocument(stripped.document), "0.15", legacy)).toHaveLength(
        h6.expect.strip_to_0_15_client.routes,
      );
      const poisoned = parseRoutes(document014, "0.15", legacy);
      expect(poisoned.every((r) => r.basis === "legacy_implied")).toBe(true);
      expect(poisoned.map((r) => r.index).every((i) => legacyIdx.has(i))).toBe(true);
    });

    const local = h6.parsers.filter((p) => p.runner === "xochi-sdk");
    it("names every pinned parser, and this package runs the @xochi/signer one", () => {
      expect(h6.parsers.map((p) => p.runner).sort()).toEqual(["raxol", "xochi", "xochi-sdk"]);
      expect(local).toHaveLength(1);
    });

    it.each(local)("$name over both documents", (p) => {
      const old = parsePinnedCapabilities(document014);
      expect(old !== null).toBe(p.document_0_14!.accepted);
      expect(old!.routes).toHaveLength(p.document_0_14!.routes);

      const next = parsePinnedCapabilities(v1.document_0_15);
      expect(next !== null).toBe(p.document_0_15.accepted);
      expect(next!.routes).toHaveLength(p.document_0_15.routes!);
      expect(next!.chains.filter((c) => c.vmType === null).map((c) => c.chainId)).toEqual(
        p.document_0_15.unusable_chain_ids,
      );
      const newCorridors = next!.routes!.filter(
        (r) =>
          r.destination.kind === "chain" &&
          ["BTC", "SOL", "ETH", "WETH"].includes(r.destination.token),
      );
      expect(newCorridors.length > 0).toBe(p.document_0_15.reads_new_corridors_as_routes);
    });
  });
});
