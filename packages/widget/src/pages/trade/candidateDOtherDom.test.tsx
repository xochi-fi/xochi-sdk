// @vitest-environment jsdom

/**
 * The other tabs in the Candidate D look (D9, tokens only), as the real
 * widget renders them, kept in `test/fixtures/candidate-d-other-dom.json` for
 * the Chromium layout suite (candidateDOther.browser.test.tsx): the shown
 * tab panel with its hidden parts dropped, and the receipt and toasts.
 * Fails when the fixture is stale (React ids canonicalised);
 * `UPDATE_FIXTURES=1 npx vitest run src/pages/trade/candidateDOtherDom.test.tsx`
 * rewrites the states that ran and keeps the others.
 *
 * States: Ramp's Buy and Cash out, Transfer, Claim, Activity (connected), a
 * swap receipt (SwapResult in the flow modal's frame) and two toasts.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { useEffect } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { SwapResult } from "../../components/swap-flow/SwapResult.js";
import { ToastProvider, useToast } from "../../components/Toast.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 2 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/candidate-d-other-dom.json");
type State = "buy" | "cashout" | "transfer" | "claim" | "activity" | "receipt" | "toast";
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
  intentAPI.clearQuoteCache();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

/** React's ids renumbered by first appearance (they count every useId). */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

const check = (state: State, element: Element | null): void => {
  if (!element) throw new Error(`nothing to capture for ${state}`);
  const copy = element.cloneNode(true) as Element;
  for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  for (const styled of Array.from(copy.querySelectorAll<HTMLElement>("[style]")))
    if (styled.getAttribute("style")?.includes("url(")) styled.removeAttribute("style");
  captured[state] = copy.outerHTML;
  if (!update) expect(withIds(captured[state])).toBe(withIds(stored[state] ?? ""));
};

const bar = (): HTMLElement => screen.getByRole("tablist", { name: "Widget sections" });
const shownPanel = (): Element | null =>
  document.querySelector('.launch-screen > [role="tabpanel"]:not([hidden])');

const open = async (entry: string, connected = false): Promise<void> => {
  await renderTrade(<Trade look={FULL_LOOK} />, { connected });
  await act(async () => {
    fireEvent.click(within(bar()).getByRole("tab", { name: entry }));
  });
};

function Toasts() {
  const { showToast } = useToast();
  useEffect(() => {
    showToast("Address copied", "success");
    showToast("Couldn't reach the network. Try again.", "error");
  }, [showToast]);
  return null;
}

describe("Candidate D other tabs fixture", () => {
  it("matches Ramp's Buy", async () => {
    await open("Ramp");
    check("buy", shownPanel());
  });

  it("matches Ramp's Cash out", async () => {
    await open("Ramp");
    const ramp = screen.getByRole("tablist", { name: "Ramp" });
    await act(async () => {
      fireEvent.click(within(ramp).getByRole("tab", { name: "Cash out" }));
    });
    check("cashout", shownPanel());
  });

  it("matches Transfer", async () => {
    await open("Transfer");
    check("transfer", shownPanel());
  });

  it("matches Claim", async () => {
    await open("Claim", true);
    check("claim", shownPanel());
  });

  it("matches Activity", async () => {
    await open("Activity", true);
    await screen.findByRole("tab", { name: "Activity", selected: true }, WAIT);
    check("activity", shownPanel());
  });

  it("matches a swap receipt", () => {
    render(
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Swap">
        <div className="modal-content swap-flow-modal swap-flow-modal--done">
          <SwapResult
            variant="success"
            fromChainId={8453}
            toChainId={42161}
            isCrossChain
            txHash={`0x${"ab".repeat(32)}`}
            receivedAmount="19.9"
            toSymbol="USDC"
            fillMs={12_000}
            onRetry={() => undefined}
            onClose={() => undefined}
          />
        </div>
      </div>,
    );
    check("receipt", document.querySelector(".modal-overlay"));
  });

  it("matches toasts", async () => {
    render(
      <ToastProvider>
        <Toasts />
      </ToastProvider>,
    );
    await screen.findAllByRole("alert");
    check("toast", document.querySelector(".toast-container"));
  });
});
