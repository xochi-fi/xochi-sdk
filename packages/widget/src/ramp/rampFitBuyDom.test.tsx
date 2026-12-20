// @vitest-environment jsdom

/**
 * Buy's states for the frame-height check (rampFit.browser.test.tsx), kept in
 * `test/fixtures/ramp-fit-buy-dom.json`: BuyOnramp's own section (the browser
 * check places it in the Candidate D Buy page under the amount and app row,
 * as BuyPanel renders it) with the quote and its hold, a checkout stage, and
 * the payment step. Ramp's markup is the same in both looks.
 *
 * Fails when the fixture is stale;
 * `UPDATE_FIXTURES=1 npx vitest run src/ramp/rampFitBuyDom.test.tsx` rewrites it.
 */

process.env.TZ = "UTC";

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BuyOnramp } from "./peer/BuyOnramp.js";
import { buyerHarness } from "../test/buyerPort.js";

type State = "buyReview" | "buyCheckout" | "buyPay";

const FIXTURE = join(import.meta.dirname, "../test/fixtures/ramp-fit-buy-dom.json");
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Partial<Record<State, string>>;
const captured: Partial<Record<State, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

afterEach(cleanup);
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

function check(state: State, root: Element): void {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
  captured[state] = copy.outerHTML
    .replace(/datetime="[^"]+"/g, 'datetime="2026-06-01T12:00:00.000Z"')
    .replace(/\d{1,2}:\d{2}(:\d{2})? ?[AP]M/g, "12:00 PM")
    .replace(/0x[0-9a-f]{64}/g, `0x${"ab".repeat(32)}`)
    // The harness's synthetic payee handle is a fresh UUID each run.
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "payee-handle");
  if (!update) expect(withIds(captured[state])).toBe(withIds(stored[state] ?? ""));
}

it("captures Buy's quote, a checkout stage and the payment step", async () => {
  const h = await buyerHarness(Date.now());
  const release = h.holdSignal();
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await screen.findByRole("button", { name: "Hold to buy" });
  const section = () => screen.getByRole("region", { name: "Peer purchase" });
  check("buyReview", section());
  fireEvent.click(screen.getByRole("button", { name: "Hold to buy" }));
  await screen.findByText("Confirming on Base…");
  check("buyCheckout", section());
  await act(async () => release());
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  check("buyPay", section());
  h.runtime.dispose();
});
