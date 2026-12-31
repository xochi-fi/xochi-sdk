// @vitest-environment jsdom

/**
 * Ramp's Buy and Cash out states as the real components render them, kept in
 * `test/fixtures/ramp-fit-dom.json` for the frame-height check
 * (rampFit.browser.test.tsx), which holds every state to "no scrolling inside
 * the widget" at phone and desktop frame heights.
 *
 * Cash out is the whole Trade page (Candidate D, a staging build) over the
 * in-memory maker: the review with its hold, the account setup, the Seller
 * Autopilot step and an open order with its receipt. Buy's states are
 * rampFitBuyDom.test.tsx's.
 *
 * Fails when the fixture is stale;
 * `UPDATE_FIXTURES=1 npx vitest run src/ramp/rampFitDom.test.tsx` rewrites it.
 */

process.env.TZ = "UTC";

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { configureWidget } from "../config.js";
import { clearWalletSession } from "../lib/walletSession.js";
import { renderTrade, apiStub, TEST_ACCOUNT } from "../pages/trade/harness.js";
import { Trade } from "../pages/Trade.js";
import { FULL_LOOK } from "../pages/trade/embedParams.js";
import { OfframpPortContext } from "./offramp/port.js";
import { memoryOfframpPort } from "../test/offrampPort.js";
import { openRampPicker } from "../test/openRampPicker.js";
import { WAIT, testBudget } from "../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 2, waits: 12 }) });

type State =
  | "cashoutReview"
  | "cashoutReviewMinimum"
  | "cashoutSetup"
  | "cashoutSetupWise"
  | "cashoutConnect"
  | "cashoutOrder";

const FIXTURE = join(import.meta.dirname, "../test/fixtures/ramp-fit-dom.json");
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Partial<Record<State, string>>;
const captured: Partial<Record<State, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
beforeEach(() => {
  clearWalletSession();
  window.localStorage.clear();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

/** React's ids renumbered by first appearance. */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

/** The markup as shown: hidden parts, image sources and clock times normalised. */
function check(state: State, root: Element = document.body): void {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
  // A hover preview the picker left up is not part of the state.
  for (const tip of Array.from(copy.querySelectorAll('[role="tooltip"]'))) tip.remove();
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  for (const styled of Array.from(copy.querySelectorAll<HTMLElement>("[style]")))
    if (styled.getAttribute("style")?.includes("url(")) styled.removeAttribute("style");
  captured[state] = (root === document.body ? copy.innerHTML : copy.outerHTML)
    .replace(/datetime="[^"]+"/g, 'datetime="2026-06-01T12:00:00.000Z"')
    .replace(/\d{1,2}:\d{2}(:\d{2})? ?[AP]M/g, "12:00 PM")
    .replace(/\d{1,2}:\d{2}(:\d{2})?(?! ?[AP]M)/g, "12:00")
    .replace(/0x[0-9a-f]{64}/g, `0x${"ab".repeat(32)}`)
    // The harness's synthetic payee handle is a fresh UUID each run.
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "payee-handle");
  if (!update) expect(withIds(captured[state])).toBe(withIds(stored[state] ?? ""));
}

const PAYEE = "synthetic-own-handle-42";

async function cashOut(port: ReturnType<typeof memoryOfframpPort>) {
  // With a balance, as nearly everyone cashing out: the slider is on every step.
  port.spendable = async () => 100_000_000n;
  await renderTrade(
    <OfframpPortContext value={port}>
      <Trade look={FULL_LOOK} />
    </OfframpPortContext>,
    { connected: true },
  );
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("tablist", { name: "Widget sections" })).getByRole("tab", {
        name: /^Ramp/,
      }),
    );
  });
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("tablist", { name: "Ramp" })).getByRole("tab", { name: "Cash out" }),
    );
  });
  fireEvent.change(await screen.findByLabelText("USDC to cash out", {}, WAIT), {
    target: { value: "25" },
  });
}

it("captures Cash out's review with its hold", async () => {
  await cashOut(memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] }));
  await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
  check("cashoutReview");
});

it("captures Cash out's longest review: a Wisetag hint and a minimum", async () => {
  await cashOut(memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] }));
  fireEvent.change(await screen.findByLabelText("Receive in", {}, WAIT), {
    target: { value: "GBP" },
  });
  await screen.findByText("Minimum", {}, WAIT);
  await screen.findByText(/^≈ /, {}, WAIT);
  check("cashoutReviewMinimum");
});

it("captures Cash out's account setup and its Seller Autopilot step", async () => {
  const port = memoryOfframpPort({ account: TEST_ACCOUNT });
  port.maker.ready.sellerSetup = "required";
  port.maker.connectableRails = ["revolut"];
  await cashOut(port);
  const apps = await openRampPicker("Payout app");
  fireEvent.click(await within(apps).findByRole("button", { name: "Revolut" }, WAIT));
  const setup = within(await screen.findByRole("form", { name: "Set up Revolut with Peer" }, WAIT));
  check("cashoutSetup");
  fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
    target: { value: PAYEE },
  });
  fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
  await waitFor(
    () =>
      expect(
        screen.getByRole("button", { name: "Connect Revolut" }).getAttribute("aria-disabled"),
      ).toBe("false"),
    WAIT,
  );
  await waitFor(() => expect(screen.queryByText("Checking Peer…")).toBeNull(), WAIT);
  check("cashoutConnect");
});

it("captures Cash out's Wise setup", async () => {
  const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
  port.maker.ready.sellerSetup = "required";
  await cashOut(port);
  const apps = await openRampPicker("Payout app");
  fireEvent.click(await within(apps).findByRole("button", { name: "Wise" }, WAIT));
  await screen.findByRole("form", { name: "Set up Wise with Peer" }, WAIT);
  check("cashoutSetupWise");
});

it("captures an open cash-out with its deposit receipt", async () => {
  const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
  await cashOut(port);
  await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
  const account = within(screen.getByRole("group", { name: "Payout account" }));
  fireEvent.change(account.getByLabelText(/Your own .* account/), { target: { value: PAYEE } });
  fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
  await waitFor(() => expect(port.signed).toHaveLength(2), WAIT);
  await screen.findByText("Finding a buyer", {}, WAIT);
  check("cashoutOrder");
});
