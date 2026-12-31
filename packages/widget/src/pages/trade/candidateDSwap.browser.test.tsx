/**
 * The Candidate D swap card in Playwright Chromium with the shipped
 * stylesheet, on the real SwapPanel's form (`candidate-d-swap-dom.json`, kept
 * current by candidateDSwapDom.test.tsx) inside the look's frame, at 440 and
 * 360 px and a 360 px widget at 125 % (288 CSS px), in the dim, light and
 * dark (high contrast) themes, in every captured state (disconnected, quoted,
 * over the balance, under the minimum, declined over the maximum, Stealth
 * before its key set-up) and in a
 * long one: the quoted form with the longest symbol
 * (PYUSD) and network (Robinhood) the widget names, a long amount and both
 * cards' "Show all" (AmountRevealToggle, which jsdom never measures as
 * needed):
 *   - nothing scrolls sideways; the settlement labels fit their segments; a
 *     token's symbol is never cut (its network may be);
 *   - every control in the form takes a 44 px tap down its centre and across
 *     its middle, and no control's tap reaches another control;
 *   - text is 11 px or more; each note shows its icon beside its words.
 * Classic is held unchanged by candidateDShell.browser.test.tsx (computed
 * styles with and without the look's sheets, swap.css included).
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AmountRevealToggle } from "./AmountRevealToggle.js";
import { MODE_META, STEALTH_SIGN_WARNING } from "./settlementCopy.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * The shipped stylesheet, its imports inlined and its web fonts as data URIs,
 * so a measure is the shipped font's, not whichever system font a machine
 * falls back to (macOS and CI's Linux wrap the same words differently).
 */
function stylesheet(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/@import\s+"([^"]+)";/g, (_, path: string) => stylesheet(resolve(dirname(file), path)))
    .replace(/url\("([^"]+\.woff2)(?:\?[^"]*)?"\)/g, (_, path: string) => {
      const font = readFileSync(resolve(dirname(file), path)).toString("base64");
      return `url("data:font/woff2;base64,${font}")`;
    });
}

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D swap suite");
}

const FORMS = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-swap-dom.json"), "utf8"),
) as Record<string, string>;
const CAPTURED = ["disconnected", "quoted", "exceeds", "limits", "declined", "setup"] as const;
const STATES = [...CAPTURED, "long"] as const;

/** The reveal toggle as SwapPanel renders it beside a truncated amount. */
const reveal = (controls: string): string =>
  renderToStaticMarkup(
    <AmountRevealToggle
      fit={{ truncated: true, expanded: false, toggle: () => undefined }}
      controls={controls}
    />,
  );

/** The quoted form at its longest: symbol, network, amount and Show all. */
const long = (form: string): string =>
  form
    .replaceAll('class="cd-token__symbol">USDC<', 'class="cd-token__symbol">PYUSD<')
    .replace(/class="cd-token__chain">[^<]*</g, 'class="cd-token__chain">Robinhood<')
    .replace(/value="20"/, 'value="123456789.123456"')
    .replace(
      /(<label class="cd-field__label" for="swap-pay-amount">From<\/label>)/,
      `$1${reveal("swap-pay-row")}`,
    )
    .replace(
      /(<label class="cd-field__label" for="swap-receive-amount">To<\/label>)/,
      `$1${reveal("swap-receive-row")}`,
    );

const form = (state: (typeof STATES)[number]): string =>
  state === "long" ? long(FORMS.quoted ?? "") : (FORMS[state] ?? "");

/** The controls the card draws, plus the classic ones it keeps (How it works). */
const CONTROLS = [
  ".cd-segment",
  "button.cd-wallet",
  ".cd-recipient",
  "button.cd-token",
  ".cd-chip",
  ".amount-slider input",
  ".swap-btn",
  ".cd-field .amount-reveal",
  ".info-btn, .header-actions button",
].join(", ");

describe.skipIf(!available)("Candidate D swap card", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (width: number, theme: "dim" | "light" | "dark", form: string) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full">` +
        `<div class="widget-panel" role="tabpanel"><div class="trade-card">` +
        `<div class="trade-card__body">${form}</div></div></div></main></body></html>`,
    );
    await tab.evaluate(() => document.fonts.ready.then(() => undefined));
    return { tab, context };
  };

  it("has every state captured", () => {
    expect(Object.keys(FORMS).sort()).toEqual([...CAPTURED].sort());
    // The long variant really is long.
    expect(form("long")).toContain(">PYUSD<");
    expect(form("long")).toContain(">Robinhood<");
    expect(form("long").match(/class="amount-reveal"/g)).toHaveLength(2);
  });

  it.each(["classic", "candidate-d"] as const)(
    "keeps visible text-only settlement captions spaced in %s",
    async (look) => {
      const context = await browser.newContext({ viewport: { width: 440, height: 300 } });
      const tab = await context.newPage();
      const attr = look === "candidate-d" ? ' data-look="candidate-d"' : "";
      await tab.setContent(
        `<!doctype html><html${attr}><head><style>${css}</style></head><body>` +
          `<div class="settlement-caption" data-case="text">Looking up tag…</div>` +
          `<div class="settlement-caption" data-case="empty"></div>` +
          `<div class="settlement-caption" data-case="announcement">` +
          `<span class="sr-only">Exceeds balance.</span></div></body></html>`,
      );
      const margins = await tab.evaluate(() =>
        Object.fromEntries(
          Array.from(document.querySelectorAll<HTMLElement>(".settlement-caption"), (caption) => [
            caption.dataset.case ?? "",
            Number.parseFloat(getComputedStyle(caption).marginBottom),
          ]),
        ),
      );
      await context.close();
      expect(margins.text).toBeGreaterThan(0);
      expect(margins.empty).toBe(0);
      expect(margins.announcement).toBe(0);
    },
  );

  it.each(
    STATES.flatMap((state) =>
      [440, 360, 288].flatMap((width) =>
        (["dim", "light", "dark"] as const).map((theme) => ({ state, width, theme })),
      ),
    ),
  )("fits and takes 44 px taps ($state, $width px, $theme)", async ({ state, width, theme }) => {
    const { tab, context } = await open(width, theme, form(state));
    const result = await tab.evaluate((selector) => {
      const box = (element: Element) => element.getBoundingClientRect();
      const hits = (element: Element, x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return hit !== null && (hit === element || element.contains(hit));
      };
      const controls = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
        (element) => box(element).width > 0,
      );
      const short: string[] = [];
      for (const control of controls) {
        const r = box(control);
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const name = `${control.className} ${control.textContent?.trim() ?? ""}`;
        // 44 px down the centre and across the middle: 21 px each way (hit
        // testing snaps to whole pixels, so the strip's last half pixel is not
        // probed).
        const down = [-21, -15, -8, 0, 8, 15, 21].every((d) => hits(control, cx, cy + d));
        const across = [-21, -11, 0, 11, 21].every((d) => hits(control, cx + d, cy));
        if (!down || !across) short.push(`${name} down=${down} across=${across}`);
      }
      const clipped = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-segment__copy > span, .cd-token__symbol"),
      )
        .filter((element) => box(element).width > 0)
        .filter((element) => element.scrollWidth > element.clientWidth + 0.5)
        .map((element) => element.textContent);
      const segmentsOut = Array.from(document.querySelectorAll<HTMLElement>(".cd-segment"))
        .filter((segment) => segment.scrollWidth > segment.clientWidth + 0.5)
        .map(
          (segment) =>
            `${segment.querySelector(".cd-segment__copy > span")?.textContent ?? ""} ${String(segment.clientWidth)}/${String(segment.scrollWidth)}`,
        );
      const small = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-field *, .cd-segments *, .trust-order-row *"),
      )
        .filter((element) => element.closest(".sr-only") === null)
        .filter((element) =>
          Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
        )
        .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
        .map((element) => element.className);
      const notes = Array.from(document.querySelectorAll<HTMLElement>(".cd-note")).map(
        (note) => note.querySelector("svg") !== null && (note.textContent ?? "").trim().length > 0,
      );
      return {
        count: controls.length,
        short,
        clipped,
        segmentsOut,
        small,
        notes,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    }, CONTROLS);
    await context.close();
    expect(result.count).toBeGreaterThan(6);
    expect(result.short).toEqual([]);
    expect(result.clipped).toEqual([]);
    expect(result.segmentsOut).toEqual([]);
    expect(result.small).toEqual([]);
    expect(result.notes).toEqual(result.notes.map(() => true));
    if (state !== "disconnected" && state !== "setup")
      expect(result.notes.length).toBeGreaterThan(0);
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
  });

  // The Stealth key warning replaces the settlement caption ("Recipient
  // hidden, amount visible") in the set-up state rather than adding a line.
  // It is longer, so it may wrap: it costs at most one caption line over the
  // same form with the plain caption and over the tallest other captured
  // state, and the page still never scrolls sideways (the fits test above
  // runs the set-up state too).
  it.each([440, 360, 288])(
    "costs at most one caption line in the Stealth set-up state (%i px)",
    async (width) => {
      const measure = async (markup: string) => {
        const { tab, context } = await open(width, "dim", markup);
        const value = await tab.evaluate(() => ({
          form: document.querySelector(".trade-card__form")!.getBoundingClientRect().height,
          line: parseFloat(getComputedStyle(document.querySelector(".type-btn__meta")!).lineHeight),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        }));
        await context.close();
        return value;
      };
      const setup = form("setup");
      expect(setup).toContain(STEALTH_SIGN_WARNING);
      const warned = await measure(setup);
      const plain = await measure(setup.replace(STEALTH_SIGN_WARNING, MODE_META.stealth));
      expect(warned.form - plain.form).toBeLessThanOrEqual(warned.line + 0.5);
      expect(warned.overflow).toBeLessThanOrEqual(0);
      // And against the card's other states: never more than one caption line
      // over the tallest of them, so it adds no scroll the card did not have.
      const others = await Promise.all(
        CAPTURED.filter((state) => state !== "setup").map((state) => measure(form(state))),
      );
      const tallest = Math.max(...others.map((other) => other.form));
      // A phone frame (400 px or less) reads the plain caption without showing
      // it (phone.css), so the other states have no caption line to replace:
      // the warning may cost two lines there, still inside the page budget
      // (rampFit and the sweep hold the heights).
      const lines = width <= 400 ? 2 : 1;
      expect(warned.form).toBeLessThanOrEqual(tallest + lines * warned.line + 0.5);
    },
  );

  it("puts the warning notes in words beside their icon, not colour alone", async () => {
    const { tab, context } = await open(440, "dim", FORMS.exceeds ?? "");
    const note = await tab.evaluate(() => {
      const element = document.querySelector(".cd-note--warn") as HTMLElement;
      return {
        text: element.textContent,
        icon: element.querySelector("svg")?.getBoundingClientRect().width ?? 0,
      };
    });
    await context.close();
    expect(note.text).toBe("Exceeds balance");
    expect(note.icon).toBeGreaterThanOrEqual(12);
  });

  it("keeps wide CHF values clear of the balance and visible below To at 288 px", async () => {
    // The fold classes for a quote where neither note fits beside its token.
    const html = form("quoted")
      .replace('class="cd-field"', 'class="cd-field cd-field--above-flip"')
      .replace("cd-field--folds", "cd-field--folds cd-field--balance-below cd-field--notes-below")
      .replaceAll("125.43", "88,888,888")
      .replaceAll(
        '<span class="cd-field__notes">',
        '<span class="cd-field__notes"><span class="cd-note cd-note--usd">≈ CHF 74,074,073.33</span>',
      );
    const { tab, context } = await open(288, "light", html);
    const notes = tab.locator(".cd-note--usd");
    expect(await notes.count()).toBe(2);
    const from = (await notes.first().boundingBox())!;
    const coin = (await tab
      .locator(".amount-slider + .cd-field__foot .cd-balance svg")
      .boundingBox())!;
    expect(coin.x - (from.x + from.width)).toBeGreaterThanOrEqual(4);
    const to = notes.last();
    expect(await to.evaluate((e) => getComputedStyle(e).clipPath)).toBe("none");
    const token = (await tab.locator(".cd-field--folds .cd-token").boundingBox())!;
    expect((await to.boundingBox())!.y).toBeGreaterThanOrEqual(token.y + token.height);
    await context.close();
  });

  // The To card's last row: folded into the rows above it on a phone.
  it.each([
    ["quoted", 344, true],
    ["exceeds", 344, true],
    ["long", 344, true],
    ["declined", 344, true],
    ["quoted", 440, false],
  ] as const)("folds the To card's last row (%s, %i px: %s)", async (state, width, folds) => {
    const { tab, context } = await open(width, "dim", form(state));
    const to = await tab.evaluate(() => {
      const card = document.querySelectorAll(".cd-field")[1];
      const box = (selector: string) => {
        const r = card.querySelector(selector)?.getBoundingClientRect();
        return r && { l: r.left, r: r.right, t: r.top, b: r.bottom };
      };
      const texts = [".cd-field__lead", ".cd-balance", ".cd-recipient", ".cd-token"].map(box);
      const notes = Array.from(card.querySelectorAll(".cd-note"), (note) => {
        const r = note.getBoundingClientRect();
        return { l: r.left, r: r.right, t: r.top, b: r.bottom };
      });
      const all = [...texts, ...notes].filter((r) => r !== undefined);
      const c = card.getBoundingClientRect();
      return {
        height: c.height,
        balanceBeside: (texts[1]?.t ?? 0) < (box(".cd-field__row")?.t ?? 0),
        overlaps: all.flatMap((a, i) =>
          all.slice(i + 1).filter((b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b),
        ).length,
        outside: all.filter((r) => r.l < c.left || r.r > c.right || r.b > c.bottom).length,
      };
    });
    await context.close();
    expect(to.balanceBeside).toBe(folds);
    if (folds) expect(to.height).toBeLessThanOrEqual(94);
    expect(to.overlaps).toBe(0);
    expect(to.outside).toBe(0);
  });

  it.each(
    ["1,234,567.89", "1,234,567,890.12", "1,234,567,890,123.45"].flatMap((balance) =>
      [288, 344, 440].map((width) => [balance, width] as const),
    ),
  )("shows every digit of %s, both cards (%i px)", async (balance, width) => {
    let long = (FORMS.setup ?? "").replaceAll("125.43", balance);
    expect(long).not.toBe(FORMS.setup);
    // Where the panel puts what has no room (useCardFold).
    if (balance.length > 12) {
      const past = balance.length > 16 || width < 344;
      long = long
        .replaceAll("cd-field--folds", "cd-field--folds cd-field--balance-below cd-field--wordless")
        .replace(
          'class="cd-field"',
          `class="cd-field cd-field--wordless cd-field--tucks${past ? " cd-field--above-flip" : ""}"`,
        );
      expect(long).toContain("cd-field--tucks");
    }
    const { tab, context } = await open(width, "dim", long);
    const cut = await tab.evaluate(() => {
      const flip = document.querySelector(".swap-btn")?.getBoundingClientRect() ?? new DOMRect();
      // The square drawn in the 44 px box.
      const [left, right, top] = [flip.left + 8, flip.right - 8, flip.top + 8];
      return Array.from(document.querySelectorAll<HTMLElement>(".cd-balance__digits"), (digits) => {
        // To's gives way whole on a phone with no room for it: read, not drawn.
        const end = digits.closest(".cd-field__end");
        if (end !== null && getComputedStyle(end).clipPath !== "none") return "read only";
        const card = digits.closest(".cd-field")?.getBoundingClientRect() ?? new DOMRect();
        const box = digits.getBoundingClientRect();
        const coin = digits.closest(".cd-balance")?.querySelector("svg");
        const start = coin?.getBoundingClientRect().left ?? 0;
        return {
          cut: digits.scrollWidth > digits.clientWidth + 1,
          outside: box.right > card.right || start < card.left,
          underFlip:
            box.bottom > top && box.top < flip.bottom - 8 && start < right && box.right > left,
        };
      });
    });
    const foot = await tab.evaluate(
      () => document.querySelector(".cd-field__foot")?.getBoundingClientRect().height,
    );
    await context.close();
    const whole = { cut: false, outside: false, underFlip: false };
    const gone = balance.length > 12 && width <= 400;
    expect(cut).toEqual([whole, gone ? "read only" : whole]);
    // One line where the card is wide: "Balance:" goes before that.
    if (width === 440) expect(foot).toBeLessThanOrEqual(14);
  });

  it.each([288, 344, 440])(
    "keeps a seven-digit balance on one line, clear of the flip (%i px)",
    async (width) => {
      const long = (FORMS.exceeds ?? "").replaceAll("2.61 USDC", "1,234,567.89 wstETH");
      const { tab, context } = await open(width, "dim", long);
      const from = await tab.evaluate(() => {
        const rect = (selector: string) =>
          document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
        const flip = rect(".swap-btn");
        const middle = flip.left + flip.width / 2;
        return {
          foot: rect(".cd-field__foot").height,
          note: rect(".cd-field .cd-note").right - (middle - 14),
          balance: middle + 14 - rect(".cd-field .cd-balance").left,
          slider: rect(".amount-slider input").bottom - flip.top,
        };
      });
      await context.close();
      expect(from.foot).toBeLessThanOrEqual(14);
      expect(from.balance).toBeLessThanOrEqual(0);
      if (width > 288) expect(from.note).toBeLessThanOrEqual(0);
      expect(from.slider).toBeLessThanOrEqual(0);
    },
  );
});
