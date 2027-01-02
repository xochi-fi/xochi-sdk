// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { OnrampRoute } from "./OnrampRoute.js";
import type { PeerOnrampRuntime } from "../peer/onramp.js";
import { ResumeOnramp } from "../recovery/ResumeOnramp.js";
import { getRampSummary, saveRampMove, upsertRampSummary } from "../recovery/summaries.js";
import { routeHarness, ROUTE_RECEIVED, ROUTE_WALLET } from "../../test/routePort.js";
import { apiStub, L1_STEALTH_CAPABILITIES, renderTrade } from "../../pages/trade/harness.js";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { WAIT } from "../../test/waitBudget.js";
import { XOCHI_TYPES } from "@xochi/signer";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
  window.localStorage.clear();
});
function Route({ h }: { h: Awaited<ReturnType<typeof routeHarness>> }) {
  const [snapshot, setSnapshot] = useState(h.snapshot);
  return (
    <OnrampRoute
      snapshot={snapshot}
      onSnapshot={setSnapshot}
      store={h.store}
      peer={h.peer}
      received={ROUTE_RECEIVED}
      wallet={ROUTE_WALLET}
      rail={{ id: "revolut", label: "Revolut" }}
    />
  );
}
/** Unsigned response bound to exactly the request; existing Swap signer checks ingest it. */
function quoted(request: Record<string, unknown>, serial: number) {
  return quoteWire({
    quote_id: `route-quote-${serial}`,
    to_amount: "24500000",
    min_to_amount: "24300000",
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: request.from_chain_id },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        wallet: request.wallet,
        fromChainId: request.from_chain_id,
        toChainId: request.to_chain_id,
        fromToken: request.from_token,
        toToken: request.to_token,
        fromAmount: request.from_amount,
        toAmount: "24500000",
        recipient: request.wallet,
        settlementPreference: request.settlement_preference,
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    },
  });
}
/** The finished purchase as this browser stores it: what a reload reads back. */
function storePurchase(operationId: string) {
  const at = new Date().toISOString();
  upsertRampSummary({
    operation_id: operationId,
    direction: "onramp",
    wallet: ROUTE_WALLET.toLowerCase(),
    rail: { id: "revolut", label: "Revolut" },
    pay: { asset: { kind: "fiat", currency: "USD", decimals: 6 }, atomic: "25996971" as never },
    receive: ROUTE_RECEIVED,
    quote_expires_at: at,
    submitted: true,
    approved_at: at,
    state: "completed",
    terminal: true,
    created_at: at,
    updated_at: at,
  });
}
type Answer = (request: Record<string, unknown>, serial: number) => unknown;
function stubQuotes(answer: Answer = quoted, routes: Parameters<typeof apiStub>[0] = {}) {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    apiStub({
      ...routes,
      "/api/intent/quote": {
        answer: (body) => {
          const request = body as Record<string, unknown>;
          requests.push(request);
          return answer(request, requests.length);
        },
      },
    }),
  );
  return requests;
}
const open = (h: Awaited<ReturnType<typeof routeHarness>>) =>
  renderTrade(<Route h={h} />, { connected: true, walletChainId: 8453 });
const enabled = async (name: string) => {
  await waitFor(
    () => expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false),
    WAIT,
  );
  return screen.getByRole<HTMLButtonElement>("button", { name });
};
const radio = (group: string, name: string) =>
  within(screen.getByRole("radiogroup", { name: group })).getByRole<HTMLInputElement>("radio", {
    name,
  });
const recipientField = () => screen.getByLabelText("Recipient’s Stealth address");
const OTHER = `st:eth:0x${vectors[0].spending_pub.replace(/^0x/, "")}${vectors[0].viewing_pub.replace(/^0x/, "")}`;

it("asks the Swap quote only on a tap, and sends no Peer facts", async () => {
  const requests = stubQuotes();
  const h = await routeHarness();
  await open(h);
  const quote = await enabled("Get quote");
  expect(requests).toHaveLength(0);
  fireEvent.click(quote);
  await enabled("Confirm move");
  expect(requests).toHaveLength(1);
  expect(requests[0].from_amount).toBe("25000000");
  expect(requests[0].from_chain_id).toBe(8453);
  expect(JSON.stringify(requests)).not.toContain(h.snapshot.operation_id);
  expect(JSON.stringify(requests)).not.toContain("peer");
  expect(h.peer.calls).toBe(0);
});

it("signs the move's quote on Confirm, once", async () => {
  stubQuotes();
  const api = globalThis.fetch;
  const signed: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body === "string" && init.body.includes("eth_signTypedData_v4")) {
      const { id, params } = JSON.parse(init.body) as { id: number; params: [string, string] };
      signed.push((JSON.parse(params[1]) as { message: { toAmount: string } }).message.toAmount);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: `0x${"ab".repeat(64)}1b` }));
    }
    return api(input, init);
  });
  await open(await routeHarness());
  fireEvent.click(await enabled("Get quote"));
  fireEvent.click(await enabled("Confirm move"));
  await waitFor(() => expect(signed).toEqual(["24500000"]), WAIT);
});

it("moves to someone else's Stealth address without this wallet's keys", async () => {
  const requests = stubQuotes();
  const h = await routeHarness();
  await open(h);
  await enabled("Get quote");
  fireEvent.click(radio("Privacy", "Stealth"));
  expect(screen.getByRole("button", { name: "Set up Stealth" })).toBeTruthy();
  fireEvent.click(radio("Recipient", "Someone else"));
  expect(screen.queryByRole("button", { name: "Set up Stealth" })).toBeNull();
  fireEvent.change(recipientField(), { target: { value: OTHER } });
  // One line, and the whole address is still there to check.
  expect(screen.getByTitle(OTHER).textContent).toBe(
    `st:eth:${OTHER.slice(7, 17)}…${OTHER.slice(-8)}`,
  );
  fireEvent.click(await enabled("Get quote"));
  await waitFor(() => expect(requests).toHaveLength(1), WAIT);
  expect(requests[0].settlement_preference).toBe("stealth");
  expect(requests[0].stealth_meta_address).toMatchObject({
    spending_pub_key: vectors[0].spending_pub,
    viewing_pub_key: vectors[0].viewing_pub,
  });
  expect(h.peer.calls).toBe(0);
});

it("keeps Stealth and its recipient after a failed quote, and Stealth after a reload", async () => {
  let fail = true;
  const requests = stubQuotes((request, serial) => {
    if (fail) throw new Error("no quote");
    return quoted(request, serial);
  });
  const h = await routeHarness();
  storePurchase(h.snapshot.operation_id);
  await open(h);
  await enabled("Get quote");
  fireEvent.click(radio("Privacy", "Stealth"));
  fireEvent.click(radio("Recipient", "Someone else"));
  fireEvent.change(recipientField(), { target: { value: OTHER } });
  fireEvent.click(await enabled("Get quote"));
  await screen.findByText("Move failed", {}, WAIT);
  expect(document.querySelector(".move-card .mode-tag")?.textContent).toContain("Stealth");
  expect(screen.getByTitle(OTHER)).toBeTruthy();

  const before = requests.length;
  fireEvent.click(await enabled("New quote"));
  await waitFor(() => expect(requests.length).toBeGreaterThan(before), WAIT);
  expect(requests.map((request) => request.settlement_preference)).toEqual(
    requests.map(() => "stealth"),
  );

  // The mode is stored with the purchase; the recipient's address is not.
  expect(getRampSummary(h.snapshot.operation_id)?.move).toMatchObject({
    settlement: "stealth",
    payee: "other",
  });
  expect(JSON.stringify({ ...window.localStorage })).not.toContain(OTHER.slice(10, 60));

  cleanup();
  fail = false;
  await open(await routeHarness());
  expect(radio("Privacy", "Stealth").checked).toBe(true);
  expect(radio("Recipient", "Someone else").checked).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Get quote" }).disabled).toBe(true);
  expect(requests.every((request) => request.settlement_preference === "stealth")).toBe(true);
});

it("keeps a changed choice when the resumed purchase's own view writes it back", async () => {
  const requests = stubQuotes(() => {
    throw new Error("no quote");
  });
  const h = await routeHarness();
  const id = h.snapshot.operation_id;
  storePurchase(id);
  saveRampMove(id, { settlement: "public", payee: "own" });
  const runtime = {
    provider: h.peer,
    resume: async () => {},
    checkReadiness: async () => {},
    dispose: () => {},
    dismissible: () => false,
  } as unknown as PeerOnrampRuntime;
  // The view holds the summary from before the choice, as BuyPanel's does.
  await renderTrade(
    <ResumeOnramp
      summary={getRampSummary(id)!}
      connected={ROUTE_WALLET}
      runtime={runtime}
      store={h.store}
    />,
    { connected: true, walletChainId: 8453 },
  );
  await enabled("Get quote");
  fireEvent.click(radio("Privacy", "Stealth"));
  fireEvent.click(radio("Recipient", "Someone else"));
  fireEvent.change(recipientField(), { target: { value: OTHER } });
  fireEvent.click(await enabled("Get quote"));
  await screen.findByText("Move failed", {}, WAIT);
  expect(requests.map((request) => request.settlement_preference)).toContain("stealth");
  expect(getRampSummary(id)?.move).toMatchObject({ settlement: "stealth", payee: "other" });
});

it("waits on Stealth rather than turning Public when Stealth has no network", async () => {
  const { capabilities } = L1_STEALTH_CAPABILITIES.body as {
    capabilities: Record<string, unknown>;
  };
  const requests = stubQuotes(quoted, {
    "/api/capabilities": {
      body: { source: "live", capabilities: { ...capabilities, stealth_chains: [] } },
    },
  });
  const h = await routeHarness();
  await open(h);
  await enabled("Get quote");
  fireEvent.click(radio("Privacy", "Stealth"));
  fireEvent.click(radio("Recipient", "Someone else"));
  fireEvent.change(recipientField(), { target: { value: OTHER } });
  expect(radio("Privacy", "Stealth").checked).toBe(true);
  expect(screen.getByText(/Stealth can’t reach a network right now/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Get quote" }).disabled).toBe(true);
  expect(requests).toEqual([]);
});
