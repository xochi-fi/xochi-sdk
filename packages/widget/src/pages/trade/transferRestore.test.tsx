// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { STORAGE_KEYS } from "../../constants.js";
import { intentAPI } from "../../lib/intentAPI.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { quoteWire } from "../../test/intentHarness.js";
import { candidateD, payLabel, settlementChosen, settlementOption } from "../../test/look.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderTrade, TEST_ACCOUNT } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  intentAPI.clearQuoteCache();
  window.history.replaceState({}, "", "/");
});

const tab = (name: RegExp) =>
  fireEvent.click(
    within(screen.getByRole("tablist", { name: "Widget sections" })).getByRole("tab", { name }),
  );
const pay = () => screen.getByLabelText<HTMLInputElement>(payLabel());

async function openSwap() {
  window.history.replaceState({}, "", "/?toChain=1");
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/intent/quote": {
        answer: (request) => {
          requests.push(request as Record<string, unknown>);
          return quoteWire({ to_amount: "19900000", cost_bps: 22 });
        },
      },
    }),
  );
  const { config } = await renderTrade(<Trade look={FULL_LOOK} />, {
    connected: true,
    walletChainId: 8453,
    tokenBalance: 125_430_000n,
  });
  return { requests, config };
}

async function visitTransfer(requests: Record<string, unknown>[]) {
  tab(/^Transfer/);
  const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
  fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
  fireEvent.change(form.getByLabelText("To"), {
    target: {
      value: `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`,
    },
  });
  const send = form.getByRole<HTMLButtonElement>("button", { name: "Send" });
  await waitFor(() => expect(send.disabled).toBe(false), WAIT);
  fireEvent.click(send);
  await screen.findByRole("region", { name: "Send quote" }, WAIT);
  await waitFor(() => expect(requests.length).toBeGreaterThan(0), WAIT);
  requests.length = 0;
  tab(/^(Trade|Swap)/);
  expect(pay().value).toBe("");
  expect(document.querySelector("[data-public-switch]")).toBeNull();
}

it.each(["Stealth", "Public", "default"])("keeps %s after a Transfer quote", async (mode) => {
  localStorage.setItem(
    `${STORAGE_KEYS.stealthPrefix}${TEST_ACCOUNT.toLowerCase()}:8453`,
    JSON.stringify({
      chainId: 8453,
      spendingPubKey: vectors[1].spending_pub,
      viewingPubKey: vectors[1].viewing_pub,
    }),
  );
  const { requests } = await openSwap();
  if (mode !== "default") fireEvent.click(settlementOption(new RegExp("^" + mode)));
  await visitTransfer(requests);
  expect(settlementChosen(mode === "Public" ? /^Public/ : /^Stealth/)).toBe("true");
  if (mode === "default") fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
  const publicMode = mode === "Public" || (mode === "default" && candidateD());
  if (mode === "default" && !candidateD()) {
    expect(settlementChosen(/^Stealth/)).toBe("true");
    return;
  }
  fireEvent.change(pay(), { target: { value: "8" } });
  await waitFor(() => expect(requests.length).toBeGreaterThan(0), WAIT);
  expect(requests[0].settlement_preference).toBe(publicMode ? "public" : "stealth");
  expect(JSON.stringify(requests[0])).not.toContain(vectors[0].spending_pub.slice(2));
});
