import { describe, expect, it } from "vitest";
import { RAMP_REF_PATTERN, type XochiWidgetEvent } from "@xochi/widget-lib";
import type { RampSnapshot } from "@xochi/client";
import {
  createRampEmitter,
  emitSnapshot,
  resumeRampEmitter,
  rampRecoveryReasons,
  type ObserveRamp,
} from "./rampLifecycle.js";

it("mints one reference per Peer lifecycle and emits only public fields", () => {
  const events: XochiWidgetEvent[] = [];
  const bridge = {
    emit: (event: XochiWidgetEvent) => {
      events.push(event);
    },
  };
  const emitter = createRampEmitter("offramp", bridge);
  emitter.status("in_doubt", "not_started");
  emitter.recoveryRequired("peer", "peer_in_doubt");
  emitter.terminal("refunded");
  const { rampRef } = emitter;
  expect(rampRef).toMatch(RAMP_REF_PATTERN);
  expect(events.filter((e) => e.name !== "diag:failure")).toEqual([
    { name: "ramp:started", rampRef, direction: "offramp" },
    { name: "ramp:status", rampRef, peer: "in_doubt", xochi: "not_started" },
    { name: "ramp:recovery-required", rampRef, leg: "peer", code: "peer_in_doubt" },
    { name: "ramp:terminal", rampRef, peer: "refunded" },
  ]);
  // The coded report carries the code only: no reference, leg or amount.
  expect(events.filter((e) => e.name === "diag:failure")).toEqual([
    { name: "diag:failure", kind: "failure", flow: "cashout", stage: "pay", code: "peer_in_doubt" },
  ]);
  expect(createRampEmitter("onramp", null).rampRef).not.toBe(rampRef);
});

it("tells the host each fact once and nothing after terminal", () => {
  const events: XochiWidgetEvent[] = [];
  const emitter = createRampEmitter("onramp", { emit: (event) => void events.push(event) });
  const { rampRef } = emitter;
  emitter.status("in_doubt");
  emitter.status("in_doubt");
  emitter.recoveryRequired("peer", "peer_in_doubt");
  emitter.recoveryRequired("peer", "peer_in_doubt");
  emitter.status("action_required");
  emitter.status("in_doubt");
  // The leg left and re-entered doubt: that is a new fact.
  emitter.recoveryRequired("peer", "peer_in_doubt");
  emitter.terminal("completed");
  emitter.terminal("completed");
  emitter.status("completed");
  emitter.recoveryRequired("xochi", "xochi_in_doubt");
  // One coded report per operation and code per page: re-entering doubt is
  // the same failure for analytics, though the host hears the fact again.
  expect(events.filter((e) => e.name === "diag:failure")).toHaveLength(1);
  expect(events.filter((e) => e.name !== "diag:failure")).toEqual([
    { name: "ramp:started", rampRef, direction: "onramp" },
    { name: "ramp:status", rampRef, peer: "in_doubt" },
    { name: "ramp:recovery-required", rampRef, leg: "peer", code: "peer_in_doubt" },
    { name: "ramp:status", rampRef, peer: "action_required" },
    { name: "ramp:status", rampRef, peer: "in_doubt" },
    { name: "ramp:recovery-required", rampRef, leg: "peer", code: "peer_in_doubt" },
    { name: "ramp:terminal", rampRef, peer: "completed" },
  ]);
});

it("resumes under the stored reference without a second ramp:started", () => {
  const events: XochiWidgetEvent[] = [];
  const bridge = { emit: (event: XochiWidgetEvent) => void events.push(event) };
  const original = createRampEmitter("offramp", bridge);
  const resumed = resumeRampEmitter(original.rampRef, bridge)!;
  expect(resumed.rampRef).toBe(original.rampRef);
  resumed.status("action_required");
  resumed.terminal("completed");
  expect(events.filter((e) => e.name === "ramp:started")).toHaveLength(1);
  expect(events.every((e) => "rampRef" in e && e.rampRef === original.rampRef)).toBe(true);
  // No stored reference, or a malformed one: emit nothing rather than mint one.
  expect(resumeRampEmitter(undefined, bridge)).toBeNull();
  expect(resumeRampEmitter("ramp_not-hex", bridge)).toBeNull();
  expect(resumeRampEmitter(`tr_${"0".repeat(32)}`, bridge)).toBeNull();
});

it("reports a failed Peer leg once at terminal, and nothing for a resume without a direction", () => {
  const events: XochiWidgetEvent[] = [];
  const bridge = { emit: (event: XochiWidgetEvent) => void events.push(event) };
  createRampEmitter("onramp", bridge).terminal("failed");
  expect(events.filter((e) => e.name === "diag:failure")).toEqual([
    { name: "diag:failure", kind: "failure", flow: "buy", stage: "pay", code: "provider_error" },
  ]);
  events.length = 0;
  const resumed = resumeRampEmitter(`ramp_${"a".repeat(32)}`, bridge)!;
  resumed.recoveryRequired("peer", "peer_in_doubt");
  expect(events.some((e) => e.name === "diag:failure")).toBe(false);
});

it("reports a resumed operation's recovery code once per page, across remounts", () => {
  const events: XochiWidgetEvent[] = [];
  const bridge = { emit: (event: XochiWidgetEvent) => void events.push(event) };
  const ref = `ramp_${"d".repeat(32)}`;
  resumeRampEmitter(ref, bridge, "onramp")!.recoveryRequired("peer", "peer_in_doubt");
  resumeRampEmitter(ref, bridge, "onramp")!.recoveryRequired("peer", "peer_in_doubt");
  expect(events.filter((e) => e.name === "diag:failure")).toHaveLength(1);
  expect(events.filter((e) => e.name === "ramp:recovery-required")).toHaveLength(2);
});

describe("emitSnapshot: recoverable failures need recovery, refusals end", () => {
  const snap = (peer: RampSnapshot["peer"], terminal = false): RampSnapshot => ({
    contract_version: "ramp/1",
    kind: "snapshot",
    operation_id: "op",
    revision: "1",
    direction: "offramp",
    leg_order: ["peer"],
    peer,
    allowed_actions: [],
    updated_at: new Date(0).toISOString(),
    terminal,
  });
  const run = (next: RampSnapshot) => {
    const events: XochiWidgetEvent[] = [];
    const emitter = createRampEmitter("offramp", { emit: (event) => void events.push(event) });
    emitSnapshot(emitter, next);
    return events.filter((e) => e.name.startsWith("ramp:") && e.name !== "ramp:started");
  };

  it("shares both leg reasons but ends the mark in the same update as terminal", () => {
    const next = snap({ name: "peer", state: "failed", recoverable: true });
    const both = {
      ...next,
      xochi: { name: "xochi", state: "in_doubt", recoverable: true },
    } as const;
    expect(rampRecoveryReasons(both)).toEqual([
      ["peer", "internal"],
      ["xochi", "xochi_in_doubt"],
    ]);
    const changes: Parameters<ObserveRamp>[2][] = [];
    const observe: ObserveRamp = (_, __, reasons) => changes.push(reasons);
    for (const state of ["in_doubt", "processing"] as const) {
      const current = snap({ name: "peer", state, recoverable: false });
      emitSnapshot(resumeRampEmitter(undefined), current, false, observe);
    }
    const finished = snap({ name: "peer", state: "completed", recoverable: false }, true);
    const failed = {
      ...finished,
      xochi: { name: "xochi", state: "failed", recoverable: false },
    } as const;
    emitSnapshot(null, failed, false, observe);
    expect(changes).toEqual([[["peer", "peer_in_doubt"]], [], []]);
    expect(run(failed).map((e) => e.name)).toEqual([
      "ramp:status",
      "ramp:recovery-required",
      "ramp:terminal",
    ]);
  });

  it("marks a late move even after the host emitter finished the Buy", () => {
    const events: XochiWidgetEvent[] = [];
    const emitter = createRampEmitter("onramp", { emit: (e) => void events.push(e) });
    const done = {
      ...snap({ name: "peer", state: "completed", recoverable: false }, true),
      direction: "onramp",
    } as const;
    emitSnapshot(emitter, done);
    const before = events.slice();
    const seen: Parameters<ObserveRamp>[] = [];
    emitSnapshot(
      emitter,
      {
        ...done,
        terminal: false,
        leg_order: ["peer", "xochi"],
        xochi: { name: "xochi", state: "failed", recoverable: true },
      },
      false,
      (...args) => seen.push(args),
    );
    expect(seen).toEqual([["onramp", "op", [["xochi", "route_failed"]]]]);
    expect(events).toEqual(before);
  });

  it("raises recovery-required for a failed leg with USDC still at stake", () => {
    // A reverted withdrawal: the deposit still holds USDC and recover_peer is offered.
    const events = run(
      snap({ name: "peer", state: "failed", recoverable: true, failure_code: "provider_declined" }),
    );
    expect(events.map((e) => e.name)).toEqual(["ramp:status", "ramp:recovery-required"]);
    expect(events[1]).toMatchObject({ leg: "peer", code: "provider_declined" });
  });

  it("ends the operation for a refusal before any deposit, even when the snapshot is not terminal", () => {
    for (const failure_code of [
      "quote_expired",
      "quote_changed",
      "capability_unavailable",
      "provider_declined",
    ] as const) {
      const events = run(snap({ name: "peer", state: "failed", recoverable: false, failure_code }));
      expect(events.map((e) => e.name)).toEqual(["ramp:status", "ramp:terminal"]);
      expect(events[1]).toMatchObject({ peer: "failed" });
    }
  });

  it("names an unknown failure internal on the bridge", () => {
    const events = run(snap({ name: "peer", state: "failed", recoverable: true }));
    expect(events[1]).toMatchObject({ name: "ramp:recovery-required", code: "internal" });
  });
});

it("ends an abandoned operation for the host without a failure report", () => {
  const events: XochiWidgetEvent[] = [];
  const emitter = createRampEmitter("onramp", { emit: (event) => void events.push(event) });
  emitter.abandoned();
  emitter.abandoned();
  emitter.terminal("failed");
  expect(events.filter((e) => e.name === "diag:failure")).toEqual([]);
  expect(events.filter((e) => e.name === "ramp:terminal")).toEqual([
    { name: "ramp:terminal", rampRef: emitter.rampRef, peer: "failed" },
  ]);
});
