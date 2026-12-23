// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createBrowserRampOperationStore, type RampOperationStore } from "@xochi/client";
import { BuyOnramp } from "../peer/BuyOnramp.js";
import { formatRampDay } from "../availability/model.js";
import { buyerHarness } from "../../test/buyerPort.js";
import type { PeerOnrampRuntime } from "../peer/onramp.js";
import { STATUS_CHECK_MS } from "../peer/OnrampSteps.js";
import { ResumeOnramp } from "./ResumeOnramp.js";
import {
  getRampSummary,
  listRampSummaries,
  summaryBlocksNewPurchase,
  markRampOperationLive,
  PEER_HOLD_MS,
  upsertRampSummary,
  type RampOperationSummary,
} from "./summaries.js";
import { RampActivityList } from "../../components/RampActivityList.js";

const ACCOUNT = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const runtimes: PeerOnrampRuntime[] = [];
/** Real S4 browser store over jsdom localStorage; this lock runs each callback alone. */
function browserStore(): RampOperationStore {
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
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  for (const runtime of runtimes.splice(0)) runtime.dispose();
});

async function approved(h: Awaited<ReturnType<typeof buyerHarness>>, store: RampOperationStore) {
  runtimes.push(h.runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} store={store} />);
  await screen.findByRole("button", { name: "Hold to buy" });
  fireEvent.click(screen.getByRole("button", { name: "Hold to buy" }));
}
/** Simulate a reload: the page and its in-memory provider are gone; storage remains. */
function reload(h: Awaited<ReturnType<typeof buyerHarness>>, store: RampOperationStore) {
  cleanup();
  const id = listRampSummaries()[0].operation_id;
  markRampOperationLive(id, false);
  const runtime = h.createRuntime(ACCOUNT);
  runtimes.push(runtime);
  render(
    <ResumeOnramp
      summary={getRampSummary(id)!}
      connected={ACCOUNT}
      runtime={runtime}
      store={store}
    />,
  );
  return id;
}
/** Nothing that can retrieve or prove the flow may reach browser storage. */
function expectNoSecretsStored(h: Awaited<ReturnType<typeof buyerHarness>>) {
  const dump = Object.keys(window.localStorage)
    .map((key) => `${key}=${window.localStorage.getItem(key)}`)
    .join("\n");
  expect(dump.length).toBeGreaterThan(0);
  for (const secret of [h.privateRecipient, h.privateMaterial, h.privateHash])
    expect(dump).not.toContain(secret);
  expect(dump).not.toMatch(
    /intent_?hash|payment_?recipient|session|proof|offchain|bearer|https?:/i,
  );
}

it("resumes after intent signaling without a second intent", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  await approved(h, store);
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  expect(getRampSummary(listRampSummaries()[0].operation_id)).toMatchObject({
    submitted: true,
    state: "action_required",
  });

  reload(h, store);
  const open = await screen.findByRole("button", {
    name: "Capture payment in Peer",
  });
  expect(screen.getByText(/Paid already\? Don’t pay again\. Capture it in Peer\./)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /signal Peer purchase/ })).toBeNull();
  expect(h.lookups[0]).toMatchObject({ wallet: ACCOUNT, rail: "wise", currency: "USD" });
  await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Pay exactly/));

  fireEvent.click(open);
  h.setPayout("released");
  await act(async () => h.extension.deliver(h.goodCapture()));
  // Confirming the captured payment on Base follows on its own.
  await screen.findByText(/USDC bought/);
  expect(h.counts()).toEqual({ signals: 1, fulfills: 1 });
  expectNoSecretsStored(h);
});

it("resumes after payment capture by re-capturing, never paying or signaling again", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  await approved(h, store);
  const abandon = h.holdFulfill();
  fireEvent.click(await screen.findByRole("button", { name: "Capture payment in Peer" }));
  await act(async () => h.extension.deliver(h.goodCapture()));
  // Confirming on Base starts on its own; the page reloads before the wallet answers.
  await vi.waitFor(() => expect(h.fulfillStarts()).toBe(1));
  expect(h.counts().fulfills).toBe(0);
  await act(async () => abandon());

  // The captured proof lived only in provider memory; the reload drops it.
  reload(h, store);
  const reopen = await screen.findByRole("button", {
    name: "Capture payment in Peer",
  });
  expect(screen.getByText(/Paid already\? Don’t pay again\. Capture it in Peer\./)).toBeTruthy();
  fireEvent.click(reopen);
  expect(h.extension.opens).toBe(2);
  await act(async () => h.extension.deliver(h.goodCapture()));
  // Confirming the captured payment on Base follows on its own.
  await screen.findByText(/Releasing USDC|USDC received/);
  expect(h.counts()).toEqual({ signals: 1, fulfills: 1 });
  expectNoSecretsStored(h);
});

it("keeps an in-doubt submission to status reconciliation only, then reconciles it", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  await approved(h, store);
  await screen.findByText("Payment unconfirmed");
  // Actions only: an (i) disclosure button is not one.
  const buttons = () =>
    screen
      .getAllByRole("button")
      .filter((b) => !b.classList.contains("widget-info-button"))
      .map((b) => b.textContent);
  expect(buttons()).toEqual(["Check status"]);

  // Reload while still unknown: resume reconciles by status and stays in doubt,
  // with the buyer's own way out.
  reload(h, store);
  await screen.findByText("Payment unconfirmed");
  expect(buttons()).toEqual(["Check status", "Dismiss"]);
  expect(getRampSummary(listRampSummaries()[0].operation_id)?.state).toBe("in_doubt");

  // The intent becomes visible on chain: reconciliation finds it, nothing is re-signaled.
  h.chain.findable = true;
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
  expectNoSecretsStored(h);
});

it("never offers Dismiss for an open intent whose payee waits for the buyer", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  h.chain.signedPayee = true;
  await approved(h, store);
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  reload(h, store);
  await screen.findByText("Payment unconfirmed");
  // The intent is open and may already be paid: Check status, never Dismiss.
  expect(screen.getByRole("button", { name: "Check status" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

it("reads a resumed purchase's payment details only when the buyer checks status", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  h.chain.signedPayee = true;
  await approved(h, store);
  await screen.findByRole("button", { name: "Capture payment in Peer" });

  // Reload: resume runs on load and finds the intent, but asks for no signature.
  reload(h, store);
  await screen.findByText("Payment unconfirmed");
  expect(h.reveals()).toBe(0);
  expect(screen.queryByText(h.privateRecipient, { exact: false })).toBeNull();

  // The buyer's own action: one signed read, then the payment step.
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  expect(h.reveals()).toBe(1);
  expect(screen.getByTitle(h.privateRecipient)).toBeTruthy();
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
  expectNoSecretsStored(h);
});

it("reads a waiting purchase on a timer, without asking the wallet", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await approved(h, store);
    await screen.findByText("Payment unconfirmed");
    h.chain.findable = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_CHECK_MS);
    });
    // Nobody pressed "Check status".
    await screen.findByRole("button", { name: "Capture payment in Peer" });
    expect(h.reveals()).toBe(0);
    expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
  } finally {
    vi.useRealTimers();
  }
});

it("leaves focus in a field elsewhere when a timed read changes the step", async () => {
  const h = await buyerHarness(Date.now());
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  const field = document.createElement("textarea");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await approved(h, browserStore());
    await screen.findByText("Payment unconfirmed");
    document.body.append(field);
    field.focus();
    h.chain.findable = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_CHECK_MS);
    });
    await screen.findByRole("button", { name: "Capture payment in Peer" });
    expect(document.activeElement).toBe(field);
  } finally {
    field.remove();
    vi.useRealTimers();
  }
});

it.each([
  ["answers nothing", async () => "unknown" as const],
  ["fails", async () => Promise.reject(new Error("offline"))],
])(
  "keeps the release running when a timed read %s; only a tap says unconfirmed",
  async (_, read) => {
    const h = await buyerHarness(Date.now());
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await approved(h, browserStore());
      fireEvent.click(await screen.findByRole("button", { name: "Capture payment in Peer" }));
      await act(async () => h.extension.deliver(h.goodCapture()));
      await screen.findByText("Releasing USDC");
      const id = listRampSummaries()[0].operation_id;
      h.setStatus(read);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STATUS_CHECK_MS * 2);
      });
      expect(screen.getByText("Releasing USDC")).toBeTruthy();
      expect(getRampSummary(id)?.state).toBe("processing");
      fireEvent.click(screen.getByRole("button", { name: "Check status" }));
      await screen.findByText("Payment unconfirmed");
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps a purchase dismissed when a timed read lands after the dismissal", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  await approved(h, store);
  await screen.findByText("Payment unconfirmed");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const id = reload(h, store);
    await screen.findByText("Payment unconfirmed");
    act(() => {
      // The read starts; the buyer dismisses before it lands.
      vi.advanceTimersByTime(STATUS_CHECK_MS);
    });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    cleanup();
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(getRampSummary(id)?.abandoned).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("resumes a fulfilled purchase whose payout is held, with an estimate and no guarantee", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  await approved(h, store);
  fireEvent.click(await screen.findByRole("button", { name: "Capture payment in Peer" }));
  h.setPayout("held");
  await act(async () => h.extension.deliver(h.goodCapture()));
  // Confirming the captured payment on Base follows on its own.
  await screen.findByText("Held by Peer");
  const held = getRampSummary(listRampSummaries()[0].operation_id)!;
  expect(held).toMatchObject({ payout_state: "held", state: "processing", terminal: false });
  const release = formatRampDay(new Date(Date.parse(held.held_since!) + PEER_HOLD_MS));

  reload(h, store);
  await screen.findByText("Held by Peer");
  expect(screen.getByText(/^Est\. release/).textContent).toBe(
    `Est. release ${release}. Not guaranteed.`,
  );
  expect(screen.queryByText(/USDC bought/)).toBeNull();
  h.setPayout("released");
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByText(/USDC bought/);
  expect(h.counts()).toEqual({ signals: 1, fulfills: 1 });
});

function summary(overrides: Partial<RampOperationSummary> = {}): RampOperationSummary {
  const at = new Date().toISOString();
  return {
    operation_id: "op_w3",
    direction: "onramp",
    wallet: ACCOUNT,
    rail: { id: "wise", label: "Wise" },
    pay: { asset: { kind: "fiat", currency: "USD", decimals: 6 }, atomic: "25996971" as never },
    receive: {
      asset: {
        kind: "crypto",
        chain_id: "eip155:8453",
        asset_id: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        symbol: "USDC",
        decimals: 6,
      },
      atomic: "25000000" as never,
    },
    quote_expires_at: new Date(Date.now() + 20_000).toISOString(),
    submitted: false,
    state: "quoted",
    terminal: false,
    created_at: at,
    updated_at: at,
    ...overrides,
  };
}

it("requires the original wallet, offering abandonment only for an unsubmitted flow", async () => {
  const h = await buyerHarness(Date.now());
  // An unsubmitted purchase is never stored; the view still words one it is handed.
  const view = render(<ResumeOnramp summary={summary()} connected={OTHER} runtime={h.runtime} />);
  expect(screen.getByRole("alert").textContent).toContain("Reconnect 0x1111…1111 to continue");
  expect(screen.getByText("Nothing sent")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(getRampSummary("op_w3")).toBeUndefined();

  upsertRampSummary(summary({ operation_id: "op_w3b", submitted: true, state: "in_doubt" }));
  view.rerender(
    <ResumeOnramp summary={getRampSummary("op_w3b")!} connected={OTHER} runtime={h.runtime} />,
  );
  expect(screen.queryByRole("button", { name: /Discard/ })).toBeNull();
  // Another wallet's (or a disconnected browser's) purchase is never dismissed here.
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  expect(screen.getByText(/Payment unconfirmed. Don’t pay again./)).toBeTruthy();
  expect(h.resumes()).toBe(0);
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
});

it("disables a live purchase's actions after the wallet changes", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  runtimes.push(h.runtime);
  const view = render(
    <BuyOnramp
      intent={h.intent}
      offer={h.offer}
      runtime={h.runtime}
      store={store}
      connected={ACCOUNT}
    />,
  );
  await screen.findByRole("button", { name: "Hold to buy" });
  fireEvent.click(screen.getByRole("button", { name: "Hold to buy" }));
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  view.rerender(
    <BuyOnramp
      intent={h.intent}
      offer={h.offer}
      runtime={h.runtime}
      store={store}
      connected={OTHER}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("Reconnect 0x1111…1111 to continue");
  const open = screen.getByRole<HTMLButtonElement>("button", {
    name: "Capture payment in Peer",
  });
  expect(open.disabled).toBe(true);
  fireEvent.click(open);
  expect(h.extension.opens).toBe(0);
});

it("brings back no unsubmitted quote after a reload, purging ones an earlier version stored", () => {
  window.localStorage.setItem(
    "xochi_local_ramps",
    JSON.stringify([summary({ quote_expires_at: new Date(Date.now() - 1).toISOString() })]),
  );
  expect(listRampSummaries()).toEqual([]);
  expect(getRampSummary("op_w3")).toBeUndefined();
});

it("lists only the connected wallet's sanitized purchases in Activity", () => {
  upsertRampSummary(summary({ submitted: true, state: "in_doubt" }));
  upsertRampSummary(summary({ operation_id: "op_other", wallet: OTHER }));
  render(<RampActivityList ramps={listRampSummaries()} wallet={ACCOUNT} />);
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("25 USDC");
  expect(rows[0].textContent).toContain("Payment unconfirmed. Don’t pay again");
});

it("frees Buy once a resumed purchase's intent was cancelled in Peer (the owner's state)", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  await approved(h, store);
  await screen.findByText("Payment unconfirmed");
  const id = reload(h, store);
  await screen.findByText("Payment unconfirmed");
  expect(summaryBlocksNewPurchase(getRampSummary(id)!)).toBe(true);

  // Cancelled at Peer: the intent is no longer open on-chain.
  h.chain.findable = true;
  h.chain.cancelled = true;
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  // The final state is shown once, and the purchase no longer holds Buy back.
  await screen.findByText("Cancelled or expired");
  await waitFor(() => expect(summaryBlocksNewPurchase(getRampSummary(id)!)).toBe(false));
  // A closed intent ends with "Didn't pay. Close", never a second, different way out.
  expect(screen.getByRole("button", { name: "Didn’t pay. Close" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
});

it("lets the buyer dismiss a purchase whose status stays unknown", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  await approved(h, store);
  await screen.findByText("Payment unconfirmed");
  const id = reload(h, store);
  await screen.findByText("Payment unconfirmed");
  expect(screen.getByText(/Hides it here only\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  const row = getRampSummary(id)!;
  expect(row.abandoned).toBe(true);
  expect(summaryBlocksNewPurchase(row)).toBe(false);
  // Nothing was signaled, sent or cancelled.
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
  expect(h.cancels()).toBe(0);
  // Activity says what it is: a signaled purchase dismissed here, not "nothing sent".
  cleanup();
  render(<RampActivityList ramps={listRampSummaries()} wallet={ACCOUNT} />);
  expect(screen.getByRole("listitem").textContent).toContain("Payment unconfirmed. Dismissed");
});

it("offers Cancel order on a resumed purchase whose intent is still open", async () => {
  const h = await buyerHarness(Date.now());
  const store = browserStore();
  await approved(h, store);
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  reload(h, store);
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
  // A resumed purchase may have been paid from an earlier page: the confirm says so.
  expect(
    screen.getByText("Only if you haven’t paid, in any currency: a sent payment is lost."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));
  await screen.findByText("Order cancelled");
  expect(h.cancels()).toBe(1);
});
