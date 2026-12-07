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
  symbols: "same" | "different" | "any";
  origin_symbols: string[];
  origin_chain_ids: number[];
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
  c.origin_chain_ids.includes(r.originChainId) &&
  c.destination_kind === r.destinationKind &&
  c.destination_symbols.includes(r.destinationToken) &&
  (c.symbols === "any" || (c.symbols === "same") === (r.originToken === r.destinationToken)) &&
  (r.destinationKind === "zk_money" ||
    (c.destination_chain_ids !== undefined &&
      r.destinationChainId !== null &&
      c.destination_chain_ids.includes(r.destinationChainId))) &&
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
  // Implicit defaults only on a body that says exactly 0.14.0; any other or missing version
  // is untrusted shape, and yields nothing.
  if (!is015 && doc.spec_version !== "0.14.0") return [];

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

export const MANDATE_DOMAIN = { name: "Xochi Mandate", version: "2" };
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

export type Execution = { mandate_digest: string; intent_id: string };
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
  mandate: { version: number; domain: Json; message: Json; signature: string };
  signed_intent: Json;
  stored_order: Json;
  pull_amount: string;
  executions?: Execution[];
  re_race?: Json;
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
  if (mandate.version !== 2) {
    return o.route_class === "new_corridor"
      ? reject("legacy_mandate_new_corridor")
      : { verdict: "legacy" };
  }
  const md = mandate.message;
  if (
    mandate.domain.name !== MANDATE_DOMAIN.name ||
    mandate.domain.version !== MANDATE_DOMAIN.version
  ) {
    return reject("mandate_signature");
  }
  const digest = crypto.digest(mandate.domain, md);
  let signer: string | null = null;
  try {
    signer = crypto.recover(digest, mandate.signature);
  } catch {
    signer = null;
  }
  if (signer === null || !sameAsset(signer, md.human_wallet)) return reject("mandate_signature");
  if (!Array.isArray(md.scopes) || !md.scopes.includes("execute")) return reject("scope");

  if (o.quote_id !== si.quoteId || o.intent_id !== si.intentId) {
    return reject("stored_order_mismatch");
  }
  const record: Execution = { mandate_digest: digest, intent_id: si.intentId as string };
  const prior = (c.executions ?? []).filter((x) => x.mandate_digest === digest);
  if (prior.some((x) => x.intent_id === record.intent_id)) return { verdict: "replay", record };
  const maxCalls = uintOf(md.max_calls);
  if (maxCalls === null || BigInt(new Set(prior.map((x) => x.intent_id)).size) >= maxCalls) {
    return reject("max_calls");
  }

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
  return { verdict: "accept", record };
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
