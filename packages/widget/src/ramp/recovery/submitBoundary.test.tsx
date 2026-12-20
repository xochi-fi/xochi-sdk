// @vitest-environment jsdom
/**
 * Nothing about a Peer purchase reaches browser storage before it is
 * submitted: no summary, no Activity row, no S4 operation record. From the
 * submit boundary on, the purchase is stored and a reload recovers it as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createBrowserRampOperationStore,
  type RampDirection,
  type RampOperationStore,
} from "@xochi/client";
import type { XochiWidgetEvent } from "@xochi/widget-lib";
import { createRampEmitter } from "../../lib/rampLifecycle.js";
import { BuyOnramp } from "../peer/BuyOnramp.js";
import { buyerHarness } from "../../test/buyerPort.js";
import type { PeerOnrampRuntime } from "../peer/onramp.js";
import { ResumeOnramp } from "./ResumeOnramp.js";
import { deferredRampStore } from "./deferredStore.js";
import { RAMP_OPERATION_PREFIX, purgeNow } from "./purge.js";
import { STORAGE_KEYS } from "../../constants.js";
import {
  getRampSummary,
  listRampSummaries,
  markRampOperationLive,
  upsertRampSummary,
} from "./summaries.js";
import { listLocalOfframps, upsertLocalOfframp } from "../offramp/localOfframps.js";

const ACCOUNT = "0x1111111111111111111111111111111111111111";
const runtimes: PeerOnrampRuntime[] = [];

/** The real S4 browser store over jsdom localStorage, with a lock that runs callbacks alone. */
function backing(): RampOperationStore {
  let queue = Promise.resolve();
  const locks = {
    request: (_name: string, callback: () => unknown) => {
      const run = queue.then(callback);
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  } as unknown as Pick<LockManager, "request">;
  return createBrowserRampOperationStore({ storage: window.localStorage, locks });
}
const rampKeys = () =>
  Object.keys(window.localStorage).filter(
    (key) => key.startsWith(RAMP_OPERATION_PREFIX) || key === STORAGE_KEYS.localRamps,
  );

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const runtime of runtimes.splice(0)) runtime.dispose();
});

it("stores nothing for a reviewed quote, then stores and recovers the submitted purchase", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const durable = backing();
  render(
    <BuyOnramp
      intent={h.intent}
      offer={h.offer}
      runtime={h.runtime}
      store={deferredRampStore(durable)}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  fireEvent.click(await screen.findByRole("checkbox"));
  // Reviewed and accepted, not submitted: nothing on disk.
  expect(rampKeys()).toEqual([]);
  expect(listRampSummaries()).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  // The payment step names the exact amount, every provider decimal.
  expect(screen.getByText(/^Pay exactly 25\.996971 USD to /)).toBeTruthy();
  const [row] = listRampSummaries();
  expect(row).toMatchObject({ submitted: true, state: "action_required" });
  expect(rampKeys()).toContain(RAMP_OPERATION_PREFIX + encodeURIComponent(row.operation_id));

  // A reload: a fresh page, a fresh deferred store over the same browser storage.
  cleanup();
  markRampOperationLive(row.operation_id, false);
  const runtime = h.createRuntime(ACCOUNT);
  runtimes.push(runtime);
  render(
    <ResumeOnramp
      summary={getRampSummary(row.operation_id)!}
      connected={ACCOUNT}
      runtime={runtime}
      store={deferredRampStore(backing())}
    />,
  );
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  expect(screen.queryByRole("button", { name: /signal Peer purchase/ })).toBeNull();
  expect(screen.getByText(/^Pay exactly 25\.996971 USD to /)).toBeTruthy();
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
});

it("reports nothing sent when the quote expires during the final approval storage read", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  vi.spyOn(Date, "now").mockImplementation(() => h.clock.now);
  const approve = vi.spyOn(h.runtime.provider, "approve");
  const durable = backing();
  const get = durable.get.bind(durable);
  let expiredDuringRead = false;
  const store = deferredRampStore({
    ...durable,
    async get(id) {
      const record = await get(id);
      if (!expiredDuringRead && record?.snapshot.peer.state === "in_doubt") {
        expiredDuringRead = true;
        h.clock.now = Date.parse(h.preview.expires_at);
      }
      return record;
    },
  });
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} store={store} />);
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));

  await screen.findByText("Not started. Nothing sent.");
  expect(expiredDuringRead).toBe(true);
  expect(approve).toHaveBeenCalledOnce();
  expect((await get(h.preview.operation_id))?.snapshot).toMatchObject({
    peer: { state: "failed", failure_code: "quote_expired", recoverable: false },
    terminal: true,
  });
  expect(listRampSummaries()).toEqual([]);
  expect(screen.queryByRole("button", { name: "Capture payment in Peer" })).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
  expect(h.extension.opens).toBe(0);
});

it("releases the Buy summary if storage fails before approval starts", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const approve = vi.spyOn(h.runtime.provider, "approve");
  const store = deferredRampStore({
    ...backing(),
    async transact() {
      throw new Error("storage unavailable");
    },
  });
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} store={store} />);
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));

  await screen.findByText("Checkout could not start. Nothing sent. Try again.");
  expect(approve).not.toHaveBeenCalled();
  expect(listRampSummaries()).toEqual([]);
  expect(screen.getByRole("button", { name: "New quote" })).toBeTruthy();
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
});

it("ends an unsubmitted Buy for the host: checkout could not start, then a retry", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const events: XochiWidgetEvent[] = [];
  const makeEmitter = (direction: RampDirection) =>
    createRampEmitter(direction, { emit: (event) => void events.push(event) });
  const store = deferredRampStore({
    ...backing(),
    async transact() {
      throw new Error("storage unavailable");
    },
  });
  render(
    <BuyOnramp
      intent={h.intent}
      offer={h.offer}
      runtime={h.runtime}
      store={store}
      makeEmitter={makeEmitter}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));
  await screen.findByText("Checkout could not start. Nothing sent. Try again.");
  const lifecycle = () => events.filter((e) => e.name.startsWith("ramp:"));
  const [started] = lifecycle();
  // Nothing was sent: the host hears the purchase end, so its progress notice clears.
  expect(lifecycle()).toEqual([
    { name: "ramp:started", rampRef: expect.any(String), direction: "onramp" },
    { name: "ramp:terminal", rampRef: (started as { rampRef: string }).rampRef, peer: "failed" },
  ]);

  // The retry is a new operation that ends the same way; nothing asks for recovery.
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));
  await waitFor(() => expect(lifecycle()).toHaveLength(4));
  expect(lifecycle().map((e) => e.name)).toEqual([
    "ramp:started",
    "ramp:terminal",
    "ramp:started",
    "ramp:terminal",
  ]);
  expect(events.some((e) => e.name === "ramp:recovery-required")).toBe(false);
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
});

it("ends a Buy whose approval returns unsubmitted (quoted) for the host", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  // Peer's checkout refuses before anything is signaled: the leg comes back quoted.
  vi.spyOn(h.runtime.provider, "approve").mockImplementation((preview) =>
    h.runtime.provider.status(preview.operation_id),
  );
  const events: XochiWidgetEvent[] = [];
  const makeEmitter = (direction: RampDirection) =>
    createRampEmitter(direction, { emit: (event) => void events.push(event) });
  render(
    <BuyOnramp
      intent={h.intent}
      offer={h.offer}
      runtime={h.runtime}
      store={deferredRampStore(backing())}
      makeEmitter={makeEmitter}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));
  await screen.findByText("Checkout could not start. Nothing sent. Try again.");
  await waitFor(() =>
    expect(events.filter((e) => e.name === "ramp:terminal")).toMatchObject([{ peer: "failed" }]),
  );
  expect(events.some((e) => e.name === "ramp:recovery-required")).toBe(false);
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
});

it("drops a quote that is never submitted when its view closes", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  render(
    <BuyOnramp
      intent={h.intent}
      offer={h.offer}
      runtime={h.runtime}
      store={deferredRampStore(backing())}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  await screen.findByRole("checkbox");
  cleanup();
  expect(rampKeys()).toEqual([]);
  expect(listRampSummaries()).toEqual([]);
});

it("purges operation records an earlier version stored for unsubmitted orders", () => {
  const submitted = {
    operation_id: "op_sent",
    direction: "onramp",
    wallet: ACCOUNT,
    rail: { id: "wise", label: "Wise" },
    pay: { asset: { kind: "fiat", currency: "USD", decimals: 6 }, atomic: "1" },
    receive: {
      asset: {
        kind: "crypto",
        chain_id: "eip155:8453",
        asset_id: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        symbol: "USDC",
        decimals: 6,
      },
      atomic: "1",
    },
    quote_expires_at: new Date().toISOString(),
    submitted: true,
    state: "in_doubt",
    terminal: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  window.localStorage.setItem(
    STORAGE_KEYS.localRamps,
    JSON.stringify([submitted, { ...submitted, operation_id: "op_quote", submitted: false }]),
  );
  window.localStorage.setItem(
    `${STORAGE_KEYS.localOfframpsPrefix}${ACCOUNT}`,
    JSON.stringify([
      {
        id: "op_deposit",
        type: "offramp",
        timestamp: 2,
        stage: "deposit",
        status: "in_doubt",
        data: { rail: "wise", currency: "USD", amount: "1" },
      },
      {
        id: "op_estimate",
        type: "offramp",
        timestamp: 1,
        stage: "before_deposit",
        status: "not_started",
        data: { rail: "wise", currency: "USD", amount: "1" },
      },
    ]),
  );
  for (const id of ["op_sent", "op_quote", "op_deposit", "op_estimate", "op_orphan"])
    window.localStorage.setItem(RAMP_OPERATION_PREFIX + id, "{}");

  expect(purgeNow()).toBe(2);
  // Only records a row proves unsubmitted go; an orphan record is left alone.
  expect(
    Object.keys(window.localStorage)
      .filter((key) => key.startsWith(RAMP_OPERATION_PREFIX))
      .sort(),
  ).toEqual(["op_deposit", "op_orphan", "op_sent"].map((id) => RAMP_OPERATION_PREFIX + id));
  expect(listRampSummaries().map((r) => r.operation_id)).toEqual(["op_sent"]);
  const offramps = JSON.parse(
    window.localStorage.getItem(`${STORAGE_KEYS.localOfframpsPrefix}${ACCOUNT}`)!,
  ) as { id: string }[];
  expect(offramps.map((r) => r.id)).toEqual(["op_deposit"]);
});

describe("never loses a submitted order", () => {
  const submittedRow = (id: string, created: number, extra: Record<string, unknown> = {}) => ({
    operation_id: id,
    direction: "onramp",
    wallet: ACCOUNT,
    rail: { id: "wise", label: "Wise" },
    pay: { asset: { kind: "fiat", currency: "USD", decimals: 6 }, atomic: "1" },
    receive: {
      asset: {
        kind: "crypto",
        chain_id: "eip155:8453",
        asset_id: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        symbol: "USDC",
        decimals: 6,
      },
      atomic: "1",
    },
    quote_expires_at: new Date(created).toISOString(),
    submitted: true,
    state: "in_doubt",
    terminal: false,
    created_at: new Date(created).toISOString(),
    updated_at: new Date(created).toISOString(),
    ...extra,
  });

  it("leaves a corrupt index and every record alone, and quarantines it before a write", () => {
    window.localStorage.setItem(STORAGE_KEYS.localRamps, "{not json");
    window.localStorage.setItem(RAMP_OPERATION_PREFIX + "op_sent", "{}");
    expect(purgeNow()).toBe(0);
    expect(window.localStorage.getItem(STORAGE_KEYS.localRamps)).toBe("{not json");
    expect(window.localStorage.getItem(RAMP_OPERATION_PREFIX + "op_sent")).toBe("{}");
    upsertRampSummary(submittedRow("op_new", 1) as never);
    const quarantined = Object.keys(window.localStorage).filter((key) =>
      key.startsWith(`${STORAGE_KEYS.localRamps}:quarantine:`),
    );
    expect(quarantined).toHaveLength(1);
    expect(window.localStorage.getItem(quarantined[0])).toBe("{not json");
    expect(getRampSummary("op_new")?.submitted).toBe(true);
  });

  it("keeps a row it cannot parse (another version's shape) and its record, through writes", () => {
    const future = submittedRow("op_future", 2, { state: "a_state_from_a_newer_widget" });
    window.localStorage.setItem(STORAGE_KEYS.localRamps, JSON.stringify([future]));
    window.localStorage.setItem(RAMP_OPERATION_PREFIX + "op_future", "{}");
    expect(purgeNow()).toBe(0);
    upsertRampSummary(submittedRow("op_new", 3) as never);
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEYS.localRamps)!) as unknown[];
    expect(stored).toContainEqual(future);
    expect(window.localStorage.getItem(RAMP_OPERATION_PREFIX + "op_future")).toBe("{}");
  });

  it("drops only resolved rows at the 50-row cap, never an unresolved submitted one", () => {
    const resolved = Array.from({ length: 50 }, (_, i) =>
      submittedRow(`op_done_${i}`, 100 + i, { terminal: true, state: "completed" }),
    );
    const open = submittedRow("op_open_oldest", 1);
    window.localStorage.setItem(STORAGE_KEYS.localRamps, JSON.stringify([open, ...resolved]));
    upsertRampSummary(submittedRow("op_newest", 1_000) as never);
    const ids = listRampSummaries().map((r) => r.operation_id);
    expect(ids).toHaveLength(50);
    expect(ids).toContain("op_open_oldest");
    expect(ids).toContain("op_newest");
    expect(ids).not.toContain("op_done_0");
    expect(ids).not.toContain("op_done_1");
  });

  it("keeps a cash-out it cannot parse, and an in-doubt one past the cap", () => {
    const key = `${STORAGE_KEYS.localOfframpsPrefix}${ACCOUNT}`;
    const odd = { id: "op_odd", type: "offramp", stage: "a-new-stage", data: {} };
    const row = (id: string, timestamp: number, status: string) => ({
      id,
      type: "offramp",
      timestamp,
      stage: "deposit",
      status,
      data: { rail: "wise", currency: "USD", amount: "1" },
    });
    const finished = Array.from({ length: 50 }, (_, i) => row(`op_f${i}`, 100 + i, "delivered"));
    window.localStorage.setItem(
      key,
      JSON.stringify([odd, row("op_escrow", 1, "in_doubt"), ...finished]),
    );
    expect(purgeNow()).toBe(0);
    upsertLocalOfframp(ACCOUNT, row("op_new", 1_000, "open") as never);
    const stored = JSON.parse(window.localStorage.getItem(key)!) as { id: string }[];
    expect(stored).toContainEqual(odd);
    const ids = listLocalOfframps(ACCOUNT).map((r) => r.id);
    expect(ids).toContain("op_escrow");
    expect(ids).toContain("op_new");
    expect(ids).toHaveLength(50);
  });
});
