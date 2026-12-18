// Reference evaluator for the SPEC 0.15.0 route-contract sets (capability-routes-v2,
// quote-guarantee, mandate-binding, asset-ids, route-cost, long-tail-seller, http-cases).
// It implements SPEC §2.3, §3.3, §3.6-§3.7, §4.7 and §6.1 from the prose, independently of the
// generator that wrote the expected verdicts: the bech32/bech32m and base58 decoders are local,
// and every amount is a bigint or an exact rational.

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isPositiveInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;

// --- Identifiers (SPEC §3.3 "Signed asset ids and recipients") ---------------------------------

const EVM_HEX = /^0x[0-9a-fA-F]{40}$/;

/** EVM ids compare case-insensitively; anything else byte-exact. */
export const sameAsset = (a: unknown, b: unknown): boolean =>
  typeof a === "string" &&
  typeof b === "string" &&
  (EVM_HEX.test(a) && EVM_HEX.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The spelling a signed `fromToken`/`toToken` carries: lowercase EVM hex, else verbatim. */
export const signedTokenSpelling = (discovery: string): string =>
  EVM_HEX.test(discovery) ? discovery.toLowerCase() : discovery;

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

const polymod = (values: readonly number[]): number => {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  return values.reduce((chk, v) => {
    const top = chk >>> 25;
    const next = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    return gen.reduce((acc, g, i) => ((top >>> i) & 1 ? (acc ^ g) >>> 0 : acc), next);
  }, 1);
};

const hrpExpand = (hrp: string): number[] => [
  ...[...hrp].map((c) => c.charCodeAt(0) >> 5),
  0,
  ...[...hrp].map((c) => c.charCodeAt(0) & 31),
];

const convertBits = (data: readonly number[], from: number, to: number): number[] | null => {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & ((1 << to) - 1));
    }
  }
  if (bits >= from || ((acc << (to - bits)) & ((1 << to) - 1)) !== 0) return null;
  return out;
};

export type WitnessProgram = { version: number; program: string };

/** BIP-173/BIP-350 mainnet segwit decode; `null` for any other network or encoding. */
export function decodeSegwit(address: string): WitnessProgram | null {
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) return null;
  const lower = address.toLowerCase();
  const sep = lower.lastIndexOf("1");
  if (sep < 1 || lower.length > 90 || sep + 7 > lower.length) return null;
  if (lower.slice(0, sep) !== "bc") return null;
  const data = [...lower.slice(sep + 1)].map((c) => BECH32_CHARSET.indexOf(c));
  if (data.some((d) => d < 0)) return null;
  const check = polymod([...hrpExpand("bc"), ...data]);
  const words = data.slice(0, -6);
  const version = words[0];
  if (version === undefined || version > 16) return null;
  if (check !== (version === 0 ? BECH32_CONST : BECH32M_CONST)) return null;
  const program = convertBits(words.slice(1), 5, 8);
  if (program === null || program.length < 2 || program.length > 40) return null;
  if (version === 0 && program.length !== 20 && program.length !== 32) return null;
  return {
    version,
    program: "0x" + program.map((b) => b.toString(16).padStart(2, "0")).join(""),
  };
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 decode to bytes, leading `1`s as zero bytes; `null` on a non-alphabet character. */
export function decodeBase58(value: string): Uint8Array | null {
  let n = 0n;
  for (const c of value) {
    const digit = BASE58.indexOf(c);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  const body: number[] = [];
  for (; n > 0n; n >>= 8n) body.unshift(Number(n & 0xffn));
  const zeros = value.length - value.replace(/^1+/, "").length;
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...body]);
}

const hex = (bytes: Uint8Array): string =>
  "0x" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

export const BITCOIN_CHAIN_ID = 8253038;
export const SOLANA_CHAIN_ID = 792703809;

/** The comparison key of a recipient on `chainId`, or `null` when it is not a valid one. */
export function recipientKey(chainId: number, value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  if (chainId === BITCOIN_CHAIN_ID) {
    const w = decodeSegwit(value);
    return w === null ? null : `${w.version}:${w.program}`;
  }
  if (chainId === SOLANA_CHAIN_ID) {
    const bytes = decodeBase58(value);
    return bytes === null || bytes.length !== 32 ? null : hex(bytes);
  }
  return EVM_HEX.test(value) ? value.toLowerCase() : value;
}

const sameRecipient = (chainId: number, a: unknown, b: unknown): boolean => {
  const ka = recipientKey(chainId, a);
  return ka !== null && ka === recipientKey(chainId, b);
};

// --- Routes (SPEC §6.1) ------------------------------------------------------------------------

export const SETTLEMENTS = [
  "inventory",
  "liquidate_then_pay",
  "provider_route",
  "escrow",
  "quote_through",
];
// SPEC 0.18 §6.1: only a provider_route row is public-only.
const PUBLIC_ONLY = ["provider_route"];
// SPEC §4.7: the settlements that sell through a venue and so carry `market_impact`.
const VENUE_PRICED = ["liquidate_then_pay", "provider_route"];
const QUOTE_VALUES = ["firm", "preview", "none"];
const MODES = ["public", "stealth", "shielded"];

export type LegacyClass = {
  class: string;
  symbols: "same" | "different" | "any";
  origin_endpoints: Readonly<Record<string, readonly number[]>>;
  destination_kind: "chain" | "zk_money";
  destination_endpoints?: Readonly<Record<string, readonly number[]>>;
  destination_symbols?: readonly string[];
  chains: "cross_chain" | "same_chain" | "any";
  privacy_modes: readonly string[];
};
/** The frozen 0.14 table: its classes and the producer's two networks. */
export type Legacy = {
  classes: readonly LegacyClass[];
  networks: { mainnet: readonly number[]; testnet: readonly number[] };
  /** Chain destinations the 0.14 producer can pay `stealth` to: EVM only. */
  stealth_destinations: readonly number[];
};

export type AcceptedRoute = {
  index: number;
  quote: string;
  execute: boolean;
  basis: "explicit" | "legacy_implied";
};

type BaseRoute = {
  originChainId: number;
  originToken: string;
  destinationKind: "chain" | "zk_money";
  destinationChainId: number | null;
  destinationToken: string;
  modes: string[];
};

const parseBase = (raw: unknown): BaseRoute | null => {
  if (!isRecord(raw) || !isRecord(raw.origin) || !isRecord(raw.destination)) return null;
  const { origin, destination } = raw;
  const modes = raw.privacy_modes;
  if (
    !isPositiveInt(origin.chain_id) ||
    !nonEmpty(origin.token) ||
    !nonEmpty(destination.token) ||
    !Array.isArray(modes) ||
    modes.length === 0 ||
    !modes.every((m) => typeof m === "string" && MODES.includes(m)) ||
    new Set(modes).size !== modes.length
  ) {
    return null;
  }
  const base = {
    originChainId: origin.chain_id,
    originToken: origin.token,
    destinationToken: destination.token,
    modes: modes as string[],
  };
  if (destination.kind === "chain" && isPositiveInt(destination.chain_id)) {
    return { ...base, destinationKind: "chain", destinationChainId: destination.chain_id };
  }
  if (destination.kind === "zk_money") {
    return { ...base, destinationKind: "zk_money", destinationChainId: null };
  }
  return null;
};

const isExpanded = (row: Json): boolean =>
  "settlement" in row ||
  "quote" in row ||
  "execute" in row ||
  (isRecord(row.origin) && "asset_id" in row.origin) ||
  (isRecord(row.destination) && "asset_id" in row.destination);

const sameNetwork = (legacy: Legacy, a: number, b: number): boolean =>
  [legacy.networks.mainnet, legacy.networks.testnet].some((n) => n.includes(a) && n.includes(b));

const matchesClass = (r: BaseRoute, c: LegacyClass, legacy: Legacy): boolean =>
  (c.origin_endpoints[r.originToken]?.includes(r.originChainId) ?? false) &&
  c.destination_kind === r.destinationKind &&
  (r.destinationKind === "zk_money"
    ? (c.destination_symbols?.includes(r.destinationToken) ?? false) &&
      sameNetwork(legacy, r.originChainId, r.originChainId)
    : r.destinationChainId !== null &&
      (c.destination_endpoints?.[r.destinationToken]?.includes(r.destinationChainId) ?? false) &&
      sameNetwork(legacy, r.originChainId, r.destinationChainId) &&
      (c.chains === "any" ||
        (c.chains === "cross_chain") === (r.destinationChainId !== r.originChainId))) &&
  (c.symbols === "any" || (c.symbols === "same") === (r.originToken === r.destinationToken)) &&
  r.modes.every((m) => c.privacy_modes.includes(m)) &&
  (!r.modes.includes("stealth") ||
    (r.destinationChainId !== null && legacy.stealth_destinations.includes(r.destinationChainId)));

const keyedValid = (row: Json, r: BaseRoute): boolean => {
  const origin = row.origin as Json;
  const destination = row.destination as Json;
  return (
    typeof row.settlement === "string" &&
    SETTLEMENTS.includes(row.settlement) &&
    typeof row.quote === "string" &&
    QUOTE_VALUES.includes(row.quote) &&
    typeof row.execute === "boolean" &&
    nonEmpty(origin.asset_id) &&
    nonEmpty(destination.asset_id) &&
    !(row.quote !== "firm" && row.execute) &&
    !(PUBLIC_ONLY.includes(row.settlement) && (r.modes.length !== 1 || r.modes[0] !== "public"))
  );
};

type Endpoint = { chainId: number; symbol: string; assetId: string };
const endpointsOf = (row: Json): Endpoint[] => {
  const o = row.origin as Json;
  const d = row.destination as Json;
  const out: Endpoint[] = [
    { chainId: o.chain_id as number, symbol: o.token as string, assetId: o.asset_id as string },
  ];
  if (d.kind === "chain") {
    out.push({
      chainId: d.chain_id as number,
      symbol: d.token as string,
      assetId: d.asset_id as string,
    });
  }
  return out;
};
const symbolKey = (e: Endpoint) => `${e.chainId}:${e.symbol}`;

/** A 0.15 client's reading of a `/capabilities` body (SPEC §6.1). */
/**
 * Whether a row's endpoints resolve in its document (SPEC §6.1 "Endpoints"): each chain endpoint's
 * chain is in `chains[]` and its symbol has a `tokens[]` address on that chain, equal to the
 * row's `asset_id` when it carries one; a chainless `zk_money` destination resolves when its
 * symbol is listed in `tokens[]`. A row that does not resolve is discarded, not guessed.
 */
const resolves = (doc: Json, row: Json): boolean => {
  const chains = new Set(
    (Array.isArray(doc.chains) ? doc.chains : []).filter(isRecord).map((c) => c.chain_id),
  );
  const tokens = (Array.isArray(doc.tokens) ? doc.tokens : []).filter(isRecord);
  const address = (symbol: unknown, chainId: unknown): unknown => {
    const t = tokens.find((x) => x.symbol === symbol);
    return t && isRecord(t.addresses) ? t.addresses[String(chainId)] : undefined;
  };
  const chainBound = (e: Json): boolean => {
    const listed = address(e.token, e.chain_id);
    return (
      chains.has(e.chain_id) &&
      typeof listed === "string" &&
      listed.length > 0 &&
      (!("asset_id" in e) || sameAsset(listed, e.asset_id))
    );
  };
  const destination = row.destination as Json;
  // The origin is always chain-bound, whatever additive keys it carries; only a destination
  // may be the chainless zk.money kind.
  return (
    chainBound(row.origin as Json) &&
    (destination.kind === "zk_money"
      ? tokens.some((t) => t.symbol === destination.token)
      : chainBound(destination))
  );
};

/** A 0.15 client's reading of a `/capabilities` body (SPEC §6.1). */
export function parseRoutes(
  doc: Json,
  requested: "0.14" | "0.15",
  legacy: Legacy,
): AcceptedRoute[] {
  if (!Array.isArray(doc.routes)) return [];
  const rows = doc.routes;
  const is015 = requested === "0.15" && doc.spec_version === "0.15.0";
  // Implicit defaults only on a body that says exactly 0.14.0; any other or missing version
  // is untrusted shape, and yields nothing.
  if (!is015 && doc.spec_version !== "0.14.0") return [];

  if (!is015) {
    return rows.flatMap((row, index): AcceptedRoute[] => {
      const base = parseBase(row);
      if (base === null || isExpanded(row as Json) || !resolves(doc, row as Json)) return [];
      return legacy.classes.some((c) => matchesClass(base, c, legacy))
        ? [{ index, quote: "firm", execute: true, basis: "legacy_implied" }]
        : [];
    });
  }

  const keyed = rows.flatMap((row, index) => {
    const base = parseBase(row);
    return base !== null && keyedValid(row as Json, base) ? [{ index, row: row as Json }] : [];
  });

  const idsBySymbol = new Map<string, Set<string>>();
  for (const e of keyed.flatMap(({ row }) => endpointsOf(row))) {
    const ids = idsBySymbol.get(symbolKey(e)) ?? new Set<string>();
    ids.add(signedTokenSpelling(e.assetId));
    idsBySymbol.set(symbolKey(e), ids);
  }

  return keyed
    .filter(
      ({ row }) =>
        endpointsOf(row).every((e) => (idsBySymbol.get(symbolKey(e))?.size ?? 0) <= 1) &&
        resolves(doc, row),
    )
    .map(({ index, row }) => ({
      index,
      quote: row.quote as string,
      execute: row.execute as boolean,
      basis: "explicit",
    }));
}

export type LookupOutcome =
  | "firm_executable"
  | "firm_not_executable"
  | "preview_only"
  | "listed_unquotable"
  | "unavailable";

/** What a client may do with an exact (origin, destination, mode) on a parsed 0.15 document. */
export function lookupRoute(
  doc: Json,
  accepted: readonly AcceptedRoute[],
  query: { origin: Json; destination: Json; privacy_mode: string },
): LookupOutcome {
  const rows = doc.routes as Json[];
  const matches = accepted.filter(({ index }) => {
    const row = rows[index]!;
    const o = row.origin as Json;
    const d = row.destination as Json;
    return (
      o.chain_id === query.origin.chain_id &&
      sameAsset(o.asset_id, query.origin.asset_id) &&
      d.kind === query.destination.kind &&
      d.chain_id === query.destination.chain_id &&
      sameAsset(d.asset_id, query.destination.asset_id)
    );
  });
  const only = matches.length === 1 ? matches[0]! : null;
  if (only === null) return "unavailable";
  if (!(rows[only.index]!.privacy_modes as string[]).includes(query.privacy_mode)) {
    return "unavailable";
  }
  if (only.quote === "none") return "listed_unquotable";
  if (only.quote === "preview") return "preview_only";
  return only.execute ? "firm_executable" : "firm_not_executable";
}

// --- Firm and preview quotes (SPEC §3.6) ----------------------------------------------------------

export type Verdict = { verdict: "accept" | "reject" | "legacy" | "replay"; reason?: string };
const ACCEPT: Verdict = { verdict: "accept" };
const reject = (reason: string): Verdict => ({ verdict: "reject", reason });

const POSITIVE = /^[1-9][0-9]*$/;
const units = (v: unknown): bigint | null =>
  typeof v === "string" && POSITIVE.test(v) ? BigInt(v) : null;
const uintOf = (v: unknown): bigint | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0
    ? BigInt(v)
    : typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v)
      ? BigInt(v)
      : null;

export const PREVIEW_FORBIDDEN = [
  "eip712",
  "pull_authorization",
  "deposit_address",
  "deposit_attestation",
  "guaranteed_to_amount",
  "delivery",
  "min_sale_proceeds",
];

export const previewVerdict = (response: Json): Verdict =>
  PREVIEW_FORBIDDEN.some((f) => f in response) ? reject("preview_signable") : ACCEPT;

export type QuoteCase = {
  signed_pull_nonces?: string[];
  pull_deadline_buffer_cap_seconds?: number;
  negotiated: boolean;
  route_class: "legacy" | "new_corridor";
  request: Json;
  route: Json;
  now: number;
  response: Json;
};

/**
 * The amount the request named, held to the served terms (SPEC §3.3 `swap_kind`).
 *
 * `exact_output`: the route must list it when it states `swap_kinds`; delivery is `exact`
 * and the guaranteed payout is `output_amount`; the solver-sized `from_amount` is served,
 * is the signed `fromAmount`, and sits within the taker's `max_from_amount`.
 * `exact_input`: an echoed `from_amount` is the requested one and the signed one.
 * Null when the amounts bind.
 */
function swapKindVerdict(request: Json, route: Json, q: Json, m: Json, g: bigint): Verdict | null {
  const served = q.from_amount;
  if (request.swap_kind === "exact_output") {
    const kinds = route.swap_kinds;
    if (kinds !== undefined && !(Array.isArray(kinds) && kinds.includes("exact_output"))) {
      return reject("swap_kind_not_in_route");
    }
    if (q.delivery !== "exact" || units(request.output_amount) !== g) {
      return reject("exact_output_mismatch");
    }
    const from = units(served);
    if (from === null || uintOf(m.fromAmount) !== from) return reject("from_amount_mismatch");
    const max = units(request.max_from_amount);
    if (max === null || from > max) return reject("from_amount_above_max");
    return null;
  }
  if (served !== undefined) {
    const from = units(served);
    if (from === null || from !== units(request.from_amount) || uintOf(m.fromAmount) !== from) {
      return reject("from_amount_mismatch");
    }
  }
  return null;
}

export const EXECUTION_ORDERS = ["atomic_sale", "solver_fronted"];

/**
 * SPEC 0.18 §2.3 "No pull without a fill", the client-checkable part: the execution order, the
 * committed minimum proceeds on the origin chain, an all-or-nothing pull that covers the quote
 * and a pull nonce this client has never signed.
 */
const DEFAULT_PULL_DEADLINE_BUFFER_CAP = 600;

function longTailVerdict(c: QuoteCase, q: Json, m: Json): Verdict | null {
  if (!EXECUTION_ORDERS.includes(q.execution_order as string)) {
    return reject("execution_order_unknown");
  }
  const p = q.min_sale_proceeds as Json | undefined;
  if (
    p === undefined ||
    p === null ||
    typeof p !== "object" ||
    units(p.amount) === null ||
    p.chain_id !== Number(m.fromChainId) ||
    typeof p.asset_id !== "string" ||
    p.asset_id === "" ||
    !(Number.isInteger(p.decimals) && (p.decimals as number) >= 0 && (p.decimals as number) <= 255)
  ) {
    return reject("min_proceeds_invalid");
  }
  const pull = ((q.pull_authorization as Json).message ?? {}) as Json;
  const permitted = (pull.permitted ?? {}) as Json;
  if (uintOf(permitted.amount) === null || uintOf(permitted.amount) !== uintOf(m.fromAmount)) {
    return reject("pull_amount_mismatch");
  }
  const deadline = uintOf(pull.deadline);
  if (deadline === null || deadline < BigInt(q.expires_at as number)) {
    return reject("pull_deadline_before_expiry");
  }
  // SPEC 0.18 §2.3: the client's own cap, from per-venue configuration, else 600 s.
  const cap = BigInt(c.pull_deadline_buffer_cap_seconds ?? DEFAULT_PULL_DEADLINE_BUFFER_CAP);
  if (deadline - BigInt(q.expires_at as number) > cap) {
    return reject("pull_deadline_too_far");
  }
  if ((c.signed_pull_nonces ?? []).includes(String(pull.nonce))) {
    return reject("pull_nonce_reused");
  }
  return null;
}

export function checkQuote(c: QuoteCase): Verdict {
  const { response: q, request, route } = c;
  if (!("quote_kind" in q)) {
    return c.negotiated || c.route_class === "new_corridor"
      ? reject("missing_quote_kind")
      : { verdict: "legacy" };
  }
  if (q.quote_kind === "preview") return previewVerdict(q);
  if (q.quote_kind !== "firm") return reject("quote_kind_unknown");

  const g = units(q.guaranteed_to_amount);
  const e = units(q.expected_to_amount);
  if (g === null || e === null) return reject("amount_format");
  if (q.delivery !== "exact" && q.delivery !== "at_least") return reject("delivery_unknown");
  if (e < g) return reject("expected_below_guaranteed");
  if (q.delivery === "exact" && e !== g) return reject("exact_expected_differs");

  const m = (q.eip712 as Json | undefined)?.message as Json | undefined;
  if (m === undefined) return reject("guaranteed_not_signed");
  if (uintOf(m.toAmount) !== g) return reject("guaranteed_not_signed");

  const amounts = swapKindVerdict(request, route, q, m, g);
  if (amounts !== null) return amounts;

  const origin = route.origin as Json;
  const destination = route.destination as Json;
  const toChainId = Number(m.toChainId);
  if (
    Number(m.fromChainId) !== request.from_chain_id ||
    toChainId !== request.to_chain_id ||
    Number(m.fromChainId) !== origin.chain_id ||
    toChainId !== destination.chain_id ||
    !sameAsset(m.fromToken, request.from_token) ||
    !sameAsset(m.toToken, request.to_token) ||
    !sameAsset(m.fromToken, origin.asset_id) ||
    !sameAsset(m.toToken, destination.asset_id)
  ) {
    return reject("route_mismatch");
  }
  if (!sameRecipient(toChainId, m.recipient, request.recipient_address)) {
    return reject("recipient_mismatch");
  }
  if (m.settlementPreference !== request.settlement_preference) return reject("mode_mismatch");
  if (!(route.privacy_modes as string[]).includes(m.settlementPreference as string)) {
    return reject("mode_not_in_route");
  }
  // SPEC 0.18 §3.6: on liquidate_then_pay the declared pull is the built Permit2 pull (MUST);
  // elsewhere it is a SHOULD and never a refusal.
  if (
    route.settlement === "liquidate_then_pay" &&
    (q.payment_method !== "permit2" ||
      (q.pull_authorization as Json | undefined)?.primaryType !== "PermitWitnessTransferFrom")
  ) {
    return reject("payment_method_mismatch");
  }
  if (route.settlement === "liquidate_then_pay") {
    const longTail = longTailVerdict(c, q, m);
    if (longTail !== null) return longTail;
  }
  if (uintOf(q.expires_at) === null || uintOf(q.expires_at) !== uintOf(m.deadline)) {
    return reject("expiry_mismatch");
  }
  if (BigInt(c.now) >= BigInt(q.expires_at as number)) return reject("expired");
  return ACCEPT;
}

// --- RouteMandate v2 binding (SPEC §3.7) -------------------------------------------------------------

/** `10000 * G >= (10000 - s) * E`: G is within `s` bps of E. */
export const withinSlippage = (g: bigint, e: bigint, s: bigint): boolean =>
  10000n * g >= (10000n - s) * e;

/** The at_least pre-pull re-race gate: the fresh E' must still sit within the stored tolerance. */
export const reRaceCovers = (g: bigint, ePrime: bigint, s: bigint): boolean =>
  g <= ePrime && withinSlippage(g, ePrime, s);

/** Item 314's EIP-712 domain, constructed here and never read off the envelope. */
export const MANDATE_DOMAIN = {
  name: "Xochi Mandate",
  version: "2",
  chainId: 1,
  verifyingContract: "0x0000000000000000000000000000000000000000",
} as const;
/** Item 314's RouteMandate v2 field set, exactly. */
export const MANDATE_FIELDS = [
  "human_wallet",
  "agent_wallet",
  "scopes",
  "max_amount_usd",
  "max_calls",
  "expires_at",
  "nonce",
  "origin_chain_id",
  "origin_token",
  "origin_amount",
  "dest_network",
  "dest_asset",
  "recipient_mode",
  "recipient",
  "min_net_out",
  "max_slippage_bps",
] as const;
/** Execution states that release a mandate for another intent; `completed` spends it. */
export const RELEASED_STATES = ["refunded", "failed", "expired"];

const exactFields = (message: Json): boolean =>
  Object.keys(message).length === MANDATE_FIELDS.length &&
  MANDATE_FIELDS.every((f) => f in message);
export const EIP7528_NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const RECIPIENT_MODES = ["public", "stealth", "shielded"];

/** Item 314 `dest_network` to the order's chain id. */
export function destNetworkChainId(network: unknown): number | null {
  if (network === "bitcoin-mainnet") return BITCOIN_CHAIN_ID;
  if (network === "solana-mainnet") return SOLANA_CHAIN_ID;
  const m = typeof network === "string" ? /^eip155:([1-9][0-9]*)$/.exec(network) : null;
  const id = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(id) && id !== BITCOIN_CHAIN_ID && id !== SOLANA_CHAIN_ID ? id : null;
}

/** Item 314 `dest_asset` to the order's `to_token` spelling. */
export function destAssetId(network: unknown, asset: unknown): string | null {
  const evm = typeof network === "string" && network.startsWith("eip155:");
  if (asset === "native") return evm ? EIP7528_NATIVE : "native";
  const m = typeof asset === "string" ? /^erc20:(0x[0-9a-f]{40})$/.exec(asset) : null;
  return evm && m ? m[1]! : null;
}

/** The item 314 `recipient` bytes the order's recipient encodes to, lowercase hex. */
export function recipientBytes(order: Json, mode: string): string | null {
  const chainId = order.to_chain_id as number;
  if (mode === "stealth") {
    const spend = order.stealth_spending_pub_key;
    const view = order.stealth_viewing_pub_key;
    return typeof spend === "string" && typeof view === "string"
      ? (spend + view.slice(2)).toLowerCase()
      : null;
  }
  if (mode !== "public") return null;
  if (chainId === BITCOIN_CHAIN_ID) {
    const w = typeof order.recipient === "string" ? decodeSegwit(order.recipient) : null;
    if (w === null) return null;
    const opcode = w.version === 0 ? 0 : 0x50 + w.version;
    const size = (w.program.length - 2) / 2;
    return (
      "0x" +
      opcode.toString(16).padStart(2, "0") +
      size.toString(16).padStart(2, "0") +
      w.program.slice(2)
    );
  }
  if (chainId === SOLANA_CHAIN_ID) {
    const bytes = typeof order.recipient === "string" ? decodeBase58(order.recipient) : null;
    return bytes !== null && bytes.length === 32 ? hex(bytes) : null;
  }
  return typeof order.recipient === "string" && EVM_HEX.test(order.recipient)
    ? order.recipient.toLowerCase()
    : null;
}

export type Execution = { mandate_digest: string; intent_id: string; state: string };
/** After a `409 already_executed`: what the client does, read off the ORIGINAL intent's status. */
export type After409 = "poll" | "done" | "requote";
export function after409(originalStatus: string): After409 {
  if (originalStatus === "completed") return "done";
  return ["refunded", "failed", "expired"].includes(originalStatus) ? "requote" : "poll";
}

export type MandateVerdict = Verdict & { record?: Execution };

export type MandateCase = {
  phase: "authorize" | "pre_pull";
  now: number;
  /** The X-Xochi-Delegation wire envelope: exactly `{version, message, signature}`. */
  mandate: Json & { message: Json; signature: string };
  signed_intent: Json;
  stored_order: Json;
  pull_amount: string;
  executions?: Execution[];
  re_race?: Json;
  /**
   * True only for the worker that holds this intent's claim and continues it to the pull. Any
   * other caller presenting a claimed intent (an API retry) gets the recorded state back.
   */
  claim_holder?: boolean;
};

/** Hashes and recovers a RouteMandate v2 envelope; the caller supplies the EIP-712 primitives. */
export type MandateCrypto = {
  digest: (domain: Json, message: Json) => string;
  recover: (digest: string, signature: string) => string;
};

/**
 * The composed verifier: a signed RouteMandate v2 (item 314), the signed XochiIntent, and the
 * authoritative stored order the intent's ids resolve to. The mandate carries no quote or intent
 * id; the order is bound to it by its route, recipient, amounts and limits, and the execution is
 * recorded against the mandate digest.
 */
export function checkMandate(c: MandateCase, crypto: MandateCrypto): MandateVerdict {
  const { mandate, signed_intent: si, stored_order: o } = c;
  const route = (isRecord(o.route) ? o.route : {}) as Json;
  if (!("version" in mandate)) {
    return o.route_class === "new_corridor"
      ? reject("legacy_mandate_new_corridor")
      : { verdict: "legacy" };
  }
  if (mandate.version !== 2) return reject("mandate_version_unknown");
  // The envelope carries no domain: one supplied is refused, never read. The digest is always
  // taken over the domain constructed here.
  const keys = Object.keys(mandate).sort();
  if (keys.join(",") !== "message,signature,version") return reject("mandate_malformed");
  const md = mandate.message;
  if (!isRecord(md) || !exactFields(md)) return reject("mandate_malformed");
  let digest: string;
  try {
    digest = crypto.digest(MANDATE_DOMAIN, md);
  } catch {
    return reject("mandate_malformed");
  }
  let signer: string | null = null;
  try {
    signer = crypto.recover(digest, mandate.signature);
  } catch {
    signer = null;
  }
  if (signer === null || !sameAsset(signer, md.human_wallet)) return reject("mandate_signature");
  if (!Array.isArray(md.scopes) || !md.scopes.includes("execute")) return reject("scope");

  // One exact-input execution per mandate digest. In production this is one atomic
  // compare-and-set on the digest's record, made before any pull (SPEC §3.7).
  const prior = (c.executions ?? []).filter((x) => x.mandate_digest === digest);
  const mine = prior.find((x) => x.intent_id === si.intentId);
  // The claim holder's own continuation to the pull re-runs every check; anyone else presenting
  // a claimed intent (an API retry) only reads the recorded state back.
  const continuing =
    mine !== undefined &&
    c.claim_holder === true &&
    c.phase === "pre_pull" &&
    mine.state === "claimed";
  // Initial authorization and retries refuse a mismatched stored order up front; the claim
  // holder's reread goes through bindOrder, so its refusal releases the claim.
  if (!continuing && !sameOrderIds(c)) return reject("stored_order_mismatch");
  if (mine !== undefined && !continuing) return { verdict: "replay", record: mine };
  if (!continuing) {
    if (prior.some((x) => x.state === "completed")) return reject("mandate_spent");
    if (prior.some((x) => !RELEASED_STATES.includes(x.state))) return reject("mandate_in_use");
    const maxCalls = uintOf(md.max_calls);
    if (maxCalls === null || BigInt(new Set(prior.map((x) => x.intent_id)).size) >= maxCalls) {
      return reject("max_calls");
    }
  }
  const bound = bindOrder(c, md, route);
  if (continuing) {
    // Past the claim, a refusal releases it (the attempt is spent); a pass moves it to the pull.
    const state =
      bound.verdict === "accept" ? "pulling" : bound.reason === "expired" ? "expired" : "failed";
    return { ...bound, record: { ...mine!, state } };
  }
  return bound.verdict === "accept"
    ? {
        verdict: "accept",
        record: { mandate_digest: digest, intent_id: si.intentId as string, state: "claimed" },
      }
    : bound;
}

const sameOrderIds = (c: MandateCase): boolean =>
  c.stored_order.quote_id === c.signed_intent.quoteId &&
  c.stored_order.intent_id === c.signed_intent.intentId;

/** Every stored-order, claim, guarantee, time and pre-pull check after the claim gate. */
function bindOrder(c: MandateCase, md: Json, route: Json): Verdict {
  const { signed_intent: si, stored_order: o } = c;
  if (!sameOrderIds(c)) return reject("stored_order_mismatch");

  if (o.quote_kind !== "firm") return reject("not_firm");
  if (route.quote !== "firm" || route.execute !== true) return reject("route_not_executable");
  const ro = (route.origin ?? {}) as Json;
  const rd = (route.destination ?? {}) as Json;
  if (
    ro.chain_id !== o.from_chain_id ||
    !sameAsset(ro.asset_id, o.from_token) ||
    rd.kind !== "chain" ||
    rd.chain_id !== o.to_chain_id ||
    !sameAsset(rd.asset_id, o.to_token)
  ) {
    return reject("route_mismatch");
  }
  const mode = o.settlement_preference;
  if (!Array.isArray(route.privacy_modes) || !route.privacy_modes.includes(mode)) {
    return reject("mode_not_in_route");
  }

  const deadline = uintOf(si.deadline);
  const storedExpiry = uintOf(o.expires_at);
  if (deadline === null || storedExpiry === null || storedExpiry !== deadline) {
    return reject("expiry_mismatch");
  }

  const toChainId = o.to_chain_id as number;
  if (
    !sameAsset(si.wallet, o.wallet) ||
    Number(si.fromChainId) !== o.from_chain_id ||
    Number(si.toChainId) !== toChainId ||
    !sameAsset(si.fromToken, o.from_token) ||
    !sameAsset(si.toToken, o.to_token) ||
    !sameRecipient(toChainId, si.recipient, o.recipient) ||
    si.settlementPreference !== mode
  ) {
    return reject("order_mismatch");
  }
  const fromAmount = uintOf(si.fromAmount);
  if (
    fromAmount === null ||
    fromAmount !== units(o.from_amount) ||
    fromAmount !== units(c.pull_amount) ||
    fromAmount !== units(md.origin_amount)
  ) {
    return reject("amount_binding");
  }

  const modeIndex = Number(md.recipient_mode);
  const claimedRecipient = typeof md.recipient === "string" ? md.recipient.toLowerCase() : null;
  if (
    !sameAsset(md.agent_wallet, o.wallet) ||
    uintOf(md.origin_chain_id) !== BigInt(o.from_chain_id as number) ||
    !sameAsset(md.origin_token, o.from_token) ||
    destNetworkChainId(md.dest_network) !== toChainId ||
    !sameAsset(destAssetId(md.dest_network, md.dest_asset), o.to_token) ||
    RECIPIENT_MODES[modeIndex] !== mode ||
    claimedRecipient === null ||
    recipientBytes(o, mode as string) !== claimedRecipient
  ) {
    return reject("mandate_claims_mismatch");
  }

  if (o.delivery !== "exact" && o.delivery !== "at_least") return reject("delivery_unknown");
  const g = units(o.guaranteed_to_amount);
  const e = units(o.expected_to_amount);
  if (g === null || e === null || e < g) return reject("expected_below_guaranteed");
  if (o.delivery === "exact" && e !== g) return reject("exact_expected_differs");
  if (uintOf(si.toAmount) !== g) return reject("guaranteed_not_signed");
  const minNetOut = units(md.min_net_out);
  if (minNetOut === null || g < minNetOut) return reject("min_net_out");
  const bps = uintOf(md.max_slippage_bps);
  if (bps === null || bps > 9999n) return reject("slippage");
  if (!withinSlippage(g, e, bps)) return reject("slippage");

  const mandateExpiry = uintOf(md.expires_at);
  if (mandateExpiry === null) return reject("expired");
  const until = deadline < mandateExpiry ? deadline : mandateExpiry;
  if (BigInt(c.now) >= until) return reject("expired");

  if (c.phase === "pre_pull" && o.delivery === "at_least") {
    const s = uintOf(o.slippage_bps);
    if (s === null || s > bps) return reject("slippage");
    const ePrime = units((c.re_race ?? {}).expected_to_amount);
    if (ePrime === null || !reRaceCovers(g, ePrime, s)) return reject("expected_out_of_band");
  }
  return ACCEPT;
}

// --- Route cost and market impact (SPEC §4.7) --------------------------------------------------

type Price = { usd: string; observed_at: number; fresh: boolean } | null;
type Rational = { n: bigint; d: bigint };

const decimal = (s: string): Rational => {
  const [whole, frac = ""] = s.split(".");
  return { n: BigInt(whole! + frac), d: 10n ** BigInt(frac.length) };
};
const value = (amount: string, decimals: number, p: string): Rational => {
  const price = decimal(p);
  return { n: BigInt(amount) * price.n, d: price.d * 10n ** BigInt(decimals) };
};
const ceilDiv = (n: bigint, d: bigint): bigint => (n >= 0n ? (n + d - 1n) / d : -(-n / d));

/** `ceil((in - out) / in * 10000)` over exact rationals. */
export const shortfallBps = (input: Rational, output: Rational): bigint =>
  ceilDiv((input.n * output.d - output.n * input.d) * 10000n, input.n * output.d);

export type Metric =
  | { status: "ok"; bps: number; prices_observed_at: number }
  | { status: "unavailable"; reason: string }
  | { status: "not_applicable" };

const priced = (prices: readonly Price[], compute: () => bigint): Metric => {
  if (prices.some((p) => p === null)) return { status: "unavailable", reason: "price_unobserved" };
  const present = prices as { usd: string; observed_at: number; fresh: boolean }[];
  if (present.some((p) => !p.fresh)) return { status: "unavailable", reason: "price_stale" };
  return {
    status: "ok",
    bps: Number(compute()),
    prices_observed_at: Math.min(...present.map((p) => p.observed_at)),
  };
};

export type CostInput = {
  settlement: string;
  from_amount: string;
  origin_decimals: number;
  origin_price: Price;
  guaranteed_to_amount: string;
  destination_decimals: number;
  destination_price: Price;
  venue: {
    input: string;
    expected_output: string;
    output_decimals: number;
    output_price: Price;
  } | null;
};

export function routeMetrics(i: CostInput): { route_cost: Metric; market_impact: Metric } {
  const routeCost = priced([i.origin_price, i.destination_price], () =>
    shortfallBps(
      value(i.from_amount, i.origin_decimals, i.origin_price!.usd),
      value(i.guaranteed_to_amount, i.destination_decimals, i.destination_price!.usd),
    ),
  );
  const venue = i.venue;
  const marketImpact: Metric = !VENUE_PRICED.includes(i.settlement)
    ? { status: "not_applicable" }
    : venue === null
      ? { status: "unavailable", reason: "no_venue_estimate" }
      : priced([i.origin_price, venue.output_price], () =>
          shortfallBps(
            value(venue.input, i.origin_decimals, i.origin_price!.usd),
            value(venue.expected_output, venue.output_decimals, venue.output_price!.usd),
          ),
        );
  return { route_cost: routeCost, market_impact: marketImpact };
}

// --- Long-tail seller (SPEC §2.3) --------------------------------------------------------------------

export type SellerWindow = { seller: string; valid_from: number; valid_until: number };
export type SellerPins = Readonly<
  Record<string, Readonly<Record<string, readonly SellerWindow[]>>>
>;

const PERMIT2_ADDRESS = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const isInt = (v: unknown): v is number => Number.isSafeInteger(v);

/**
 * The SPEC §2.3 seller check for a `liquidate_then_pay` firm quote from `venue`. Prerequisites the
 * caller has already run: the intent binding (so `from_chain_id` is the signed origin chain) and
 * the Permit2 shape check. This re-asserts the two it reads: the Permit2 domain is that chain's
 * Permit2, and every timestamp is an integer.
 */
export function checkSeller(pins: SellerPins, venue: string, now: number, quote: Json): Verdict {
  const auth = (isRecord(quote.pull_authorization) ? quote.pull_authorization : {}) as Json;
  const domain = (isRecord(auth.domain) ? auth.domain : {}) as Json;
  const message = (isRecord(auth.message) ? auth.message : {}) as Json;
  const deadline = uintOf(message.deadline);
  const expiresAt = quote.expires_at;
  if (
    !isInt(now) ||
    !isInt(expiresAt) ||
    deadline === null ||
    !isPositiveInt(quote.from_chain_id) ||
    domain.chainId !== quote.from_chain_id ||
    !sameAsset(domain.verifyingContract, PERMIT2_ADDRESS)
  ) {
    return reject("malformed");
  }
  if (now >= expiresAt) return reject("quote_expired");
  if (deadline < BigInt(expiresAt)) return reject("pull_deadline_before_expiry");

  const windows = pins[venue]?.[String(quote.from_chain_id)];
  if (windows === undefined || windows.length === 0) return reject("seller_unpinned_chain");
  const pinned = windows.filter(
    (w) => sameAsset(w.seller, message.spender) && isInt(w.valid_from) && isInt(w.valid_until),
  );
  if (pinned.length === 0) return reject("seller_unlisted");
  return pinned.some((w) => w.valid_from <= now && deadline <= BigInt(w.valid_until))
    ? ACCEPT
    : reject("seller_window");
}
