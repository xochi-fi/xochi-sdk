// @vitest-environment jsdom
/**
 * Nothing about a Peer purchase reaches browser storage before it is
 * submitted: no summary, no Activity row, no S4 operation record. From the
 * submit boundary on, the purchase is stored and a reload recovers it as before.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createBrowserRampOperationStore, type RampOperationStore } from "@xochi/client";
import { BuyOnramp } from "../peer/BuyOnramp.js";
import { buyerHarness } from "../../test/buyerPort.js";
import type { PeerOnrampRuntime } from "../peer/onramp.js";
import { ResumeOnramp } from "./ResumeOnramp.js";
import { deferredRampStore } from "./deferredStore.js";
import { RAMP_OPERATION_PREFIX, purgeNow } from "./purge.js";
import { STORAGE_KEYS } from "../../constants.js";
import { getRampSummary, listRampSummaries, markRampOperationLive } from "./summaries.js";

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
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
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

  expect(purgeNow()).toBe(3);
  expect(
    Object.keys(window.localStorage)
      .filter((key) => key.startsWith(RAMP_OPERATION_PREFIX))
      .sort(),
  ).toEqual([RAMP_OPERATION_PREFIX + "op_deposit", RAMP_OPERATION_PREFIX + "op_sent"]);
  expect(listRampSummaries().map((r) => r.operation_id)).toEqual(["op_sent"]);
  const offramps = JSON.parse(
    window.localStorage.getItem(`${STORAGE_KEYS.localOfframpsPrefix}${ACCOUNT}`)!,
  ) as { id: string }[];
  expect(offramps.map((r) => r.id)).toEqual(["op_deposit"]);
});
