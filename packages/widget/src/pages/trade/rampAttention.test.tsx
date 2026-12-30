// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { atomic } from "@xochi/client";
import { STORAGE_KEYS } from "../../constants.js";
import { openRampPicker } from "../../test/openRampPicker.js";
import { ROUTE_RECEIVED } from "../../test/routePort.js";
import { TEST_ACCOUNT, TEST_ACCOUNT_B } from "./harness.js";
import { FULL_LOOK } from "./embedParams.js";
import { WAIT } from "../../test/waitBudget.js";
import type { RampOperationSummary } from "../../ramp/recovery/summaries.js";
import type { WidgetEmbedConfig } from "../../config.js";

const at = new Date().toISOString();
const purchase = {
  operation_id: "buy",
  direction: "onramp",
  wallet: TEST_ACCOUNT.toLowerCase(),
  rail: { id: "wise", label: "Wise" },
  pay: { asset: { kind: "fiat", currency: "USD", decimals: 2 }, atomic: atomic("2600") },
  receive: ROUTE_RECEIVED,
  quote_expires_at: at,
  submitted: true,
  state: "in_doubt",
  terminal: false,
  created_at: at,
  updated_at: at,
} as const;
const deposit = {
  id: "sale",
  type: "offramp",
  timestamp: Date.now(),
  stage: "deposit",
  status: "in_doubt",
  data: { rail: "wise", currency: "USD", amount: "25000000" },
} as const;
const tab = (name: string) => screen.getByRole("tab", { name });
const marked = (name: string) => tab(name + ", payment needs attention");

// Each deployment configures its own document once, as in frameLook.test.tsx.
async function deploy(staging: boolean) {
  vi.resetModules();
  const { configureWidget } = await import("../../config.js");
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    deployment: staging ? "staging" : "production",
    look: staging ? "candidate-d" : "classic",
    embedPresentations: ["candidate-d"],
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
  const attention = await import("../../hooks/useRampAttention.js");
  const { Trade } = await import("../Trade.js");
  const { apiStub, renderTrade } = await import("./harness.js");
  const buy = await import("../../ramp/recovery/summaries.js");
  const receipts = await import("../../ramp/offramp/localOfframps.js");
  const { OfframpPortContext } = await import("../../ramp/offramp/port.js");
  const { memoryOfframpPort } = await import("../../test/offrampPort.js");
  return {
    receipts,
    overview: await import("../../components/AccountOverview.js"),
    buy,
    attention,
    cash: (status: "open" | "delivered" | "in_doubt" = "in_doubt") =>
      receipts.upsertLocalOfframp(TEST_ACCOUNT, { ...deposit, status }),
    async open(embed: WidgetEmbedConfig = {}, count = 0, layout: "full" | "swap" = "full") {
      sessionStorage.setItem(
        STORAGE_KEYS.walletSession,
        JSON.stringify({ token: "harness-wallet-session", wallet: purchase.wallet }),
      );
      vi.stubGlobal(
        "fetch",
        apiStub({
          "/api/settlement": { body: { settlements: Array(count).fill({ status: "claimable" }) } },
          "/api/intent/history": { body: { orders: [], hasMore: false } },
        }),
      );
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      const read = vi
        .spyOn((await port.runtime(TEST_ACCOUNT)).provider, "orderStatus")
        .mockRejectedValue(new Error("offline"));
      const { config } = await renderTrade(
        <OfframpPortContext value={port}>
          <Trade look={{ ...FULL_LOOK, layout }} embed={embed} />
        </OfframpPortContext>,
        { connected: true, walletChainId: 8453 },
      );
      return Object.assign(read, { config, port, send: vi.spyOn(port.wallet, "send") });
    },
  };
}
let modern: Awaited<ReturnType<typeof deploy>>, production: typeof modern;
beforeAll(async () => {
  modern = await deploy(true);
  production = await deploy(false);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

for (const look of ["new", "mixed", "classic"]) {
  it.each([0, 3, 99])(`${look} restores Buy on Swap with %i claims`, async (count) => {
    const app = look === "new" ? modern : production;
    app.buy.upsertRampSummary(purchase);
    await app.open(look === "mixed" ? { presentation: "candidate-d" } : {}, count);
    expect(tab("Swap").getAttribute("aria-selected")).toBe("true");
    const claims = look === "classic" ? "Claims" : "Claim";
    await screen.findByRole(
      "tab",
      { name: count ? `${claims}, ${count} ready to claim` : claims },
      WAIT,
    );
    if (look === "classic") {
      tab("Trade");
      marked("Buy");
      fireEvent.click(tab("Transfer"));
      fireEvent.click(marked("Trade"));
      tab("Trade");
      marked("Buy");
    } else {
      fireEvent.click(marked("Ramp"));
      marked("Ramp");
      marked("Buy");
    }
  });
}

it("ends a live-only episode when Cash out forgets its screen and announces the next one", async () => {
  const read = await modern.open();
  read.mockRestore();
  read.port.walletAnswer = "lost";
  const status = document.querySelector('main + [role="status"][aria-live="polite"]')!;
  const changes: string[] = [];
  const observer = new MutationObserver(() => changes.push(status.textContent ?? ""));
  observer.observe(status, { childList: true, subtree: true, characterData: true });
  fireEvent.click(tab("Ramp"));
  fireEvent.click(tab("Cash out"));
  fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
  await openRampPicker("Payout app");
  fireEvent.click(await screen.findByRole("button", { name: /Wise/ }, WAIT));
  fireEvent.change(await screen.findByLabelText(/Your own .* account/, {}, WAIT), {
    target: { value: "synthetic-own-handle" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
  await screen.findByText("Approval unconfirmed", {}, WAIT);
  expect(screen.getByLabelText(/^Transaction hash/)).toBeTruthy();
  await waitFor(() => expect(changes).toEqual(["Your payment needs attention."]), WAIT);
  marked("Cash out");
  marked("Ramp");
  fireEvent.click(tab("Swap"));
  tab("Ramp");
  fireEvent.click(tab("Ramp"));
  tab("Cash out");
  expect(screen.queryByLabelText(/^Transaction hash/)).toBeNull();
  await act(async () => modern.cash());
  marked("Cash out");
  const notice = "Your payment needs attention.";
  expect(changes).toEqual([notice, "", notice]);
  observer.disconnect();
  expect(read.send).toHaveBeenCalledOnce();
  expect(read.port.maker.deposits).toBe(0);
});

it("restores a deposit, keeps its dot while hidden and rechecks on return", async () => {
  modern.cash();
  const read = await modern.open();
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(marked("Ramp"));
  fireEvent.click(marked("Cash out"));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1), WAIT);
  fireEvent.click(tab("Swap"));
  fireEvent.click(marked("Ramp"));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2), WAIT);
  marked("Cash out");
  marked("Ramp");
});

const cashKey = STORAGE_KEYS.localOfframpsPrefix + TEST_ACCOUNT.toLowerCase();
function removeDeposit() {
  localStorage.removeItem(cashKey);
  fireEvent(window, new StorageEvent("storage", { key: cashKey }));
}

it("ends a hidden recovery on removal and announces a later Buy", async () => {
  modern.cash();
  const { send } = await modern.open();
  const status = document.querySelector('main + [role="status"][aria-live="polite"]')!;
  const notice = "Your payment needs attention.";
  expect(status.textContent).toBe(notice);
  fireEvent.click(marked("Ramp"));
  fireEvent.click(marked("Cash out"));
  await screen.findByText("Deposit unconfirmed", {}, WAIT);
  fireEvent.click(tab("Swap"));
  marked("Ramp");
  removeDeposit();
  tab("Ramp");
  expect(status.textContent).toBe("");
  act(() => modern.buy.upsertRampSummary(purchase));
  expect(status.textContent).toBe(notice);
  expect(send).not.toHaveBeenCalled();
});

it("keeps saved doubt through a failed storage read until removal is confirmed", async () => {
  modern.cash();
  const { send } = await modern.open();
  const get = Storage.prototype.getItem;
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
    this: Storage,
    key,
  ) {
    if (key === cashKey) throw new DOMException("unavailable");
    return get.call(this, key);
  });
  try {
    fireEvent(window, new StorageEvent("storage", { key: cashKey }));
    marked("Ramp");
  } finally {
    read.mockRestore();
  }
  removeDeposit();
  tab("Ramp");
  expect(send).not.toHaveBeenCalled();
});

it("keeps displayed doubt despite a removed or settled receipt until the screen closes", async () => {
  modern.cash();
  const { send } = await modern.open();
  fireEvent.click(marked("Ramp"));
  fireEvent.click(marked("Cash out"));
  await screen.findByText("Deposit unconfirmed", {}, WAIT);
  removeDeposit();
  marked("Cash out");
  act(() => modern.cash("delivered"));
  marked("Cash out");
  fireEvent.click(tab("Swap"));
  tab("Ramp");
  expect(send).not.toHaveBeenCalled();
});

it("ignores another wallet and unoffered destinations, even when saved", async () => {
  modern.buy.upsertRampSummary({ ...purchase, wallet: TEST_ACCOUNT_B.toLowerCase() });
  modern.cash();
  await modern.open({ modes: ["swap", "onramp"] });
  tab("Ramp");
  act(() => modern.buy.upsertRampSummary(purchase));
  fireEvent.click(marked("Ramp"));
  expect(screen.queryByRole("tab", { name: /^Buy/ })).toBeNull();
});

it("leaves a host without Ramp unmarked", async () => {
  modern.cash();
  await modern.open({ rampProviders: [] });
  expect(screen.queryByRole("tab", { name: /Ramp|payment needs attention/ })).toBeNull();
});

it("announces only aggregate transitions, including dismissal and reopening with evidence", async () => {
  await production.open();
  const status = document.querySelector('main + [role="status"][aria-live="polite"]')!;
  expect(status.textContent).toBe("");
  const changes: string[] = [];
  const observer = new MutationObserver(() => changes.push(status.textContent ?? ""));
  observer.observe(status, { childList: true, subtree: true, characterData: true });
  const { upsertRampSummary, dismissRampSummary, undismissRampSummary } = production.buy;
  const notice = "Your payment needs attention.";
  await act(async () => upsertRampSummary(purchase));
  expect(status.textContent).toBe(notice);
  await act(async () => upsertRampSummary(purchase));
  fireEvent.click(tab("Transfer"));
  fireEvent.click(marked("Trade"));
  await act(async () => upsertRampSummary({ ...purchase, operation_id: "other" }));
  await act(async () => {
    dismissRampSummary("buy");
  });
  expect(status.textContent).toBe(notice);
  await act(async () =>
    upsertRampSummary({ ...purchase, operation_id: "other", state: "processing" }),
  );
  expect(status.textContent).toBe("");
  tab("Buy");
  await act(async () => {
    undismissRampSummary("buy");
  });
  marked("Buy");
  expect(changes).toEqual([notice, "", notice]);
  observer.disconnect();
});

it("reconciles newer saved facts with live attention without asking the wallet", async () => {
  const attention = vi.spyOn(modern.attention, "useRampAttention");
  try {
    const buy = (state: "processing" | "in_doubt") =>
      modern.buy.upsertRampSummary({ ...purchase, state });
    buy("processing");
    modern.cash("open");
    const { send } = await modern.open();
    const current = () => attention.mock.results.at(-1)!.value;
    const { observe } = current();
    act(() => {
      observe("onramp", "buy", []);
      observe("offramp", "sale", [], "display");
    });
    act(() => {
      buy("in_doubt");
      modern.cash();
    });
    expect(current().needs("onramp")).toBe(true);
    expect(current().needs("offramp")).toBe(true);
    act(() => {
      observe("onramp", "buy", [["peer", "peer_in_doubt"]]);
      observe("offramp", "sale", [["peer", "peer_in_doubt"]], "display");
    });
    act(() => {
      buy("processing");
      modern.cash("open");
    });
    expect(current().needs("onramp")).toBe(false);
    expect(current().needs("offramp")).toBe(true);
    act(() => observe("offramp", "sale", [], "forget"));
    tab("Ramp");
    expect(send).not.toHaveBeenCalled();
  } finally {
    attention.mockRestore();
  }
});

function notify(rows: unknown, failures = 0) {
  if (rows === null) localStorage.removeItem(cashKey);
  else localStorage.setItem(cashKey, typeof rows === "string" ? rows : JSON.stringify(rows));
  const get = Storage.prototype.getItem;
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
    this: Storage,
    key,
  ) {
    if (key === cashKey && failures-- > 0) throw new DOMException("unavailable");
    return get.call(this, key);
  });
  try {
    // A queued notification may describe an older write.
    fireEvent(window, new StorageEvent("storage", { key: cashKey, newValue: "[]" }));
  } finally {
    read.mockRestore();
  }
}

const other = { ...deposit, id: "second" };
const delivered = { ...deposit, status: "delivered" } as const;
const region = () => document.querySelector('main + [role="status"][aria-live="polite"]')!;

it("R1a/W3 publishes the whole current retry, including additions, replacements and removals", async () => {
  await modern.open();
  const changes = new MutationObserver(() => {});
  changes.observe(region(), { childList: true, subtree: true, characterData: true });
  notify([deposit], 1);
  marked("Ramp");
  changes.takeRecords();
  notify([delivered, other], 1);
  marked("Ramp");
  expect(changes.takeRecords()).toHaveLength(0);
  changes.disconnect();
  notify([delivered], 1);
  tab("Ramp");
  notify([{ ...deposit, status: "open" }]);
  notify([deposit], 1);
  marked("Ramp");
  notify([delivered], 2);
  marked("Ramp");
  notify([delivered], 1);
  tab("Ramp");
});

it.each([1, 2])(
  "R1a/R2 keeps Activity's first result separate after %i failed reads",
  async (failures) => {
    const overview = vi.spyOn(modern.overview, "AccountOverview").mockImplementation(() => <></>);
    try {
      modern.cash(failures === 1 ? "open" : "in_doubt");
      await modern.open();
      await act(async () => {
        fireEvent.click(tab("Activity"));
      });
      const count = () => overview.mock.calls.at(-1)![0].historyCount;
      expect(count()).toBe(1);
      notify([deposit], failures);
      expect(count()).toBe(0);
      marked("Ramp");
    } finally {
      overview.mockRestore();
    }
  },
);

it("R1b retains unreadable lists and filters rejected entries without losing valid neighbors", async () => {
  modern.cash();
  await modern.open();
  for (const raw of ["", "{", "{}", "null"]) {
    notify(raw);
    marked("Ramp");
  }
  const rejected = [
    { ...deposit, status: "future" },
    { ...other, stage: "before_deposit" },
  ];
  notify([...rejected, { ...other, id: "valid" }]);
  marked("Ramp");
  notify(rejected);
  tab("Ramp");
  for (const empty of [null, []]) {
    notify([deposit]);
    marked("Ramp");
    notify(empty, 1);
    tab("Ramp");
  }
});

it.each([true, false])(
  "M1/M4 keeps the other operation independent, hide first %s",
  (hideFirst) => {
    const { result, rerender } = renderHook(
      (rows: (typeof other)[]) => modern.attention.useRampAttention(purchase.wallet, [], rows),
      { initialProps: [deposit, other] },
    );
    const display = () =>
      act(() => result.current.observe("offramp", "sale", [["peer", "peer_in_doubt"]], "display"));
    const hide = () => act(() => result.current.observe("offramp", "sale", [], "forget"));
    const on = () => result.current.needs("offramp");
    display();
    if (hideFirst) hide();
    rerender([deposit]);
    if (!hideFirst) hide();
    expect(on()).toBe(true);
    rerender([deposit, other]);
    display();
    act(() => result.current.observe("offramp", "sale", [], "display"));
    rerender([{ ...deposit }, other]);
    expect(on()).toBe(true);
    rerender([{ ...deposit }]);
    expect(on()).toBe(false);
    rerender([]);
    rerender([deposit]);
    expect(on()).toBe(true);
  },
);

it("B1 preserves recovery after Peer completion and respects later processing and closure", () => {
  const { result, rerender } = renderHook(
    (row: RampOperationSummary) => modern.attention.useRampAttention(purchase.wallet, [row], []),
    { initialProps: { ...purchase, state: "completed" } as RampOperationSummary },
  );
  const warn = () =>
    act(() => result.current.observe("onramp", "buy", [["xochi", "route_failed"]]));
  const on = () => result.current.needs("onramp");
  warn();
  expect(on()).toBe(true);
  rerender({ ...purchase, state: "processing" });
  expect(on()).toBe(false);
  rerender(purchase);
  act(() => result.current.observe("onramp", "buy", []));
  rerender({ ...purchase });
  expect(on()).toBe(false);
  for (const closed of [{ abandoned: true }, { cancelled: true }]) {
    warn();
    expect(on()).toBe(true);
    rerender({ ...purchase, ...closed });
    expect(on()).toBe(false);
    rerender(purchase);
  }
});

it("B1 suppresses provisional checkout until the live runtime leaves", () => {
  const checkout = { ...purchase, approved_at: at };
  modern.buy.markRampOperationLive("buy");
  try {
    const { result, rerender } = renderHook(() =>
      modern.attention.useRampAttention(purchase.wallet, [checkout], []),
    );
    expect(result.current.needs("onramp")).toBe(false);
    modern.buy.markRampOperationLive("buy", false);
    rerender();
    expect(result.current.needs("onramp")).toBe(true);
  } finally {
    modern.buy.markRampOperationLive("buy", false);
  }
});

it("E1 stays silent without tabs and announces saved doubt once on a fresh mount", async () => {
  modern.cash();
  await modern.open({}, 0, "swap");
  expect(screen.queryByText("Your payment needs attention.")).toBeNull();
  cleanup();
  await modern.open();
  expect(region().textContent).toBe("Your payment needs attention.");
  marked("Ramp");
});

it("W3/E1 discards a retired subscription even after returning to the same marked wallet", async () => {
  modern.cash();
  modern.receipts.upsertLocalOfframp(TEST_ACCOUNT_B, other);
  const subscriptions = vi.spyOn(modern.receipts, "subscribeLocalOfframps");
  try {
    const { config } = await modern.open();
    const first = subscriptions.mock.calls[0]![0];
    const mutations: MutationRecord[] = [];
    const changes = new MutationObserver((records) => mutations.push(...records));
    changes.observe(region(), { childList: true, subtree: true, characterData: true });
    for (const account of [TEST_ACCOUNT_B, TEST_ACCOUNT]) {
      await act(async () =>
        config.setState((state) => {
          const key = state.current!;
          return {
            ...state,
            connections: new Map(state.connections).set(key, {
              ...state.connections.get(key)!,
              accounts: [account],
            }),
          };
        }),
      );
      marked("Ramp");
    }
    expect(subscriptions).toHaveBeenCalledTimes(3);
    localStorage.removeItem(cashKey);
    act(() => first());
    marked("Ramp");
    expect([...mutations, ...changes.takeRecords()]).toHaveLength(0);
    changes.disconnect();
    removeDeposit();
    tab("Ramp");
  } finally {
    subscriptions.mockRestore();
  }
});
