import {
  mintRampRef,
  RAMP_RECOVERY_CODES,
  RAMP_REF_PATTERN,
  type HostConnection,
  type RampDirection,
  type RampLegName,
  type RampLegState,
} from "@xochi/widget-lib";
import type { RampSnapshot } from "@xochi/client";
import { hostBridge } from "./hostBridge.js";
import { diagCode, reportDiag } from "./diagnostics.js";

export interface RampEmitter {
  readonly rampRef: string;
  status(peer: RampLegState, xochi?: RampLegState): void;
  recoveryRequired(leg: RampLegName, code: string): void;
  terminal(peer: RampLegState, xochi?: RampLegState): void;
  /**
   * The user left an operation before anything was submitted (a new amount or
   * quote, a closed view, New cash-out, a wallet change): `ramp:terminal` with
   * `peer: "failed"` so the host's notice ends, and no failure report.
   */
  abandoned(): void;
  /**
   * The user cancelled the order (Buy's "Cancel order"): `ramp:terminal` with
   * `outcome: "cancelled"`, and no failure report. Their choice, not a failure.
   */
  cancelled(): void;
}

/**
 * The event methods for one reference. A host hears each fact once: a status
 * equal to the last one is dropped, a recovery code repeats only after its leg
 * changes state, and nothing follows `ramp:terminal`.
 */
/**
 * Coded reports already sent this page, by reference and code: a resumed
 * purchase remounted (or re-read after a reload of its view) is the same
 * failure, not a new one.
 */
const reportedDiag = new Set<string>();
function reportOnce(
  rampRef: string,
  flow: "buy" | "cashout",
  code: string,
  bridge: Pick<HostConnection, "emit"> | null,
): void {
  const key = `${rampRef}:${code}`;
  if (reportedDiag.has(key)) return;
  reportedDiag.add(key);
  reportDiag({ flow, stage: "pay", code: diagCode(code) }, bridge);
}

function emitterFor(
  rampRef: string,
  bridge: Pick<HostConnection, "emit"> | null,
  direction: RampDirection | undefined,
): Omit<RampEmitter, "rampRef"> {
  const flow = direction === undefined ? undefined : direction === "onramp" ? "buy" : "cashout";
  let lastStatus: string | undefined;
  const lastRecovery = new Map<RampLegName, string>();
  let done = false;
  return {
    status(peer, xochi) {
      const key = `${peer}/${xochi ?? ""}`;
      if (done || key === lastStatus) return;
      if (lastStatus !== undefined) {
        const [prevPeer, prevXochi] = lastStatus.split("/");
        if (prevPeer !== peer) lastRecovery.delete("peer");
        if (prevXochi !== (xochi ?? "")) lastRecovery.delete("xochi");
      }
      lastStatus = key;
      bridge?.emit({
        name: "ramp:status",
        rampRef,
        peer,
        ...(xochi === undefined ? {} : { xochi }),
      });
    },
    recoveryRequired(leg, code) {
      if (done || lastRecovery.get(leg) === code) return;
      lastRecovery.set(leg, code);
      bridge?.emit({ name: "ramp:recovery-required", rampRef, leg, code });
      if (flow) reportOnce(rampRef, flow, code, bridge);
    },
    terminal(peer, xochi) {
      if (done) return;
      done = true;
      if (flow && peer === "failed") reportOnce(rampRef, flow, "provider_error", bridge);
      bridge?.emit({
        name: "ramp:terminal",
        rampRef,
        peer,
        ...(xochi === undefined ? {} : { xochi }),
      });
    },
    abandoned() {
      if (done) return;
      done = true;
      bridge?.emit({ name: "ramp:terminal", rampRef, peer: "failed" });
    },
    cancelled() {
      if (done) return;
      done = true;
      bridge?.emit({ name: "ramp:terminal", rampRef, peer: "failed", outcome: "cancelled" });
    },
  };
}

/** One Peer operation's public lifecycle. Address and stealth sends must not use this helper. */
export function createRampEmitter(
  direction: RampDirection,
  bridge: Pick<HostConnection, "emit"> | null = hostBridge,
): RampEmitter {
  const rampRef = mintRampRef();
  bridge?.emit({ name: "ramp:started", rampRef, direction });
  return { rampRef, ...emitterFor(rampRef, bridge, direction) };
}

/**
 * Continue an operation's lifecycle after a reload or remount, under the
 * reference its `ramp:started` already carried. Never emits `ramp:started`
 * again and never mints a reference: without a stored one (a summary written
 * before references were kept, or a malformed value) it returns null and the
 * resumed view emits nothing rather than announce a second operation.
 */
export function resumeRampEmitter(
  rampRef: string | undefined,
  bridge: Pick<HostConnection, "emit"> | null = hostBridge,
  /** The operation's direction, for its coded failure reports; none without it. */
  direction?: RampDirection,
): RampEmitter | null {
  if (rampRef === undefined || !RAMP_REF_PATTERN.test(rampRef)) return null;
  return { rampRef, ...emitterFor(rampRef, bridge, direction) };
}

/** A failure code the bridge carries; anything else is reported as `internal`. */
function recoveryCode(code: string | undefined): string {
  return (RAMP_RECOVERY_CODES as readonly string[]).includes(code ?? "") ? code! : "internal";
}

/**
 * Whether a snapshot ends the operation for the host: S4's terminal, or a
 * Peer leg that failed with nothing to recover (a refusal before any funds
 * moved), which a provider snapshot may not mark terminal itself.
 */
export function rampEnded(next: RampSnapshot): boolean {
  return next.terminal || (next.peer.state === "failed" && !next.peer.recoverable);
}

type RecoveryReason = [leg: RampLegName, code: string];

export function rampRecoveryReasons({ peer, xochi }: RampSnapshot): RecoveryReason[] {
  const reasons: RecoveryReason[] = [];
  if (peer.state === "in_doubt") reasons.push(["peer", "peer_in_doubt"]);
  if (peer.state === "failed" && peer.recoverable)
    reasons.push(["peer", recoveryCode(peer.failure_code)]);
  if (xochi?.state === "in_doubt") reasons.push(["xochi", "xochi_in_doubt"]);
  if (xochi?.state === "failed") reasons.push(["xochi", xochi.failure_code ?? "route_failed"]);
  return reasons;
}

export type ObserveRamp = (direction: RampDirection, id: string, reasons: RecoveryReason[]) => void;

/**
 * Tell the host what one snapshot says, through an emitter's deduplication. A
 * failed Peer leg that is recoverable (USDC still in a deposit, a reverted
 * step that offers `recover_peer`, a purchase failed after its intent was
 * signaled) raises `ramp:recovery-required`; one that is not ends the operation.
 */
export function emitSnapshot(
  emitter: RampEmitter | null | undefined,
  next: RampSnapshot,
  /** The user cancelled this order: it ends as cancelled, never as a failure. */
  cancelled = false,
  observe?: ObserveRamp,
): void {
  const reasons = rampRecoveryReasons(next);
  // A resumed purchase can lack a reference, or offer a move after Peer closed
  // its emitter. Processing and final outcomes replace any earlier reasons.
  observe?.(next.direction, next.operation_id, rampEnded(next) || cancelled ? [] : reasons);
  if (!emitter) return;
  if (cancelled && rampEnded(next)) {
    emitter.status(next.peer.state, next.xochi?.state);
    emitter.cancelled();
    return;
  }
  emitter.status(next.peer.state, next.xochi?.state);
  for (const [leg, code] of reasons) emitter.recoveryRequired(leg, code);
  if (rampEnded(next)) emitter.terminal(next.peer.state, next.xochi?.state);
}
