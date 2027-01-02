// @vitest-environment jsdom

/**
 * An amount the venue refuses as too small, in the Candidate D look, as Trade
 * renders it, kept in `test/fixtures/refused-fit-dom.json` for the fit check
 * (`refusedFit.browser.test.tsx`), on Swap and on Transfer. The three answers
 * the Worker sends: the solver refuses (both figures), the Worker holds a fee
 * over 1.5% (the minimum alone), no figure at all. The first one in both wallet
 * modes (the widget's own wallet button, and the host's), as Transfer's quote
 * page is; and the high-fee review a small transfer can be accepted on. The
 * client's own strict wire schema reads every answer, so a made-up field fails
 * here.
 * `UPDATE_FIXTURES=1 npx vitest run src/pages/trade/refusedFitDom.test.tsx`
 * rewrites it.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QuoteResponseSchema, SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { configureWidget } from "../../config.js";
import { intentAPI } from "../../lib/intentAPI.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { clearWalletSession } from "../../lib/walletSession.js";
import { quoteWire } from "../../test/intentHarness.js";
import { testBudget, WAIT } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderAfterPublicSwitch } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/refused-fit-dom.json");
const update = process.env.UPDATE_FIXTURES === "1";
const captured: Record<string, string> = {};
const META = `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`;

const HOST_WALLET = {
  walletUi: () => "host" as const,
  requestConnect: () => undefined,
  onWalletUi: () => () => undefined,
};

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

/** An answer the venue could send: the client's strict schema reads it. */
const wire = (over: Record<string, unknown>) => {
  const body: unknown = JSON.parse(JSON.stringify(quoteWire(over)));
  QuoteResponseSchema.parse(body);
  return body;
};
const REFUSED = {
  can_solve: false,
  to_amount: undefined,
  min_to_amount: undefined,
  settlement_options: [],
  error: "Amount too small for this route.",
  error_category: "amount_too_small",
};
// The cost to fill, and the order it is 1.5% of, up to a whole dollar.
const COST = 0.2203;
const MINIMUM = Math.ceil(COST / 0.015);
const SOLVER_REFUSES = { ...REFUSED, minimum_amount_usd: MINIMUM, min_fillable_usd: COST };
const FEE_HELD = { ...REFUSED, minimum_amount_usd: MINIMUM };

async function open(
  quote: Record<string, unknown>,
  host: boolean,
  connected = true,
): Promise<void> {
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/intent/quote": {
        answer: (request) =>
          wire({ ...quote, from_amount: (request as { from_amount: string }).from_amount }),
      },
    }),
  );
  await renderAfterPublicSwitch(
    <Trade
      look={FULL_LOOK}
      hostConnection={host ? HOST_WALLET : null}
      enableHighFeeAcknowledgement
    />,
    connected ? { connected, walletChainId: 8453, tokenBalance: 5_000_000_000n } : {},
  );
  if (connected)
    await waitFor(() => expect(document.querySelector(".cd-balance")).not.toBeNull(), WAIT);
}

async function swap(
  quote: Record<string, unknown>,
  host: boolean,
  until: string,
  connected = true,
): Promise<void> {
  await open(quote, host, connected);
  fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "10" } });
  await waitFor(() => expect(document.querySelector(until)).not.toBeNull(), WAIT);
}

async function transfer(
  quote: Record<string, unknown>,
  host: boolean,
  until: string,
): Promise<void> {
  await open(quote, host);
  const sections = within(screen.getByRole("tablist", { name: "Widget sections" }));
  fireEvent.click(sections.getByRole("tab", { name: /^Transfer/ }));
  const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
  fireEvent.change(form.getByLabelText("Amount"), { target: { value: "10" } });
  fireEvent.change(form.getByLabelText("To"), { target: { value: META } });
  const send = form.getByRole<HTMLButtonElement>("button", { name: "Send" });
  await waitFor(() => expect(send.disabled).toBe(false), WAIT);
  fireEvent.click(send);
  await screen.findByRole("region", { name: "Send quote" }, WAIT);
  await waitFor(() => expect(document.querySelector(until)).not.toBeNull(), WAIT);
}

const WALLETS = [
  ["own", false],
  ["host", true],
] as const;

const CASES = [
  ["solverRefuses:own", SOLVER_REFUSES, false],
  ["solverRefuses:host", SOLVER_REFUSES, true],
  ["feeHeld:own", FEE_HELD, false],
  ["noFigure:own", REFUSED, false],
] as const;

it.each(CASES)("matches Swap's refusal, %s wallet", async (name, answer, host) => {
  await swap(answer, host, ".decline-guidance");
  check(`swap:${name}`);
});

it("matches Swap's refusal before a wallet connects, its increase in the message", async () => {
  await swap(SOLVER_REFUSES, false, ".decline-guidance", false);
  check("swap:solverRefuses:none");
});

it.each(CASES)("matches Transfer's refusal, %s wallet", async (name, answer, host) => {
  await transfer(answer, host, ".decline-guidance");
  check(`transfer:${name}`);
});

it.each(WALLETS)("matches Transfer's quote, %s wallet", async (name, host) => {
  await transfer(
    {
      to_amount: "9950000",
      min_to_amount: "9900000",
      cost_bps: 22,
      settlement_options: [{ type: "stealth", available: true }],
      claim_info: { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 },
    },
    host,
    ".cd-quote",
  );
  check(`quote:${name}`);
});

it("matches a high fee to sign in for", async () => {
  await swap(
    {
      can_solve: false,
      to_amount: "9700000",
      min_to_amount: "9600000",
      estimated_gas_cost: "0.05",
      cost_bps: 250,
      fee_denomination: "origin",
      settlement_options: [],
      error: "Amount too small for this route.",
      error_category: "amount_too_small",
      high_fee_acknowledgement_required: true,
    },
    false,
    ".high-fee-review__action.btn--primary",
  );
  check("highFee");
});
