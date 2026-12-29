// @vitest-environment jsdom

/**
 * Transfer's quote in the Candidate D look, as Trade renders it, kept in
 * `test/fixtures/transfer-quote-dom.json` for the phone fit check
 * (`test/phoneFit.browser.test.tsx`): one with an approval to pay, whose words
 * share the line of "Payment", and a Stealth one with the fee breakdown, whose
 * last (i) stands nearest the main button.
 * `UPDATE_FIXTURES=1 npx vitest run src/pages/trade/transferQuoteDom.test.tsx`
 * rewrites it.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { computeIntentIdHash, PERMIT2_ADDRESS, PERMIT2_TYPES } from "@xochi/signer";
import { configureWidget } from "../../config.js";
import { intentAPI } from "../../lib/intentAPI.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { clearWalletSession } from "../../lib/walletSession.js";
import { quoteWire } from "../../test/intentHarness.js";
import { testBudget, WAIT } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { findTokenBySymbol } from "./config.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderTrade } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/transfer-quote-dom.json");
const update = process.env.UPDATE_FIXTURES === "1";
const captured: Record<string, string> = {};
const META = `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`;

/** React's ids renumbered by first appearance (they count every useId). */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify(captured, null, 2)}\n`);
});

/** 20 USDC from Base through Transfer, `quote` its answer, up to the quote's lines. */
async function transferQuote(quote: Record<string, unknown>): Promise<void> {
  vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { answer: () => quoteWire(quote) } }));
  await renderTrade(<Trade look={FULL_LOOK} />, {
    connected: true,
    walletChainId: 8453,
    tokenBalance: 125_430_000n,
  });
  const sections = within(screen.getByRole("tablist", { name: "Widget sections" }));
  fireEvent.click(sections.getByRole("tab", { name: /^Transfer/ }));
  const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
  fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
  fireEvent.change(form.getByLabelText("To"), { target: { value: META } });
  const send = form.getByRole<HTMLButtonElement>("button", { name: "Send" });
  await waitFor(() => expect(send.disabled).toBe(false), WAIT);
  fireEvent.click(send);
  await screen.findByRole("region", { name: "Send quote" }, WAIT);
  await waitFor(() => expect(document.querySelector(".cd-quote")).not.toBeNull(), WAIT);
}

function check(name: string): void {
  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  captured[name] = copy.innerHTML
    .replace(/New quote in \d+s/g, "New quote in 30s")
    .replace(/↻ \d+s/g, "↻ 30s")
    .replace(/<span aria-hidden="true">\d+s<\/span>/g, '<span aria-hidden="true">30s</span>')
    .replace(/New (quote|price) in \d+ seconds?/g, "New $1 in 30 seconds")
    .replace(/stroke-dasharray="[\d.]+ 28.3"/g, 'stroke-dasharray="20.00 28.3"');
  if (!update)
    expect(withIds(captured[name])).toBe(withIds(JSON.parse(readFileSync(FIXTURE, "utf8"))[name]));
}

const STEALTH = {
  to_amount: "19900000",
  min_to_amount: "19800000",
  cost_bps: 22,
  settlement_options: [{ type: "stealth", available: true }],
  claim_info: { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 },
};

it("matches a quote with an approval to pay", async () => {
  const deadline = Math.floor(Date.now() / 1000) + 300;
  const orderId = computeIntentIdHash(String(quoteWire().intent_id));
  await transferQuote({
    ...STEALTH,
    payment_method: "permit2",
    // A pull to sign beside the order: "Gas for an approval · 2 signatures".
    pull_authorization: {
      primaryType: "PermitWitnessTransferFrom",
      types: PERMIT2_TYPES,
      domain: { name: "Permit2", chainId: 8453, verifyingContract: PERMIT2_ADDRESS },
      message: {
        permitted: { token: findTokenBySymbol(8453, "USDC")!.address, amount: "20000000" },
        spender: "0xE9B020941015e428876f60C1979B3fc2A38a2f53",
        nonce: "1",
        deadline,
        witness: { orderId },
      },
    },
  });
  // The harness answers every allowance read with zero.
  await screen.findByText(/^Gas for an approval .* 2 signatures$/, {}, WAIT);
  check("approval");
});

it("matches a Stealth quote with its fee breakdown", async () => {
  await transferQuote({
    ...STEALTH,
    fee_denomination: "origin",
    fee_breakdown: {
      tier: "standard",
      asset_class: "stable",
      gas_floor: { amount: "0", usd: "0.00" },
      solver_fee_bps: 10,
      solver_fee: "20000",
      price_impact_bps: 0,
      price_impact: "0",
      venue_fee_bps: 12,
      venue_fee: "24000",
      routing_fee_bps: 0,
      routing_fee: "0",
      total_bps: 22,
      total_fee: "44000",
      total_usd: "0.04",
      surplus_share_pct: 50,
    },
  });
  await waitFor(() => expect(document.querySelector(".cd-quote .cd-info")).not.toBeNull(), WAIT);
  check("stealthFees");
});
