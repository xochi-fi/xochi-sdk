/**
 * The Candidate D hardening sweep (Playwright Chromium, the shipped
 * stylesheet): every page and sub-page of the look as the real components
 * render it, from every Candidate D fixture: the whole widget per tab
 * (`candidate-d-sweep-dom.json`: Swap with and without a quote and its token
 * picker, Swap with the Stealth destination guidance and with the wallet on an
 * unsupported network, Ramp's Buy and Cash out (with its payout rails too),
 * Transfer and its send quote, Claim,
 * Activity with twelve rows and one expanded, the Trust row in each state,
 * Ramp's hold-to-confirm, setup, Seller Autopilot and order states,
 * the Trust picker three ways),
 * the swap card's states, the token and network pickers, the recipient menu
 * and sheets, the wallet sheet, the quote rows, and the other tabs' dense
 * states (claims, toasts, the Wrap modal, the receipt). At 440 and 360 px
 * and a 360 px widget at 125 % (288 CSS px), in the dim, light and dark (high
 * contrast) themes, each page is audited:
 *   - nothing scrolls sideways;
 *   - no text under 11 px (a field's value included); nothing in uppercase,
 *     with no exceptions;
 *   - every control (buttons, links, fields, summaries, tabs, radios,
 *     options, menu items, and an element whose tap shows its tip) takes the hit along 44 px through its centre,
 *     down and across (its box, or a strip past it, as tap-targets.css);
 *   - every piece of text, a field's value (typed or served, read-only
 *     included) and an empty field's placeholder, reads 4.5:1 on what it
 *     sits on (3:1 at 24 px, or 18.66 px bold), its fills and its
 *     ancestors' laid over the page and faded by any opacity. A disabled
 *     control is exempt (WCAG 1.4.3), as is text the audit cannot place on a
 *     plain fill (an image behind it), which it counts and must stay rare;
 *   - Activity's chain logos keep a 3:1 edge, and every Trust stamp's stroke
 *     reads 3:1 on what it sits on, faded by any opacity (non-text contrast);
 *   - the Trust row's states carry no colour but the expiring warning: on
 *     every row that is not expiring, the stamp and the word have no hue
 *     (OKLCH chroma under 0.03; the look's warm neutrals measure about 0.01,
 *     any hue in its palette 0.08 or more).
 * The per-surface suites (candidateD*.browser.test.tsx) keep their own
 * checks; this one holds the whole look to the same bar.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D sweep");
}

const fixture = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(SRC, `test/fixtures/${name}.json`), "utf8")) as Record<
    string,
    string
  >;

const MAIN = '<main class="launch-screen launch-screen--full">';
/** Over an empty widget frame: a sub-page, modal or toast portaled to <body>. */
const over = (html: string) => `${MAIN}</main>${html}`;
/** Inside the frame: a tab panel's own markup. */
const inside = (html: string) => `${MAIN}${html}</main>`;

/** Every page of the look, each as the body its own suite renders. */
function pages(): { name: string; body: string; tall: boolean }[] {
  const all: { name: string; body: string; tall: boolean }[] = [];
  for (const [name, html] of Object.entries(fixture("candidate-d-sweep-dom")))
    all.push({ name: `page:${name}`, body: html, tall: true });
  for (const [name, html] of Object.entries(fixture("candidate-d-swap-dom")))
    all.push({
      name: `swap:${name}`,
      body: inside(
        `<div class="widget-panel" role="tabpanel"><div class="trade-card">` +
          `<div class="trade-card__body">${html}</div></div></div>`,
      ),
      tall: false,
    });
  for (const [name, html] of Object.entries(fixture("candidate-d-picker-dom")))
    all.push({ name: `picker:${name}`, body: over(html), tall: false });
  for (const [name, html] of Object.entries(fixture("candidate-d-sheets-dom")))
    all.push({
      name: `sheets:${name}`,
      body: name.startsWith("menu")
        ? inside(
            `<div class="widget-panel" role="tabpanel"><div class="trade-card">` +
              `<div class="trade-card__body">${html}</div></div></div>`,
          )
        : name === "quote"
          ? inside(`<div class="widget-panel" role="tabpanel">${html}</div>`)
          : over(html),
      tall: false,
    });
  // Ramp's Buy and Cash out states (rampFit*Dom.test.tsx): Cash out's are
  // whole pages; Buy's are its section, audited inside the frame.
  for (const [name, html] of Object.entries(fixture("ramp-fit-dom")))
    all.push({ name: `ramp:${name}`, body: html, tall: true });
  for (const [name, html] of Object.entries(fixture("ramp-fit-buy-dom")))
    all.push({
      name: `ramp:${name}`,
      body: inside(
        `<div class="widget-panel" role="tabpanel"><div class="send-card">${html}</div></div>`,
      ),
      tall: true,
    });
  for (const [name, html] of Object.entries(fixture("candidate-d-other-dom")))
    all.push({
      name: `other:${name}`,
      body: ["receipt", "toast", "wrap"].includes(name) ? over(html) : inside(html),
      tall: true,
    });
  // The order screens (flowStates*Dom.test.tsx), each its own whole page.
  for (const name of ["flow-states-dom", "flow-states-buy-dom"])
    for (const [state, html] of Object.entries(fixture(name)))
      all.push({ name: `flow:${state}`, body: html, tall: true });
  return all;
}

const PAGES = pages();
const WIDTHS = [440, 360, 288] as const;
const THEMES = ["dim", "light", "dark"] as const;

const TARGETS = [
  "button",
  "a[href]",
  'input:not([type="hidden"]):not([readonly][tabindex="-1"])',
  "select",
  "textarea",
  "summary",
  '[role="tab"]',
  '[role="radio"]',
  '[role="option"]',
  '[role="gridcell"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  // A tap that reveals a tip (Activity's route) is a target too.
  '[data-tip-touch="on"]',
].join(", ");

describe.skipIf(!available)("Candidate D sweep", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it("covers every Candidate D fixture", () => {
    expect(PAGES.length).toBeGreaterThanOrEqual(44);
    expect(
      PAGES.filter((page) => page.name.startsWith("page:"))
        .map((p) => p.name)
        .sort(),
    ).toEqual(
      [
        "page:swap",
        "page:walletPicker",
        "page:swapQuoted",
        "page:swapQuotedTall",
        "page:swapDeclined",
        "page:swapUnderMinimum",
        "page:swapShielded",
        "page:swapShieldedShort",
        "page:swapShieldedLoss",
        "page:tokenPicker",
        "page:buy",
        "page:cashout",
        "page:cashoutRails",
        "page:stealthGuidance",
        "page:wrongChain",
        "page:transfer",
        "page:transferBalance",
        "page:transferNotices",
        "page:transferAddressOnly",
        "page:transferStealthOffer",
        "page:transferUnavailable",
        "page:transferRecents",
        "page:transferLongName",
        "page:transferInvited",
        "page:transferNoRoute",
        "page:transferStealthPaste",
        "page:transferRetryAsk",
        "page:transferRetryAddress",
        "page:transferRetryInvited",
        "page:sendQuote",
        "page:sendShielded",
        "page:claim",
        "page:activity",
        "page:trustRows",
        "page:trustNone",
        "page:trustProof",
        "page:trustWorld",
      ].sort(),
    );
  });

  // The section bar is the shown panel's width on every tab, at desktop
  // widths too: a quoted Swap left behind (Ramp shows the Trade panel's other
  // mode; Activity hides the Trade panel) never widens the bar alone (review
  // B2). Each tab page, and the quoted Swap with Ramp's or Activity's panel
  // shown in its place.
  it.each(
    ["swap", "swapQuoted", "buy", "cashout", "transfer", "sendQuote", "claim", "activity"]
      .flatMap((name) =>
        [1440, 1280, 390].map((width) => ({ name, width, swapTo: null as string | null })),
      )
      .concat(
        [1440, 1280].flatMap((width) => [
          { name: "swapQuoted", width, swapTo: "activity" },
          { name: "swapQuoted", width, swapTo: "ramp" },
        ]),
      ),
  )(
    "keeps the bar the panel's width: $name at $width px (shown: $swapTo)",
    async ({ name, width, swapTo }) => {
      const body = PAGES.find((candidate) => candidate.name === `page:${name}`)?.body;
      if (body === undefined) throw new Error(`no fixture ${name}`);
      const context = await browser.newContext({ viewport: { width, height: 1200 } });
      const tab = await context.newPage();
      await tab.setContent(
        `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}</style>` +
          `</head><body style="margin:0">${body}</body></html>`,
      );
      const widths = await tab.evaluate((shown) => {
        const screen = document.querySelector(".launch-screen");
        if (screen === null) throw new Error("no launch screen");
        const panels = Array.from(screen.querySelectorAll<HTMLElement>(":scope > .widget-panel"));
        if (shown !== null) {
          const trade = panels.find((panel) => panel.querySelector(".trade-card") !== null);
          if (trade === undefined) throw new Error("no trade panel");
          // A split body left in the hidden Swap (classic's wide receipt) must
          // not widen the bar either: the selector that once did (launch.css).
          trade.querySelector(".trade-card__body")?.classList.add("trade-card__body--split");
          if (shown === "activity") {
            // Activity chosen: the Trade panel (quoted Swap inside) is hidden.
            trade.hidden = true;
            // Activity's panel mounts on first selection: one of its own.
            const other =
              panels.find((panel) => panel !== trade) ??
              screen.appendChild(
                Object.assign(document.createElement("div"), {
                  className: "widget-panel",
                  textContent: "Activity",
                }),
              );
            other.hidden = false;
          } else {
            // Ramp chosen: the Trade panel shows, its Swap mode panel hidden.
            const swap = trade.querySelector<HTMLElement>(".widget-panel:has(.trade-card)");
            if (swap !== null) swap.hidden = true;
          }
        }
        const bar = screen.querySelector<HTMLElement>(":scope > .widget-bar");
        const panel = Array.from(
          screen.querySelectorAll<HTMLElement>(":scope > .widget-panel"),
        ).find((candidate) => !candidate.hidden);
        return {
          bar: bar?.getBoundingClientRect().width ?? null,
          panel: panel?.getBoundingClientRect().width ?? null,
        };
      }, swapTo);
      expect(widths.bar).not.toBeNull();
      expect(Math.abs((widths.bar ?? 0) - (widths.panel ?? -1))).toBeLessThanOrEqual(0.5);
      expect(widths.panel).toBeLessThanOrEqual(440);
      await context.close();
    },
  );

  // A quoted Swap fits a 1280x720 desktop under xochi's /trade header (review
  // round 3 NIT 3): the frame starts 83 px down and the host pads 8 px under
  // it, so the widget has 629 px. The tallest quote (graded fees, the
  // stablecoin shortfall paragraph, an over-the-balance note) included, in a
  // page's whole width and in the embed's default frame (460 px). At 344 wide
  // it fits a phone's 542 px frame (item 749). The recorded pages have no Trust
  // row; the site's has one, so the recorded one goes in where the panel puts
  // it, and the shipped font sets the text (a fallback wraps lines it does not).
  const fonts = readFileSync(resolve(SRC, "styles/fonts.css"), "utf8").replace(
    /url\("(\.\.\/assets\/fonts\/[^"?]+)[^"]*"\)/g,
    (_, file: string) =>
      `url(data:font/woff2;base64,${readFileSync(resolve(SRC, "styles", file), "base64")})`,
  );
  it.each([320, 344, 460])(
    "keeps Max in the message, clear of its words (%i px)",
    async (width) => {
      const body = PAGES.find((candidate) => candidate.name === "page:swapDeclined")?.body;
      const context = await browser.newContext({ viewport: { width, height: 1600 } });
      const tab = await context.newPage();
      await tab.setContent(
        `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}${fonts}</style>` +
          `</head><body style="margin:0">${body}</body></html>`,
      );
      await tab.evaluate(() => document.fonts.ready.then(() => undefined));
      const found = await tab.evaluate(() => {
        const rect = (selector: string) =>
          document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
        const [max, box] = [rect(".error-display > .cd-chip"), rect(".error-display")];
        const lines = Array.from(document.querySelectorAll(".error-text > *"), (line) => {
          const range = document.createRange();
          range.selectNodeContents(line);
          return Array.from(range.getClientRects());
        }).flat();
        return {
          inside: max.width > 0 && max.right <= box.right && max.bottom <= box.bottom,
          over: lines.filter(
            (l) =>
              l.left < max.right && max.left < l.right && l.top < max.bottom && max.top < l.bottom,
          ).length,
        };
      });
      await context.close();
      expect(found).toEqual({ inside: true, over: 0 });
    },
  );

  it.each([
    // Less 26 px for the Rate row it has where no market price is known.
    ["swapQuoted", 1280, 603],
    ["swapQuotedTall", 1280, 629],
    ["swapDeclined", 1280, 629],
    ["swapUnderMinimum", 1280, 629],
    ["swapShielded", 1280, 629],
    ["swapShieldedShort", 1280, 629],
    ["swapShieldedLoss", 1280, 629],
    ["swapQuoted", 460, 603],
    ["swapQuotedTall", 460, 629],
    ["swapDeclined", 460, 629],
    ["swapUnderMinimum", 460, 629],
    ["swapShielded", 460, 629],
    ["swapShieldedShort", 460, 629],
    ["swapShieldedLoss", 460, 629],
    ["swapQuoted", 344, 542],
    ["swapQuotedTall", 344, 542],
    ["swapDeclined", 344, 542],
    ["swapUnderMinimum", 344, 542],
    ["swapShielded", 344, 542],
    ["swapShieldedShort", 344, 542],
    ["swapShieldedLoss", 344, 542],
  ] as const)("fits Swap: %s at %i wide in %i px", async (name, width, limit) => {
    const body = PAGES.find((candidate) => candidate.name === `page:${name}`)?.body;
    if (body === undefined) throw new Error(`no fixture ${name}`);
    const trust = PAGES.find((candidate) => candidate.name === "page:trustRows")?.body ?? "";
    // A tall viewport, so nothing is floored at the viewport's height: the
    // frame is sized to what the widget reports (its root's content).
    const context = await browser.newContext({ viewport: { width, height: 1600 } });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}${fonts}</style>` +
        `</head><body style="margin:0">${body}</body></html>`,
    );
    const height = await tab.evaluate(async (recorded) => {
      const root = document.body.firstElementChild;
      if (root === null) throw new Error("no root");
      const row = new DOMParser()
        .parseFromString(recorded, "text/html")
        .querySelector(".trust-order-row");
      if (row === null) throw new Error("no recorded Trust row");
      document.querySelector(".trade-settlement > .trade-header")?.after(row);
      root.getBoundingClientRect();
      await document.fonts.ready;
      const measured = (selector: string) =>
        Math.ceil(document.querySelector(selector)?.getBoundingClientRect().height ?? 0);
      return {
        root: Math.ceil(root.getBoundingClientRect().height),
        settlement: measured(".trade-settlement"),
        header: measured(".trade-header"),
        order: measured(".trust-order-row"),
        caption: measured(".trade-settlement > .type-btn__meta"),
        form: measured(".trade-card__form"),
        body: measured(".trade-card__body"),
      };
    }, trust);
    expect(height.root, JSON.stringify(height)).toBeLessThanOrEqual(limit);
    await context.close();
  });

  // What a line leaves out where it has no room, and what never gives way.
  it.each([
    ["swapQuotedTall", 344, "Fee", { Gasless: false }],
    ["swapQuotedTall", 1280, "Fee (incl. network)", { Gasless: false }],
    ["sendShielded", 344, "Fee", { "Amounts and participants hidden inside zk.money.": false }],
    // Transfer's quote page has the phone's rows at every width.
    ["sendShielded", 1280, "Fee", { "Amounts and participants hidden inside zk.money.": false }],
  ] as const)("shows whole words on %s's quote at %i: %s", async (name, width, fee, lines) => {
    const body = PAGES.find((candidate) => candidate.name === `page:${name}`)?.body;
    const context = await browser.newContext({ viewport: { width, height: 1600 } });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}${fonts}</style>` +
        `</head><body style="margin:0">${body}</body></html>`,
    );
    const seen = await tab.evaluate(async () => {
      await document.fonts.ready;
      const drawn = (part: Element) => {
        const [own, line] = [part, part.parentElement ?? part].map((e) =>
          e.getBoundingClientRect(),
        );
        return (
          own !== undefined &&
          line !== undefined &&
          own.width > 1 &&
          own.top < line.bottom &&
          getComputedStyle(part).clipPath === "none"
        );
      };
      const words = Array.from(
        document.querySelectorAll(".cd-quote__row--fee dt .cd-fit > span"),
      ).filter(drawn);
      return {
        fee: words.map((part) => part.textContent).join(""),
        card: document.querySelector<HTMLElement>(".cd-quote")?.innerText ?? "",
      };
    });
    await context.close();
    expect(seen.fee).toBe(fee);
    for (const [line, shown] of Object.entries(lines)) expect(seen.card.includes(line)).toBe(shown);
  });

  // Send with real recents too: a sent one has a name over its address.
  it.each(["transferRecents"])("fits 629 px at 1280 wide: %s", async (name) => {
    const body = PAGES.find((candidate) => candidate.name === `page:${name}`)?.body;
    if (body === undefined) throw new Error(`no fixture ${name}`);
    // A tall viewport, so nothing is floored at the viewport's height: the
    // frame is sized to what the widget reports (its root's content).
    const context = await browser.newContext({ viewport: { width: 1280, height: 1600 } });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}</style>` +
        `</head><body style="margin:0">${body}</body></html>`,
    );
    const height = await tab.evaluate(() => {
      const root = document.body.firstElementChild;
      if (root === null) throw new Error("no root");
      // The host owns the wallet chip.
      document.querySelector(".account-chip")?.remove();
      const measured = (selector: string) =>
        Math.ceil(document.querySelector(selector)?.getBoundingClientRect().height ?? 0);
      return {
        root: Math.ceil(root.getBoundingClientRect().height),
        settlement: measured(".trade-settlement"),
        header: measured(".trade-header"),
        order: measured(".trust-order-row"),
        caption: measured(".trade-settlement > .type-btn__meta"),
        form: measured(".trade-card__form"),
        body: measured(".trade-card__body"),
      };
    });
    expect(height.root, JSON.stringify(height)).toBeLessThanOrEqual(629);
    await context.close();
  });

  // The marks say nothing by themselves to someone who does not know them.
  it.each([
    { look: "candidate-d", width: 344 },
    { look: "candidate-d", width: 1280 },
    { look: "classic", width: 344 },
    { look: "classic", width: 1280 },
  ])(
    "opens the names of the marks with the empty field or under a mouse: $look at $width px",
    async ({ look, width }) => {
      const context = await browser.newContext({ viewport: { width, height: 800 } });
      const tab = await context.newPage();
      const body = PAGES.find(({ name }) => name === "page:transfer")?.body ?? "";
      await tab.setContent(
        `<!doctype html><html${look === "classic" ? "" : ` data-look="${look}"`} data-embedded=""><head><style>${css}</style>` +
          `</head><body style="margin:0">${body}</body></html>`,
      );
      const names = tab.locator(".send-names__note");
      const height = () => tab.evaluate(() => document.body.scrollHeight);
      const closed = await height();
      expect(await names.isVisible()).toBe(false);
      await tab.locator(".send-to > input").focus();
      expect(await names.isVisible()).toBe(true);
      const box = (await names.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await height()).toBe(closed);
      await tab.locator(".send-to > input").blur();
      expect(await names.isVisible()).toBe(false);
      await tab.locator(".send-names").hover();
      expect(await names.isVisible()).toBe(true);
      await context.close();
    },
  );

  // Five recents, long names among them: one row, scrolled sideways at no cost
  // in height. 288 px is the narrowest frame.
  it.each(
    (["candidate-d", "classic"] as const).flatMap((look) =>
      [288, 344, 460, 1280].map((width) => ({ look, width })),
    ),
  )("keeps Send's recents on one row that scrolls: $look at $width px", async ({ look, width }) => {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const tab = await context.newPage();
    const body = PAGES.find(({ name }) => name === "page:transferRecents")?.body ?? "";
    await tab.setContent(
      `<!doctype html><html data-look="${look}" data-embedded=""><head><style>${css}</style>` +
        `</head><body style="margin:0">${body}</body></html>`,
    );
    const seen = await tab.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".recent-recipients__row");
      if (row === null) throw new Error("no row");
      const chips = Array.from(row.querySelectorAll("button"));
      const box = (element: Element) => element.getBoundingClientRect();
      const texts = chips.map((chip) =>
        Array.from(
          chip.querySelectorAll<HTMLElement>("strong, small:not(.sr-only), .send-recipient > span"),
        ),
      );
      const rest = {
        tops: new Set(chips.map((chip) => Math.round(box(chip).top))).size,
        // By hand too: focus also scrolls a row that hides its overflow.
        scrolls: row.scrollWidth > row.clientWidth && getComputedStyle(row).overflowX === "auto",
        // Read from the style: headless Chromium draws no bars.
        bar: getComputedStyle(row).scrollbarWidth,
        extra: box(row).height - Math.max(...chips.map((chip) => box(chip).height)),
        height: box(row).height,
        next: box(row).right - box(chips[1]).left,
        cut: texts.map((parts) => parts.some((part) => part.scrollWidth > part.clientWidth)),
        // On screen; a named one's is only read out.
        addresses: chips.map((chip) => {
          const small = chip.querySelector("small");
          return small !== null && box(small).width > 1 ? small.textContent : null;
        }),
        sideways: document.documentElement.scrollWidth - window.innerWidth,
      };
      row.scrollLeft = 0;
      chips[4].focus();
      const last = box(chips[4]);
      return {
        ...rest,
        peek: box(row).width - Math.max(...chips.map((chip) => box(chip).width)),
        shown: last.left >= box(row).left && last.right <= box(row).right + 0.5,
        moved: row.scrollLeft,
      };
    });
    await context.close();
    expect(seen.tops).toBe(1);
    expect(seen.scrolls).toBe(true);
    expect(seen.bar).toBe("none");
    expect(seen.extra).toBe(0);
    expect(seen.height).toBe(44);
    expect(seen.next, "the next chip shows").toBeGreaterThanOrEqual(43.5);
    expect(seen.peek).toBeGreaterThanOrEqual(47.5);
    // Above 344 px only the 54-character name is cut.
    if (look === "candidate-d" && width > 344)
      expect(seen.cut).toEqual([false, true, false, false, false]);
    expect(seen.addresses).toEqual([null, null, "0x22222222…22222222", null, null]);
    expect(seen.sideways, "the page scrolls sideways").toBeLessThanOrEqual(0);
    expect(seen.moved).toBeGreaterThan(0);
    expect(seen.shown, "focus brings the last chip into view").toBe(true);
  });

  // The recording drops what is hidden, and jsdom lays nothing out: the arrows are
  // added here. RecentRecipients.test.tsx holds when each shows.
  it.each(
    (["candidate-d", "classic"] as const).flatMap((look) =>
      [true, false].map((mouse) => ({ look, mouse })),
    ),
  )("draws the recents' arrows for a mouse only: $look, mouse $mouse", async ({ look, mouse }) => {
    const context = await browser.newContext({
      viewport: { width: 460, height: 800 },
      isMobile: !mouse,
      hasTouch: !mouse,
    });
    const tab = await context.newPage();
    const body = PAGES.find(({ name }) => name === "page:transferRecents")?.body ?? "";
    await tab.setContent(
      `<!doctype html><html data-look="${look}" data-embedded=""><head>` +
        `<meta name="viewport" content="width=device-width"><style>${css}</style>` +
        `</head><body style="margin:0">${body}</body></html>`,
    );
    const seen = await tab.evaluate(() => {
      const section = document.querySelector<HTMLElement>(".recent-recipients")!;
      const arrows = ["start", "end"].map((side) => {
        const arrow = document.createElement("span");
        arrow.className = `recent-recipients__more recent-recipients__more--${side}`;
        arrow.hidden = true;
        section.querySelector(".recent-recipients__scroll")!.append(arrow);
        return arrow;
      });
      const drawn = () => arrows.map((arrow) => arrow.getBoundingClientRect().width > 0);
      const hidden = { drawn: drawn(), height: section.getBoundingClientRect().height };
      for (const arrow of arrows) arrow.hidden = false;
      return {
        hidden,
        shown: { drawn: drawn(), height: section.getBoundingClientRect().height },
        // A click at each end lands on the arrow, not on the chip under it.
        hits: arrows.map((arrow) => {
          const { left, width, top, height } = arrow.getBoundingClientRect();
          return arrow.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        }),
      };
    });
    await context.close();
    expect(seen.hidden.drawn).toEqual([false, false]);
    expect(seen.shown.drawn).toEqual([mouse, mouse]);
    expect(seen.shown.height).toBe(seen.hidden.height);
    if (mouse) expect(seen.hits).toEqual([true, true]);
  });

  // Send's form stays in the panel, hidden, while Receive shows: classic closes
  // up around Send alone.
  it("keeps classic Receive's own spacing with Send's form beside it, hidden", async () => {
    const context = await browser.newContext({ viewport: { width: 344, height: 542 } });
    const tab = await context.newPage();
    const html = (page: string) => PAGES.find(({ name }) => name === page)?.body ?? "";
    await tab.setContent(
      `<!doctype html><html data-embedded=""><head><style>${css}</style>` +
        `</head><body style="margin:0">${html("flow:receiveStealth")}</body></html>`,
    );
    const heights = await tab.evaluate((sendPage) => {
      const panel = document.querySelector<HTMLElement>(".launch-screen > .widget-panel");
      const screen = panel?.parentElement;
      const send = new DOMParser()
        .parseFromString(sendPage, "text/html")
        .querySelector<HTMLElement>(".send-card:has(.send-form--recipient)");
      if (!panel || !screen || send === null) throw new Error("no panel or no Send form");
      const read = () => {
        const { gap, paddingBottom } = getComputedStyle(screen);
        return { gap, paddingBottom, height: panel.getBoundingClientRect().height };
      };
      const alone = read();
      send.hidden = true;
      panel.append(document.importNode(send, true));
      const beside = read();
      (panel.lastElementChild as HTMLElement).hidden = false;
      return { alone, beside, shown: read() };
    }, html("page:transferInvited"));
    await context.close();
    expect(heights.beside).toEqual(heights.alone);
    // It does close up while Send shows.
    expect(heights.shown.paddingBottom).not.toBe(heights.alone.paddingBottom);
  });

  it.each(
    PAGES.flatMap((page) =>
      WIDTHS.flatMap((width) => THEMES.map((theme) => ({ name: page.name, page, width, theme }))),
    ),
  )("$name at $width px, $theme", async ({ page, width, theme }) => {
    const context = await browser.newContext({
      viewport: { width, height: page.tall ? 4000 : 900 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style>` +
        `<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>` +
        `</head><body style="margin:0">${page.body}</body></html>`,
    );
    const result = await tab.evaluate(
      ({ targets, neutralRows }) => {
        const box = (element: Element) => element.getBoundingClientRect();
        const visible = (element: Element): boolean => {
          const r = box(element);
          return (
            r.width > 0 &&
            r.height > 0 &&
            getComputedStyle(element).visibility !== "hidden" &&
            element.checkVisibility({ opacityProperty: false }) &&
            element.closest(".sr-only") === null
          );
        };
        const label = (element: Element) =>
          `${element.tagName.toLowerCase()}.${String(element.getAttribute("class") ?? "")
            .trim()
            .replace(/\s+/g, ".")} "${(
            element.textContent ||
            element.getAttribute("aria-label") ||
            ""
          )
            .trim()
            .replace(/\s+/g, " ")
            .slice(0, 28)}"`;
        const ownText = (element: Element) =>
          Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim());
        const texts = Array.from(document.querySelectorAll("body *"))
          .filter(visible)
          .filter(ownText);

        // 44 px: the control takes the hit along a 44 px run through its
        // centre, down and across (a strip past its box counts, as in
        // tap-targets.css, wherever it reaches).
        // A radio or checkbox inside its label takes a tap anywhere on the label.
        const hits = (element: Element, x: number, y: number) => {
          const hit = document.elementFromPoint(x, y);
          const area = element.matches('[type="radio"], [type="checkbox"]')
            ? (element.closest("label") ?? element)
            : element;
          return hit !== null && (hit === area || area.contains(hit));
        };
        const run = (element: Element, x: number, y: number, dx: number, dy: number) => {
          let length = 1;
          for (const sign of [-1, 1])
            for (
              let step = 1;
              step <= 60 && hits(element, x + sign * step * dx, y + sign * step * dy);
              step++
            )
              length += 1;
          return length;
        };
        // A modal sub-page open over the page: only its own controls are live.
        const modal = Array.from(document.querySelectorAll('[aria-modal="true"]')).find(visible);
        const short = Array.from(document.querySelectorAll(targets))
          .filter(visible)
          .filter((element) => modal === undefined || modal.contains(element))
          // Item 61's overview owns a documented compact-target exception.
          // accountOverview.browser.test.tsx holds its rows at 36px with 8px gaps.
          .filter(
            (element) =>
              element.closest('[data-tap-target-exemption="compact-wallet-overview"]') === null,
          )
          // Under an open menu (the recipient menu over the To card) or an open
          // (i) panel (Buy's payment rules over the step): not live. The panel's
          // own button stays live, so it can always close it.
          .filter((element) => {
            const menu = Array.from(
              document.querySelectorAll('[role="menu"], .info-popover__panel[role="dialog"]'),
            ).find(visible);
            if (!menu || menu.contains(element)) return true;
            if (menu.id !== "" && element.getAttribute("aria-controls") === menu.id) return true;
            const r = box(element);
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return hit === null || !menu.contains(hit);
          })
          .flatMap((element) => {
            // A long list scrolls inside its own box: bring the control into view.
            element.scrollIntoView({ block: "center", inline: "center" });
            const r = box(element);
            // On refusal the selected address owns the middle of the row.
            // Test the exposed pick target beside it, and the address and
            // copy button as separate targets, all at the same 44 px floor.
            const address = element.matches(".cd-picker__row")
              ? element.parentElement?.querySelector(".cd-picker__whole")
              : null;
            const cx = (r.left + (address ? box(address).left : r.right)) / 2;
            const cy = r.top + r.height / 2;
            const tall = run(element, cx, cy, 0, 1);
            const wide = run(element, cx, cy, 1, 0);
            // Whole-pixel steps from the centre count a 44 px run as 43 or 44.
            return tall >= 43 && wide >= 43
              ? []
              : [
                  `${label(element)} ${Math.round(r.width)}x${Math.round(r.height)} takes ${wide}x${tall}`,
                ];
          });

        const tiny = texts
          .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
          .map((element) => `${label(element)} ${getComputedStyle(element).fontSize}`);
        const upper = Array.from(document.querySelectorAll("body *"))
          .filter(visible)
          .filter((element) => getComputedStyle(element).textTransform === "uppercase")
          .map(label);

        // Contrast: colours as rgba numbers, srgb color() included.
        const rgba = (value: string): number[] | null => {
          const n = value.match(/-?[\d.]+(?:e-?\d+)?/g)?.map(Number);
          if (!n || n.length < 3) return null;
          const srgb = value.startsWith("color(srgb");
          const [r, g, b] = srgb ? n.slice(0, 3).map((c) => c * 255) : n.slice(0, 3);
          return [r, g, b, n[3] ?? 1];
        };
        const over = (top: number[], base: number[]): number[] =>
          [0, 1, 2].map((i) => top[3] * top[i] + (1 - top[3]) * base[i]).concat(1);
        const probe = document.createElement("span");
        probe.style.background = "var(--obsidian)";
        document.body.appendChild(probe);
        const page = rgba(getComputedStyle(probe).backgroundColor) ?? [0, 0, 0, 1];
        probe.remove();
        /** The colours laid under an element: its fill and its ancestors', in paint order. */
        const fill = (element: Element): { color: number[]; unknown: boolean } => {
          const layers: number[][] = [];
          let unknown = false;
          for (let at: Element | null = element; at; at = at.parentElement) {
            const style = getComputedStyle(at);
            const image = style.backgroundImage;
            const own: number[][] = [];
            if (image !== "none") {
              if (image.includes("url(")) unknown = true;
              // A gradient's first visible stop stands for it (the look's are
              // flat: the frame, the tab's corner fills).
              const stops = (image.match(/rgba?\([^)]*\)|color\(srgb[^)]*\)/g) ?? [])
                .map(rgba)
                .filter((c): c is number[] => c !== null && c[3] > 0);
              if (stops.length > 0) own.push(stops[0]);
            }
            const color = rgba(style.backgroundColor);
            if (color && color[3] > 0) own.push(color);
            // Paint order inside one element: colour under image.
            layers.push(...own);
            if (own.some((c) => c[3] >= 1)) break;
          }
          const color = layers
            .reverse()
            .reduce((base, top) => over(top, base), page.slice(0, 3).concat(1));
          return { color, unknown };
        };
        const fade = (element: Element) => {
          let alpha = 1;
          for (let at: Element | null = element; at; at = at.parentElement)
            alpha *= parseFloat(getComputedStyle(at).opacity);
          return alpha;
        };
        const lum = (c: number[]) =>
          c
            .slice(0, 3)
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const ratio = (fg: number[], bg: number[]) => {
          const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
          return (hi + 0.05) / (lo + 0.05);
        };
        const disabled = (element: Element) =>
          element.closest(':disabled, [aria-disabled="true"]') !== null;
        let unplaced = 0;
        const faint: string[] = [];
        const measure = (element: Element, colour: string, name: string) => {
          const style = getComputedStyle(element);
          const { color: bg, unknown } = fill(element);
          if (unknown) {
            unplaced += 1;
            return;
          }
          const ink = rgba(colour);
          if (!ink) {
            faint.push(`${name} unreadable colour ${colour}`);
            return;
          }
          const fg = over([ink[0], ink[1], ink[2], ink[3] * fade(element)], bg);
          const size = parseFloat(style.fontSize);
          const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
          const value = ratio(fg, bg);
          // NaN fails too.
          if (!(value >= (large ? 3 : 4.5))) faint.push(`${name} ${value.toFixed(2)}`);
        };
        for (const element of texts) {
          if (disabled(element)) continue;
          measure(element, getComputedStyle(element).color, label(element));
        }
        for (const field of Array.from(
          document.querySelectorAll<HTMLInputElement>("input[placeholder], textarea[placeholder]"),
        )) {
          if (!visible(field) || field.value !== "" || disabled(field)) continue;
          measure(
            field,
            getComputedStyle(field, "::placeholder").color,
            `${label(field)} placeholder "${field.placeholder}"`,
          );
        }
        // What a field holds: a typed or served value is text too (the swap
        // card's amounts, a filled search or recipient), held to the 11 px floor
        // and 4.5:1. A read-only field counts as well: the receive amount is
        // the quote. Only controls that show no text of their own are skipped.
        const values = Array.from(
          document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
            'input:not([type="hidden"]), textarea, select',
          ),
        )
          .filter(visible)
          .filter(
            (field) =>
              !(
                field instanceof HTMLInputElement &&
                [
                  "checkbox",
                  "radio",
                  "range",
                  "color",
                  "file",
                  "button",
                  "submit",
                  "reset",
                  "image",
                ].includes(field.type)
              ),
          )
          // Send's To at rest: the recipient it found is drawn over it, and read above.
          .filter(
            (field) => field.value !== "" && !field.matches(".send-to:has(.send-recipient) > *"),
          );
        for (const field of values) {
          const name = `${label(field)} value "${field.value.slice(0, 24)}"`;
          const size = getComputedStyle(field).fontSize;
          if (parseFloat(size) < 11) tiny.push(`${name} ${size}`);
          if (!disabled(field)) measure(field, getComputedStyle(field).color, name);
        }

        // Non-text: a network logo sits on its own light disc, so a dark brand
        // still shows on the dark themes: the disc reads 3:1 on the row.
        const marks = Array.from(
          document.querySelectorAll(".activity-line .token-mark__network"),
        ).filter(visible);
        for (const mark of marks) {
          if (document.documentElement.dataset.theme === "light") continue;
          const disc = rgba(getComputedStyle(mark).backgroundColor);
          const { color: bg } = fill(mark.parentElement ?? mark);
          const value = disc ? ratio(over(disc, bg), bg) : NaN;
          if (!(value >= 3)) faint.push(`${label(mark)} disc ${value.toFixed(2)}`);
        }

        // Non-text: each Trust stamp's stroke (currentColor, faded by any
        // opacity) reads 3:1 on what it sits on.
        const stamps = Array.from(document.querySelectorAll(".trust-stamp")).filter(visible);
        for (const stamp of stamps) {
          const ink = rgba(getComputedStyle(stamp).color);
          const { color: bg } = fill(stamp.parentElement ?? stamp);
          const value = ink
            ? ratio(over([ink[0], ink[1], ink[2], ink[3] * fade(stamp)], bg), bg)
            : NaN;
          if (!(value >= 3)) faint.push(`${label(stamp)} stroke ${value.toFixed(2)}`);
        }

        // No hue on a Trust row that is not expiring: OKLCH chroma of its
        // stamp's and word's ink.
        const chroma = (colour: number[]) => {
          const [r, g, b] = colour
            .slice(0, 3)
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
          const cube = (x: number) => Math.cbrt(x);
          const l = cube(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
          const m = cube(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
          const q = cube(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
          const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * q;
          const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * q;
          return Math.hypot(a, bb);
        };
        const hued: string[] = [];
        let quiet = 0;
        if (neutralRows)
          for (const row of Array.from(document.querySelectorAll(".trust-row")).filter(visible)) {
            if (row.getAttribute("data-state") === "expiring") continue;
            quiet += 1;
            for (const part of [
              row.querySelector(".trust-stamp"),
              row.querySelector(".trust-row__word"),
            ]) {
              if (part === null) continue;
              const ink = rgba(getComputedStyle(part).color);
              const value = ink ? chroma(ink) : NaN;
              if (!(value < 0.03))
                hued.push(
                  `${row.getAttribute("data-state")} ${label(part)} chroma ${value.toFixed(3)}`,
                );
            }
          }

        return {
          texts: texts.length,
          marks: marks.length,
          stamps: stamps.length,
          quiet,
          hued,
          values: values.length,
          short,
          tiny,
          upper,
          faint,
          unplaced,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      },
      { targets: TARGETS, neutralRows: page.name === "page:trustRows" },
    );
    await context.close();
    expect(result.texts).toBeGreaterThan(0);
    // Activity's rows draw both ends as a token with its network's logo.
    if (page.name === "page:activity" || page.name === "other:activityRows")
      expect(result.marks).toBeGreaterThanOrEqual(24);
    // The Trust rows: four that are not expiring, each stamp measured (a
    // valid proof under rules with a mark draws the mark, checked, instead).
    if (page.name === "page:trustRows") {
      expect(result.quiet).toBe(4);
      expect(result.stamps).toBe(3);
    }
    // The quoted swap holds both amounts: the value pass has something to read.
    if (page.name === "swap:quoted" || page.name === "page:swapQuoted")
      expect(result.values).toBeGreaterThanOrEqual(2);
    expect(result.unplaced).toBeLessThanOrEqual(2);
    // One assertion, so a failure lists every finding at once.
    expect({
      overflow: Math.max(0, result.overflow),
      tiny: result.tiny,
      upper: result.upper,
      short: result.short,
      faint: result.faint,
      hued: result.hued,
    }).toEqual({ overflow: 0, tiny: [], upper: [], short: [], faint: [], hued: [] });
  });
});
