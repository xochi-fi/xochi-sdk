/**
 * Every recorded Candidate D state fits a phone's /trade page with the host's
 * analytics bar up (owner rule: nothing scrolls). The host leaves the frame
 * the window less its 45 px header and its 53 px bar (xochi launch.css and
 * storage-notice.css): 542 px at 360 x 640 and 569 px at 375 x 667, for a
 * frame 16 px narrower than the window (its 8 px gutters).
 *
 * Each page renders as the frame does on /trade: the shipped stylesheet, the
 * host's wallet chip gone (the host owns it), overlays (pickers, sheets) left
 * out, since they size to the visible part of the frame instead. Swap states
 * also run with the host's Trust row, which staging shows; Buy, Cash out and
 * Transfer flow states run inside the Buy page's card, as the widget nests
 * them. An open (i) panel in Buy's steps must stay inside the frame and above
 * the step's main button. In a quote, "Payment" keeps its line, and the (i)
 * nearest the main button keeps 43.75 px to tap (Transfer's recorded quotes
 * show both faults).
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function stylesheet(file: string): string {
  return readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_, path: string) =>
    stylesheet(resolve(dirname(file), path)),
  );
}

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the phone fit check");
}

const fixture = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(SRC, `test/fixtures/${name}.json`), "utf8")) as Record<
    string,
    string
  >;

/** The window, the frame inside its gutters, and what the host leaves the frame. */
const PHONES = [
  { name: "360x640", frame: 344, budget: 640 - 45 - 53 },
  { name: "375x667", frame: 359, budget: 667 - 45 - 53 },
] as const;

/** The embed's default frame in a 1280 x 720 window, which leaves it 629 px. */
const DESKTOP = { name: "1280x720", frame: 460, budget: 629 } as const;

/** Sheets over the page: they size to the visible frame, not the page. */
const OVERLAY_PAGES = new Set(["page:cashoutRails", "page:tokenPicker", "page:walletPicker"]);

/**
 * Over the frame since before Trade's slider, its fix not chosen yet (item
 * 749); candidateDSweep.browser.test.tsx holds it at its height until then.
 */
const OVER = new Set(["page:swapDeclined"]);

type Page = {
  name: string;
  body: string;
  /** Replace the Buy page's card content with this markup (or its `selector` part). */
  card?: { html: string; selector: string | null };
  /** Add this markup's Trust row to the settlement line. */
  trust?: string;
};

function pages(): Page[] {
  const sweep = fixture("candidate-d-sweep-dom");
  const all: Page[] = [];
  for (const [name, body] of Object.entries(sweep))
    if (!OVERLAY_PAGES.has(`page:${name}`) && !OVER.has(`page:${name}`))
      all.push({ name: `page:${name}`, body });
  // A firm long-tail sale: production's page on a phone, staging's on a desktop.
  const sale = fixture("magic-sale-dom").quoted;
  all.push({ name: "sale", body: sale });
  all.push({ name: "desktop:sale", body: sale, trust: sweep.trustRows });
  // Its flagged fee at thirteen 9s, on two lines beside a word that takes one.
  const figure = "1.85%</dd>";
  if (!sale.includes(figure)) throw new Error("the sale's flagged fee is not 1.85%");
  all.push({
    name: "saleNines",
    body: sale.replace(figure, "~$5,999,399,999,999.99 (60.00%)</dd>"),
  });
  // Transfer's quote: an approval beside "Payment"; the fee breakdown's (i) last.
  for (const [name, body] of Object.entries(fixture("transfer-quote-dom")))
    all.push({ name: `transferQuote:${name}`, body });
  for (const [name, body] of Object.entries(fixture("ramp-fit-dom")))
    all.push({ name: `cash:${name}`, body });
  for (const [name, body] of Object.entries(fixture("candidate-d-other-dom")))
    if (!["receipt", "toast", "wrap"].includes(name))
      all.push({
        name: `other:${name}`,
        body: `<main class="launch-screen launch-screen--full">${body}</main>`,
      });
  for (const name of ["swap", "swapQuoted", "swapQuotedTall", "wrongChain", "stealthGuidance"])
    all.push({ name: `trust:${name}`, body: sweep[name], trust: sweep.trustRows });
  for (const [name, html] of Object.entries(fixture("ramp-fit-buy-dom")))
    all.push({ name: `buy:${name}`, body: sweep.buy, card: { html, selector: null } });
  for (const [name, html] of Object.entries(fixture("flow-states-buy-dom")))
    all.push({ name: `buyflow:${name}`, body: sweep.buy, card: { html, selector: ".send-card" } });
  for (const [name, html] of Object.entries(fixture("flow-states-dom"))) {
    // Transfer's and Receive's recorded pages carry their own bars: as recorded.
    if (/^(transfer|receive)/.test(name)) all.push({ name: `flow:${name}`, body: html });
    else if (/^(cash|move)/.test(name))
      all.push({ name: `flow:${name}`, body: sweep.buy, card: { html, selector: ".send-card" } });
  }
  return all;
}

describe.skipIf(!available)("Candidate D fits a phone's /trade page", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    ...PHONES.map((phone) => ({ ...phone, what: "every state", only: /^(?!desktop:)/ })),
    { ...DESKTOP, what: "a quoted sale", only: /^desktop:/ },
  ])("$what at $name, under the host's header and bar", async (phone) => {
    const context = await browser.newContext({
      viewport: { width: phone.frame, height: phone.budget },
    });
    const over: string[] = [];
    try {
      for (const page of pages().filter(({ name }) => phone.only.test(name))) {
        const tab = await context.newPage();
        await tab.setContent(
          `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}</style>` +
            `</head><body style="margin:0"><div id="root">${page.body}</div></body></html>`,
        );
        const { height, misplaced } = await tab.evaluate(({ card, trust }) => {
          const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
          if (trust !== undefined) {
            const row = parse(trust).querySelector(".trust-order-row");
            const settlement = document.querySelector(".trade-settlement");
            if (row && settlement && !settlement.querySelector(".trust-order-row"))
              settlement.appendChild(document.importNode(row, true));
          }
          if (card !== undefined) {
            const target = document.querySelector(".launch-screen > .widget-panel .send-card");
            if (target === null) throw new Error("no card in the Buy page");
            const doc = parse(card.html);
            const part = card.selector === null ? doc.body : doc.querySelector(card.selector);
            if (part === null) throw new Error(`no ${card.selector} in the recorded state`);
            target.innerHTML = part.innerHTML;
          }
          for (const chip of document.querySelectorAll(".account-chip, .connect-wallet-btn"))
            chip.remove();
          // On Transfer's quote page the widget's own wallet is on the From line.
          for (const card of document.querySelectorAll(".trade-card--own-wallet"))
            card.classList.remove("trade-card--own-wallet");
          for (const overlay of document.querySelectorAll(".prefs-overlay")) overlay.remove();
          // An open (i) panel stays inside the frame and off the main button below it.
          const panel = Array.from(
            document.querySelectorAll<HTMLElement>(".info-popover__panel:not([hidden])"),
          ).find((element) => element.closest(".onramp-steps") !== null);
          const main = document.querySelector(".onramp-steps .send-cta");
          let misplaced: string | undefined;
          if (panel) {
            const r = panel.getBoundingClientRect();
            const below = main?.getBoundingClientRect().top ?? Infinity;
            if (r.top < 0 || r.right > innerWidth || r.left < 0 || r.bottom > below)
              misplaced = `panel ${Math.round(r.top)}..${Math.round(r.bottom)}, button at ${Math.round(below)}`;
          }
          const payment = document.querySelector(".cd-quote__row--payment dt");
          if (payment !== null) {
            const text = document.createRange();
            text.selectNodeContents(payment);
            const lines = new Set(Array.from(text.getClientRects(), (r) => Math.round(r.top)));
            if (lines.size > 1) misplaced = "breaks the word Payment";
          }
          const high = document.querySelector(".cd-quote__row .cd-quote__warn-word");
          if (high !== null && high.getBoundingClientRect().height > 20)
            misplaced = "breaks the word High";
          const info = Array.from(document.querySelectorAll(".cd-quote .cd-info")).at(-1);
          if (info !== undefined) {
            // The card slides in: measured where it comes to rest.
            for (const slide of document.getAnimations()) slide.finish();
            info.scrollIntoView({ block: "center" });
            const r = info.getBoundingClientRect();
            const middle = r.top + r.height / 2;
            let taps = 0;
            for (let y = middle - 40; y < middle + 40; y += 0.25)
              if (info.contains(document.elementFromPoint(r.left + r.width / 2, y))) taps += 0.25;
            if (taps < 43.75) misplaced = `(i) ${taps} px to tap`;
          }
          return {
            height: Math.ceil(document.getElementById("root")!.getBoundingClientRect().height),
            misplaced,
          };
        }, page);
        if (height > phone.budget) over.push(`${page.name} ${height} px`);
        if (misplaced) over.push(`${page.name} ${misplaced}`);
        await tab.close();
      }
    } finally {
      await context.close();
    }
    expect(over, `over ${phone.budget} px`).toEqual([]);
  });
});
