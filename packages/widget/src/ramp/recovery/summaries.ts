/**
 * Browser-local, sanitized summaries of Peer onramp operations (W3).
 *
 * The S4 `RampOperationStore` (`xochi:ramp/1:<operation_id>`) keeps each
 * operation's snapshot and command receipts. It has no index, so this list is
 * the index: one row per operation, holding only what the review screen showed
 * plus the public wallet the operation is bound to. The `operation_id` is a
 * widget-minted UUID; it cannot retrieve anything from Peer.
 *
 * Stored as a receipt: the public Base transaction hash of the intent
 * (`signal_tx`), which anyone can already read on-chain.
 *
 * Never stored here: provider session or order ids, intent hashes, payment
 * recipients or handles, proof material, bearer URLs, raw provider data. Every
 * write and every read is an explicit projection through a strict schema, so a
 * field outside the allowlist is dropped on the way in and a row carrying one
 * is refused on the way out.
 */

import {
  RampErrorCodeSchema,
  RampLegStateSchema,
  RampMoneySchema,
  type RampErrorCode,
  type RampLegState,
  type RampMoney,
  type RampSnapshot,
} from "@xochi/client";
import { RAMP_REF_PATTERN } from "@xochi/widget-lib";
import { z } from "zod";
import { STORAGE_KEYS } from "../../constants.js";

/** Cap the index so a heavy buyer's entry stays small. */
const MAX_RECORDS = 50;
/** Peer may hold a Venmo/PayPal payout this long; an estimate, never a guarantee. */
export const PEER_HOLD_MS = 14 * 24 * 60 * 60 * 1000;

const iso = z
  .string()
  .max(40)
  .refine((value) => Number.isFinite(Date.parse(value)));
const SummarySchema = z
  .object({
    operation_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    direction: z.literal("onramp"),
    wallet: z.string().regex(/^0x[0-9a-f]{40}$/),
    rail: z
      .object({
        id: z.string().regex(/^[a-z0-9_-]{1,64}$/),
        label: z.string().min(1).max(64),
      })
      .strict(),
    pay: RampMoneySchema,
    receive: RampMoneySchema,
    quote_expires_at: iso,
    submitted: z.boolean(),
    approved_at: iso.optional(),
    ramp_ref: z.string().regex(RAMP_REF_PATTERN).optional(),
    signal_tx: z
      .string()
      .regex(/^0x[0-9a-f]{64}$/)
      .optional(),
    state: RampLegStateSchema,
    terminal: z.boolean(),
    payout_state: z.enum(["held", "released"]).optional(),
    held_since: iso.optional(),
    failure_code: RampErrorCodeSchema.optional(),
    abandoned: z.boolean().optional(),
    cancelled: z.boolean().optional(),
    move: z
      .object({
        settlement: z.enum(["public", "stealth"]),
        payee: z.enum(["own", "other"]),
        to: z
          .string()
          .regex(/^\d{1,10}:0x[0-9a-fA-F]{40}$/)
          .optional(),
      })
      .strict()
      .optional(),
    created_at: iso,
    updated_at: iso,
  })
  .strict();

export interface RampMove {
  readonly settlement: "public" | "stealth";
  readonly payee: "own" | "other";
  /** The destination as `chainId:token`. */
  readonly to?: string;
}

export interface RampOperationSummary {
  readonly operation_id: string;
  readonly direction: "onramp";
  /** Lowercase public wallet the operation is bound to (its signer and recipient). */
  readonly wallet: string;
  readonly rail: { readonly id: string; readonly label: string };
  readonly pay: RampMoney;
  readonly receive: RampMoney;
  readonly quote_expires_at: string;
  /** True once the wallet boundary was crossed; an unsubmitted flow may be abandoned. */
  readonly submitted: boolean;
  /** When the wallet approval started; bounds the read-only intent lookup on resume. */
  readonly approved_at?: string;
  /**
   * The frame-minted reference its `ramp:started` carried (opaque,
   * non-authorizing), so a resumed view continues that lifecycle instead of
   * announcing another operation.
   */
  readonly ramp_ref?: string;
  /** The public Base transaction that put the intent on-chain: the buyer's receipt. */
  readonly signal_tx?: string;
  readonly state: RampLegState;
  /** The S4 snapshot's derived `terminal`; nothing further can happen. */
  readonly terminal: boolean;
  readonly payout_state?: "held" | "released";
  readonly held_since?: string;
  readonly failure_code?: RampErrorCode;
  readonly abandoned?: boolean;
  /** The buyer cancelled the order here, after its intent was signaled: final, no failure. */
  readonly cancelled?: boolean;
  /**
   * What the buyer last asked to do with the USDC, so a failed quote or a
   * reload never turns a Stealth move into a Public one. Never the recipient.
   */
  readonly move?: RampMove;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Field-by-field projection: nothing outside the allowlist survives. */
export function parseRampSummary(value: unknown): RampOperationSummary | null {
  const parsed = SummarySchema.safeParse(value);
  if (!parsed.success) return null;
  const v = parsed.data;
  const money = (m: RampMoney): RampMoney =>
    m.asset.kind === "fiat"
      ? {
          asset: { kind: "fiat", currency: m.asset.currency, decimals: m.asset.decimals },
          atomic: m.atomic,
        }
      : {
          asset: {
            kind: "crypto",
            chain_id: m.asset.chain_id,
            asset_id: m.asset.asset_id,
            symbol: m.asset.symbol,
            decimals: m.asset.decimals,
          },
          atomic: m.atomic,
        };
  return {
    operation_id: v.operation_id,
    direction: "onramp",
    wallet: v.wallet,
    rail: { id: v.rail.id, label: v.rail.label },
    pay: money(v.pay),
    receive: money(v.receive),
    quote_expires_at: v.quote_expires_at,
    submitted: v.submitted,
    ...(v.approved_at ? { approved_at: v.approved_at } : {}),
    ...(v.ramp_ref ? { ramp_ref: v.ramp_ref } : {}),
    ...(v.signal_tx ? { signal_tx: v.signal_tx } : {}),
    state: v.state,
    terminal: v.terminal,
    ...(v.payout_state ? { payout_state: v.payout_state } : {}),
    ...(v.held_since ? { held_since: v.held_since } : {}),
    ...(v.failure_code ? { failure_code: v.failure_code } : {}),
    ...(v.abandoned ? { abandoned: true } : {}),
    ...(v.cancelled ? { cancelled: true } : {}),
    ...(v.move
      ? {
          move: {
            settlement: v.move.settlement,
            payee: v.move.payee,
            ...(v.move.to ? { to: v.move.to } : {}),
          },
        }
      : {}),
    created_at: v.created_at,
    updated_at: v.updated_at,
  };
}

/** Settled: nothing left to resume. */
export function summaryResolved(summary: RampOperationSummary): boolean {
  return summary.abandoned === true || summary.terminal;
}

/** A submitted operation whose outcome is not final: another transfer must not start. */
export function summaryBlocksNewPurchase(summary: RampOperationSummary): boolean {
  return summary.submitted && !summaryResolved(summary);
}

/** Dismissed here, but submitted and not final: its status can still be checked. */
export function summaryReopenable(summary: RampOperationSummary): boolean {
  return summary.abandoned === true && summary.submitted && !summary.terminal;
}

type Listener = () => void;
const listeners = new Set<Listener>();
/** Operation ids owned by a live in-page runtime; a reload empties this. */
const live = new Set<string>();

export function subscribeRampSummaries(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify(): void {
  for (const l of listeners) l();
}
export function markRampOperationLive(operationId: string, value = true): void {
  if (value) live.add(operationId);
  else live.delete(operationId);
  notify();
}
export function rampOperationLive(operationId: string): boolean {
  return live.has(operationId);
}

function storage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
/**
 * One stored entry: its parsed row, or null when it does not parse (a newer
 * or older version's shape). An unparsed entry is kept exactly as stored and
 * written back untouched: nothing here deletes data it cannot read.
 */
interface Entry {
  raw: unknown;
  row: RampOperationSummary | null;
}

/** The stored entries, or null when the index itself cannot be read. */
function readEntries(): Entry[] | null {
  let raw: string | null | undefined;
  try {
    raw = storage()?.getItem(STORAGE_KEYS.localRamps);
  } catch {
    return null;
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.map((value: unknown) => ({ raw: value, row: parseRampSummary(value) }));
  } catch {
    return null;
  }
}

/**
 * Before the first write over an index that cannot be read, keep a copy of it
 * under a quarantine key, so a write never destroys what a read could not see.
 */
function quarantineUnreadableIndex(): void {
  try {
    const store = storage();
    const raw = store?.getItem(STORAGE_KEYS.localRamps);
    if (store && raw) store.setItem(`${STORAGE_KEYS.localRamps}:quarantine:${Date.now()}`, raw);
  } catch {
    /* Nothing more can be kept. */
  }
}

function writeEntries(entries: Entry[]): boolean {
  try {
    const store = storage();
    if (!store) return false;
    store.setItem(
      STORAGE_KEYS.localRamps,
      JSON.stringify(entries.map((entry) => entry.row ?? entry.raw)),
    );
    return true;
  } catch {
    return false;
  }
}

/** Shown and resumable: rows that parse and were submitted. */
function read(): RampOperationSummary[] {
  return (readEntries() ?? []).flatMap((entry) =>
    entry.row !== null && entry.row.submitted ? [entry.row] : [],
  );
}

/**
 * Keep at most MAX_RECORDS parsed rows, dropping the oldest resolved ones
 * first. An unresolved submitted purchase is never dropped, nor an entry that
 * does not parse.
 */
function capped(entries: Entry[]): Entry[] {
  const parsed = entries.filter((entry) => entry.row !== null);
  let excess = parsed.length - MAX_RECORDS;
  if (excess <= 0) return entries;
  const droppable = parsed
    .filter((entry) => summaryResolved(entry.row!))
    .sort((a, b) => Date.parse(a.row!.created_at) - Date.parse(b.row!.created_at));
  const drop = new Set<Entry>();
  for (const entry of droppable) {
    if (excess <= 0) break;
    drop.add(entry);
    excess--;
  }
  return entries.filter((entry) => !drop.has(entry));
}

/** All summaries, newest first. */
export function listRampSummaries(): RampOperationSummary[] {
  return read().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}
export function getRampSummary(operationId: string): RampOperationSummary | undefined {
  return read().find((row) => row.operation_id === operationId);
}

/**
 * Insert or replace by operation id; malformed input is refused, not stored.
 * A view may hold a copy from before the buyer changed the move, so its `move`
 * is ignored: the stored one stays until `saveRampMove` replaces it.
 * An unsubmitted purchase is never written: it lives in its view's memory
 * only, and storing it as unsubmitted (a reverted setup refusal) removes it.
 */
export function upsertRampSummary(summary: RampOperationSummary): void {
  store(summary, getRampSummary(summary.operation_id)?.move);
}

function store(summary: RampOperationSummary, move: RampMove | undefined): void {
  const clean = parseRampSummary(summary);
  if (!clean) return;
  if (!clean.submitted) {
    removeRampSummary(clean.operation_id);
    return;
  }
  let entries = readEntries();
  if (entries === null) {
    quarantineUnreadableIndex();
    entries = [];
  }
  const others = entries.filter((entry) => entry.row?.operation_id !== clean.operation_id);
  const { move: _viewed, ...facts } = clean;
  const row: RampOperationSummary = move ? { ...facts, move } : facts;
  const next = [{ raw: row, row }, ...others].sort(
    (a, b) =>
      (b.row ? Date.parse(b.row.created_at) : 0) - (a.row ? Date.parse(a.row.created_at) : 0),
  );
  if (writeEntries(capped(next))) notify();
}

/** Keep what the buyer asked to do with the USDC, before its first quote. */
export function saveRampMove(operationId: string, move: RampMove): void {
  const row = getRampSummary(operationId);
  if (row) store(row, move);
}

/** Project a sanitized S4 snapshot onto its summary. `submitted` never reverts. */
export function summaryFromSnapshot(
  summary: RampOperationSummary,
  snapshot: RampSnapshot,
  now = Date.now(),
): RampOperationSummary {
  const peer = snapshot.peer;
  const held = peer.payout_state === "held";
  const { failure_code: _previousFailure, payout_state: _previousPayout, ...rest } = summary;
  return {
    ...rest,
    submitted: summary.submitted || !["quoted", "not_started", "failed"].includes(peer.state),
    state: peer.state,
    terminal: snapshot.terminal,
    ...(peer.payout_state ? { payout_state: peer.payout_state } : {}),
    ...(held && !summary.held_since ? { held_since: new Date(now).toISOString() } : {}),
    ...(peer.failure_code ? { failure_code: peer.failure_code } : {}),
    updated_at: new Date(now).toISOString(),
  };
}

/** Remove the parsed row for one operation; unparsed entries are never touched. */
function removeRampSummary(operationId: string): boolean {
  const entries = readEntries();
  if (entries === null) return false;
  const kept = entries.filter((entry) => entry.row?.operation_id !== operationId);
  if (kept.length === entries.length) return false;
  if (writeEntries(kept)) notify();
  return true;
}

/**
 * Remove rows an earlier version stored for purchases that were never
 * submitted: only rows that parse and say `submitted: false`. Returns their
 * operation ids, so their S4 records can go too (ramp/recovery/purge).
 */
export function purgeUnsubmittedRampSummaries(): string[] {
  const entries = readEntries();
  if (entries === null) return [];
  const purged = entries.filter((entry) => entry.row !== null && !entry.row.submitted);
  if (purged.length === 0) return [];
  if (!writeEntries(entries.filter((entry) => !purged.includes(entry)))) return [];
  notify();
  return purged.map((entry) => entry.row!.operation_id);
}

/**
 * Drop a purchase that never crossed the wallet boundary. Such a purchase is
 * no longer stored, so this only clears one an earlier version left behind;
 * a submitted purchase is never removed here.
 */
export function abandonRampSummary(operationId: string): boolean {
  const entry = readEntries()?.find((e) => e.row?.operation_id === operationId);
  if (!entry?.row || entry.row.submitted) return false;
  return removeRampSummary(operationId);
}

/**
 * The buyer's own way out of a submitted purchase this browser cannot settle
 * (status unknown, or already over): marks it dismissed, so it stops blocking
 * a new purchase. Nothing on-chain or at Peer changes; the row stays for
 * Activity. Returns false when there is no such row.
 */
export function dismissRampSummary(operationId: string): boolean {
  const row = readEntries()?.find((e) => e.row?.operation_id === operationId)?.row;
  if (!row?.submitted) return false;
  upsertRampSummary({ ...row, abandoned: true, updated_at: new Date().toISOString() });
  return true;
}

/**
 * Undo `dismissRampSummary` for a purchase that has not finished, so Buy resumes
 * and checks it. It holds a new purchase back again. Returns false when there is
 * no such row.
 */
export function undismissRampSummary(operationId: string): boolean {
  const row = getRampSummary(operationId);
  if (!row || !summaryReopenable(row)) return false;
  const { abandoned: _dismissed, ...rest } = row;
  upsertRampSummary({ ...rest, updated_at: new Date().toISOString() });
  return true;
}

/** The earliest the held payout may release: an estimate, never a guarantee. */
export function heldReleaseEstimate(summary: RampOperationSummary): Date | undefined {
  if (summary.payout_state !== "held" || !summary.held_since) return undefined;
  return new Date(Date.parse(summary.held_since) + PEER_HOLD_MS);
}
