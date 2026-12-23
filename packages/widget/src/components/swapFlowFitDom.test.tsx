// @vitest-environment jsdom

/**
 * The confirm sheet of the swap flow modal, as the widget renders it, kept in
 * `test/fixtures/swap-flow-confirm-dom.json` for the Chromium fit suite
 * (swapFlowFit.browser.test.tsx): the flow modal's frame and header (as
 * SwapFlowModal draws them) around the real TransactionPreview of a Stealth
 * swap to a meta-address recipient that needs a Permit2 approval first, the
 * tallest confirm the staging report measured (item 461: 728 px).
 * Fails when the fixture is stale (React ids canonicalised);
 * `UPDATE_FIXTURES=1 npx vitest run src/components/swapFlowFitDom.test.tsx`
 * rewrites it.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { mapQuoteResponse, QuoteResponseSchema } from "@xochi/client";
import { TransactionPreview } from "./TransactionPreview.js";
import { apiStub, renderTrade } from "../pages/trade/harness.js";
import { quoteWire } from "../test/intentHarness.js";

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/swap-flow-confirm-dom.json");
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as { confirm?: string };
const update = process.env.UPDATE_FIXTURES === "1";
let captured = "";

const quote = mapQuoteResponse(
  QuoteResponseSchema.parse(
    quoteWire({ to_amount: "49599100", min_to_amount: "49350000", payment_method: "permit2" }),
  ),
);

beforeEach(() => {
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ confirm: captured }, null, 2)}\n`);
});

/** React's ids renumbered by first appearance (they count every useId). */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

describe("swap flow confirm sheet markup", () => {
  it("matches the stored fixture", async () => {
    await renderTrade(
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Confirm swap">
        <div className="modal-content swap-flow-modal swap-flow-modal--confirm">
          <div className="modal-header">
            <h3 className="modal-title">Swap to st:eth:0x034cf7…b62aaa</h3>
            <button className="modal-close" aria-label="Close">
              <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor">
                <path d="M2 2l8 8M10 2l-8 8" />
              </svg>
            </button>
          </div>
          <p className="swap-recipient-flow">
            Funds land at a one-time stealth address controlled by st:eth:0x034cf7…b62aaa’s keys.
          </p>
          <TransactionPreview
            quote={{ ...quote, paymentMethod: "permit2" }}
            fromAmount="50000000"
            fromSymbol="USDC"
            fromDecimals={6}
            toSymbol="USDC"
            toDecimals={6}
            fromChainId={8453}
            toChainId={1}
            destination={{ type: "stealth", shielded: false }}
            onConfirm={() => {}}
            onCancel={() => {}}
            isLoading={false}
            permitType="permit2"
            approval="required"
            approvalMayNeedReset={false}
            unlimitedApproval
            setUnlimitedApproval={() => {}}
            quoteExpiresIn={278}
          />
        </div>
      </div>,
    );
    const sheet = document.querySelector(".modal-overlay");
    if (!sheet) throw new Error("confirm sheet not rendered");
    const copy = sheet.cloneNode(true) as Element;
    for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
    captured = copy.outerHTML;
    expect(
      copy.querySelector(".modal-actions .modal-btn--confirm")?.getAttribute("aria-label"),
    ).toBe("Confirm swap");
    if (!update) expect(withIds(captured)).toBe(withIds(stored.confirm ?? ""));
  });
});
