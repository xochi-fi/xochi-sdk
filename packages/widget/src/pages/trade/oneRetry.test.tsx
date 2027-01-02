// @vitest-environment jsdom

/**
 * Candidate D's one place to retry a failed quote: the main button, whatever
 * failed. Where that button has another job, a small Retry stands in the message.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { SwapPanelD } from "../../test/SwapPanelD.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { apiStub, renderTrade } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

const refusal = (error_category: string) => ({
  ...quoteWire({}),
  can_solve: false,
  to_amount: undefined,
  min_to_amount: undefined,
  error: "x",
  error_category,
  settlement_options: [],
});
const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/** Answers every quote with `answer()`; the list of those asked for. */
function venue(answer: () => Response | Promise<Response>) {
  const asked: string[] = [];
  const rest = apiStub({});
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/intent/quote")) return rest(input, init);
    asked.push(url);
    return Promise.resolve(answer());
  });
  return asked;
}
async function open(tokenBalance = 100_000_000n, connected = true) {
  await renderTrade(
    <SwapPanelD />,
    connected ? { connected, walletChainId: 8453, tokenBalance } : {},
  );
  const pay = document.querySelector("#swap-pay-amount") as HTMLInputElement;
  fireEvent.change(pay, { target: { value: "20" } });
}
const main = () => document.querySelector(".submit-btn") as HTMLButtonElement;
const inBox = () => document.querySelector<HTMLButtonElement>(".error-display button");
const settled = (label: string | RegExp) =>
  waitFor(() => {
    expect(document.querySelector(".error-display")).not.toBeNull();
    expect(main().textContent).toMatch(label);
  }, WAIT);

beforeEach(() => intentAPI.clearQuoteCache());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});

describe("one place to retry a failed quote", () => {
  it.each([
    ["pre_positioning", "Liquidity is refilling"],
    ["solver_timeout", "Solver response timed out"],
  ])("is the main button: %s", async (category, title) => {
    const asked = venue(() => json(refusal(category)));
    await open();
    await settled(/^Retry$/);
    expect(document.querySelector(".error-text")?.textContent).toBe(title);
    expect(inBox()).toBeNull();
    const before = asked.length;
    fireEvent.click(main());
    await waitFor(() => expect(asked.length).toBeGreaterThan(before), WAIT);
  });

  it.each([
    ["Max", 10_000_000n, true, /^Max/],
    ["Connect wallet", undefined, false, /^Connect wallet$/],
  ] as const)("stands in the message under %s", async (_, balance, connected, label) => {
    const asked = venue(() => json(refusal("pre_positioning")));
    await open(balance, connected);
    await settled(label);
    expect(inBox()?.textContent).toBe("Retry");
    const before = asked.length;
    fireEvent.click(inBox() as HTMLButtonElement);
    await waitFor(() => expect(asked.length).toBeGreaterThan(before), WAIT);
  });

  it("offers none for a refusal that asking again cannot change", async () => {
    venue(() => json(refusal("route_unsupported")));
    await open();
    await settled(/^Quote failed$/);
    expect(main().disabled).toBe(true);
    expect(inBox()).toBeNull();
  });

  it("shows the venue's wait on the main button alone", async () => {
    venue(() => json({ error: "slow down" }, 429, { "retry-after": "90" }));
    await open();
    await settled(/^Retry in \d+s$/);
    expect(main().disabled).toBe(true);
    expect(document.querySelector(".error-text")?.textContent).toBe("Too many requests");
  });

  it("keeps the keyboard where it was while a pressed retry is off", async () => {
    let answer: () => Response | Promise<Response> = () => json(refusal("pre_positioning"));
    const asked = venue(() => answer());
    await open();
    await settled(/^Retry$/);
    main().focus();
    let release = (_: Response) => {};
    answer = () => new Promise((resolve) => (release = resolve));
    const before = asked.length;
    fireEvent.click(main());
    await waitFor(() => expect(asked.length).toBe(before + 1), WAIT);
    // `disabled` would drop the focus to the top of the page.
    expect(main().textContent).toBe("Getting quote...");
    expect(main().disabled).toBe(false);
    expect(main().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(main());
    expect(fireEvent.keyDown(main(), { key: "Enter", repeat: true })).toBe(false);
    await act(async () => release(json(refusal("pre_positioning"))));
    await settled(/^Retry$/);
    expect(asked.length).toBe(before + 1);
    expect(main().getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(main());
  });
});
