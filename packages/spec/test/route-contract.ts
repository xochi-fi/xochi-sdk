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
const PUBLIC_ONLY = ["liquidate_then_pay", "provider_route"];
const QUOTE_VALUES = ["firm", "preview", "none"];
const MODES = ["public", "stealth", "shielded"];

export type LegacyClass = {
  class: string;
  origin_symbols: string[];
  origin_chain_ids?: number[];
  destination_kind: "chain" | "zk_money";
  destination_symbols: string[];
  destination_chain_ids?: number[];
  chains: "cross_chain" | "same_chain" | "any";
  privacy_modes: string[];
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

const matchesClass = (r: BaseRoute, c: LegacyClass): boolean =>
  c.origin_symbols.includes(r.originToken) &&
  (c.origin_chain_ids === undefined || c.origin_chain_ids.includes(r.originChainId)) &&
  c.destination_kind === r.destinationKind &&
  c.destination_symbols.includes(r.destinationToken) &&
  (c.destination_chain_ids === undefined ||
    (r.destinationChainId !== null && c.destination_chain_ids.includes(r.destinationChainId))) &&
  (c.chains === "any" ||
    (r.destinationChainId !== null &&
      (c.chains === "cross_chain") === (r.destinationChainId !== r.originChainId))) &&
  r.modes.every((m) => c.privacy_modes.includes(m));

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

/** Asset ids the document's `tokens[]` lists, as `chainId:symbol -> address`. */
const tokenTable = (doc: Json): Map<string, string> =>
  new Map(
    (Array.isArray(doc.tokens) ? doc.tokens : []).filter(isRecord).flatMap((t) =>
      isRecord(t.addresses) && typeof t.symbol === "string"
        ? Object.entries(t.addresses)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string")
            .map(([chainId, address]) => [`${chainId}:${t.symbol}`, address] as const)
        : [],
    ),
  );

/** A 0.15 client's reading of a `/capabilities` body (SPEC §6.1). */
export function parseRoutes(
  doc: Json,
  requested: "0.14" | "0.15",
  classes: readonly LegacyClass[],
): AcceptedRoute[] {
  if (!Array.isArray(doc.routes)) return [];
  const rows = doc.routes;
  const is015 = requested === "0.15" && doc.spec_version === "0.15.0";

  if (!is015) {
    return rows.flatMap((row, index): AcceptedRoute[] => {
      const base = parseBase(row);
      if (base === null || isExpanded(row as Json)) return [];
      return classes.some((c) => matchesClass(base, c))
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
  const tokens = tokenTable(doc);

  return keyed
    .filter(({ row }) =>
      endpointsOf(row).every((e) => {
        if ((idsBySymbol.get(symbolKey(e))?.size ?? 0) > 1) return false;
        const listed = tokens.get(symbolKey(e));
        return listed === undefined || sameAsset(listed, e.assetId);
      }),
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

export type Verdict = { verdict: "accept" | "reject" | "legacy"; reason?: string };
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
];

export const previewVerdict = (response: Json): Verdict =>
  PREVIEW_FORBIDDEN.some((f) => f in response) ? reject("preview_signable") : ACCEPT;

export type QuoteCase = {
  negotiated: boolean;
  route_class: "legacy" | "new_corridor";
  request: Json;
  route: Json;
  now: number;
  response: Json;
};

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

export type MandateCase = {
  phase: "authorize" | "pre_pull";
  now: number;
  mandate: Json;
  stored_quote: Json;
  signed_intent: Json;
  pull_amount: string;
  re_race?: Json;
};

export function checkMandate(c: MandateCase): Verdict {
  const { mandate: md, stored_quote: sq, signed_intent: si } = c;
  const route = sq.route as Json;
  if (md.version !== 2 && sq.route_class === "new_corridor") {
    return reject("legacy_mandate_new_corridor");
  }
  if (sq.quote_kind !== "firm") return reject("not_firm");
  if (route.quote !== "firm" || route.execute !== true) return reject("route_not_executable");

  const toChainId = Number(si.toChainId);
  const sameOrder =
    md.quote_id === si.quoteId &&
    si.quoteId === sq.quote_id &&
    md.intent_id === si.intentId &&
    si.intentId === sq.intent_id &&
    sameAsset(md.wallet, si.wallet) &&
    md.from_chain_id === Number(si.fromChainId) &&
    md.to_chain_id === toChainId &&
    sameAsset(md.from_token, si.fromToken) &&
    sameAsset(md.to_token, si.toToken) &&
    sameRecipient(toChainId, md.recipient, si.recipient) &&
    md.settlement_preference === si.settlementPreference;
  if (!sameOrder) return reject("order_mismatch");
  if (!(route.privacy_modes as string[]).includes(si.settlementPreference as string)) {
    return reject("mode_not_in_route");
  }

  const fromAmount = uintOf(si.fromAmount);
  if (
    fromAmount === null ||
    fromAmount !== units(md.origin_amount) ||
    fromAmount !== units(c.pull_amount)
  ) {
    return reject("amount_binding");
  }

  const g = units(sq.guaranteed_to_amount);
  const e = units(sq.expected_to_amount);
  if (g === null || e === null || e < g) return reject("expected_below_guaranteed");
  if (sq.delivery === "exact" && e !== g) return reject("exact_expected_differs");
  if (uintOf(si.toAmount) !== g) return reject("guaranteed_not_signed");
  const minNetOut = units(md.min_net_out);
  if (minNetOut === null || g < minNetOut) return reject("min_net_out");
  const bps = md.max_slippage_bps;
  if (!Number.isSafeInteger(bps) || (bps as number) < 0 || (bps as number) > 10000) {
    return reject("slippage");
  }
  const maxSlippage = BigInt(bps as number);
  if (!withinSlippage(g, e, maxSlippage)) return reject("slippage");

  const deadline = uintOf(si.deadline);
  const mandateExpiry = uintOf(md.expires_at);
  if (deadline === null || mandateExpiry === null) return reject("expired");
  const until = deadline < mandateExpiry ? deadline : mandateExpiry;
  if (BigInt(c.now) >= until) return reject("expired");

  if (c.phase === "pre_pull" && sq.delivery === "at_least") {
    const s = BigInt(sq.slippage_bps as number);
    if (s > maxSlippage) return reject("slippage");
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
  const marketImpact: Metric = !PUBLIC_ONLY.includes(i.settlement)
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

export function checkSeller(
  pins: Readonly<Record<string, readonly SellerWindow[]>>,
  now: number,
  quote: Json,
): Verdict {
  const chainId = String(quote.from_chain_id);
  const windows = pins[chainId];
  if (windows === undefined || windows.length === 0) return reject("seller_unpinned_chain");
  const auth = quote.pull_authorization as Json;
  const spender = (auth.message as Json).spender;
  const pinned = windows.filter((w) => sameAsset(w.seller, spender));
  if (pinned.length === 0) return reject("seller_unlisted");
  const pullDeadline = Number((auth.message as Json).deadline);
  return pinned.some((w) => w.valid_from <= now && pullDeadline <= w.valid_until)
    ? ACCEPT
    : reject("seller_window");
}
