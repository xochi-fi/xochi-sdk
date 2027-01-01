/**
 * Stealth send screens in Playwright Chromium with the shipped stylesheet, at 360 and 390 px,
 * in the default (dim), contrast (dark) and light themes, plus 360 px at double text size.
 *
 * Each must fit: no horizontal overflow, every control inside the card and at least 44 px
 * tall, every address on one line. Warning, "New address each time", error and quiet text
 * reach 4.5:1 on the card; the warning edge and icon 3:1.
 *
 * `npm run test:browser`; skips locally without Chromium, fails in CI. Set STEALTH_SEND_SHOTS
 * to a directory to save screenshots.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StealthRecipient } from "../stealthRecipient.js";
import { STEALTH_SEND_COPY as COPY } from "./copy.js";
import { CashoutStatus, type CashoutScreen } from "./cashout/CashoutStatus.js";
import { CashoutView, type CashoutState } from "./cashout/CashoutView.js";
import type { SaleFacts } from "../../../ramp/offramp/escrowSales.js";
import { SALE_USDC, type SaleRow } from "./cashout/saleRows.js";
import { SaleView, type WithdrawState } from "./cashout/SaleView.js";
import type { ReadyQuote } from "./quote.js";
import type { SendableRow, StealthRow } from "./rows.js";
import { StealthList } from "./StealthList.js";
import { StealthSendStatus } from "./StealthSendStatus.js";
import { StealthSendView } from "./StealthSendView.js";
import type { QuoteState } from "./useStealthQuote.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function stylesheet(file: string): string {
  return readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_, path: string) =>
    stylesheet(resolve(dirname(file), path)),
  );
}

/** The widget's own font inside the sheet: a page made from a string can't open its address. */
const withFont = (css: string) =>
  css.replace(
    /url\("[^"]*\/(MonaspaceArgon-\w+\.woff2)\?no-inline"\)/g,
    (_, file: string) =>
      `url("data:font/woff2;base64,${readFileSync(resolve(SRC, "assets/fonts", file)).toString("base64")}")`,
  );

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the stealth send suite");
}

const USDC = { symbol: "USDC", decimals: 6 };
const EURC = { symbol: "EURC", decimals: 6 };
const ETH = { symbol: "ETH", decimals: 18 };
const row = (id: string, chainId: number, amount: bigint, info = USDC) =>
  ({ id, kind: "held", chainId, token: "0x1", amount, info, held: {} }) as unknown as SendableRow;
const rows: StealthRow[] = [
  row("a", 8453, 20_000_000n),
  row("b", 42161, 1_250_000n),
  row("c", 8453, 5_000_000n),
  row("d", 8453, 50_000_000n, EURC),
  row("e", 8453, 10_000n),
  row("g", 8453, 1_234_567_890_123_456_789n, ETH),
  {
    id: "f",
    kind: "arriving",
    info: USDC,
    arrival: {
      id: "f",
      chainId: 8453,
      amount: "12000000",
      status: "waiting",
      checkedAt: Date.now(),
    },
  },
];
const STATUS: Record<string, string> = {
  c: COPY.sending,
  d: COPY.tryTomorrow,
  e: COPY.tooSmall,
  f: COPY.arriving,
};

const FRIEND = "0x52c1A7d000000000000000000000000061d29A0e";
const WALLET = "0x7bE4c09F000000000000000000000000D35a21c8";
const plain = (
  address: string,
  own = false,
  paidBefore = false,
  [fee, arrives] = [10_000n, 19_990_000n],
): QuoteState => ({
  status: "ready",
  label: "alice.eth",
  to: own ? { kind: "mine" } : { kind: "name", label: "alice.eth" },
  invite: true,
  quote: {
    kind: "payout",
    fee,
    arrives,
    route: {
      kind: "plain",
      target: { kind: "address", address, own, paidBefore, label: "alice.eth" },
    },
  } as unknown as ReadyQuote,
});
const oneTime: QuoteState = {
  status: "ready",
  label: "alice.eth",
  to: { kind: "name", label: "alice.eth" },
  invite: false,
  quote: {
    kind: "held",
    fee: 10_000n,
    arrives: 19_990_000n,
    route: {
      kind: "one_time",
      target: { kind: "stealth", recipient: {} as StealthRecipient, label: "alice.eth" },
    },
  } as unknown as ReadyQuote,
};

const noop = () => undefined;
const money = (amount: bigint) => ({ amount, info: USDC, chainId: 8453 });
const form = (
  state: QuoteState,
  input = "alice.eth",
  mine = false,
  send = rows[0] as SendableRow,
) => (
  <StealthSendView
    row={send}
    input={input}
    mine={mine}
    state={state}
    onBack={noop}
    onEdit={noop}
    onMine={noop}
    onPaste={noop}
    onRetry={noop}
    onSend={noop}
  />
);
const list = (props: Partial<Parameters<typeof StealthList>[0]> = {}) => (
  <StealthList
    rows={rows}
    locked={false}
    scanning={false}
    status={(r) => STATUS[r.id] ?? null}
    onUnlock={noop}
    onShare={noop}
    onSend={noop}
    {...props}
  />
);
const status = (screen: Parameters<typeof StealthSendStatus>[0]["screen"]) => (
  <StealthSendStatus screen={screen} onBack={noop} onRetry={noop} />
);

const cashout = (
  state: CashoutState,
  app: string | null = "revolut",
  name = "alice",
  apps = ["revolut", "zelle", "chime"],
) => (
  <CashoutView
    row={rows[0] as SendableRow}
    apps={apps}
    app={app}
    name={name}
    state={state}
    onBack={noop}
    onApp={noop}
    onName={noop}
    onContinue={noop}
    onCashOut={noop}
  />
);
const cashing = (screen: Partial<CashoutScreen>) => (
  <CashoutStatus
    screen={
      {
        chainId: 8453,
        amount: 20_000_000n,
        withdraw: false,
        kind: "signing",
        offline: false,
        ...screen,
      } as CashoutScreen
    }
    onBack={noop}
    onRetry={noop}
  />
);
const saleFacts = (unmatched: string, filled = "0", activeIntents = 0) => ({
  remaining: String(19_650_000n - BigInt(filled)),
  unmatched,
  filled,
  withdrawn: "0",
  swept: "0",
  activeIntents,
  stopped: false,
  block: 1n,
});
const sale = (
  facts: SaleFacts | null,
  withdraw: WithdrawState = { status: "idle" },
  canWithdraw = true,
) => (
  <SaleView
    chainId={8453}
    amount={facts && 19_650_000n}
    facts={facts}
    withdraw={withdraw}
    canWithdraw={canWithdraw}
    onBack={noop}
    onQuote={noop}
    onWithdraw={noop}
  />
);
const SELLING: SaleRow = {
  id: "sale:123",
  chainId: 8453,
  amount: 19_650_000n,
  info: SALE_USDC,
  tag: COPY.selling,
  onView: noop,
};

const SCREENS: Array<{ name: string; markup: ReactElement; holding?: boolean }> = [
  { name: "01-list", markup: list() },
  { name: "02-send", markup: form({ status: "empty" }, "") },
  { name: "03-to-a-friend", markup: form(plain(FRIEND)) },
  { name: "04-my-wallet", markup: form(plain(WALLET, true), "", true) },
  { name: "04b-holding", markup: form(plain(WALLET, true), "", true), holding: true },
  {
    name: "05-sending",
    markup: status({ kind: "sending", ...money(20_000_000n), offline: false }),
  },
  {
    name: "05b-offline",
    markup: status({ kind: "sending", ...money(20_000_000n), offline: true }),
  },
  {
    name: "06-sent",
    markup: status({
      kind: "sent",
      ...money(19_990_000n),
      to: { kind: "name", label: "alice.eth" },
      txHash: `0x${"ab".repeat(32)}`,
    }),
  },
  {
    name: "06b-sent-to-address",
    markup: status({
      kind: "sent",
      ...money(19_990_000n),
      to: { kind: "address", address: FRIEND },
    }),
  },
  {
    name: "06d-sent-to-stealth-address",
    markup: status({
      kind: "sent",
      ...money(19_990_000n),
      to: { kind: "address", address: `st:eth:0x02${"ab".repeat(32)}03${"cd".repeat(32)}` },
    }),
  },
  {
    name: "06c-sent-to-my-wallet",
    markup: status({ kind: "sent", ...money(20_000_000n), to: { kind: "mine" } }),
  },
  { name: "07-recipient-has-stealth", markup: form(oneTime) },
  {
    name: "07b-paid-before",
    markup: form(
      plain(FRIEND, false, true, [0n, 50_000_000n]),
      "bob.eth",
      false,
      rows[3] as SendableRow,
    ),
  },
  { name: "08-refused", markup: form({ status: "refused", refusal: "daily_budget_exhausted" }) },
  { name: "08b-cant-pay", markup: form({ status: "cant_pay" }, "st:eth:0x02…") },
  { name: "08c-offline", markup: form({ status: "refused", refusal: "offline" }) },
  {
    name: "08d-long-amount",
    markup: form({ status: "empty" }, "", false, rows[5] as SendableRow),
  },
  { name: "09-not-found", markup: form({ status: "not_found" }, "alise.eth") },
  { name: "10-locked", markup: list({ locked: true }) },
  { name: "11-empty", markup: list({ rows: [] }) },
  {
    name: "20-cash-out-list",
    markup: list({
      rows: rows.slice(0, 2),
      sales: [SELLING],
      canCashOut: (r) => r.kind === "held" && r.chainId === 8453,
      onCashOut: noop,
    }),
  },
  {
    name: "20a-sale-unread",
    markup: list({ rows: rows.slice(0, 1), sales: [{ ...SELLING, amount: null }] }),
  },
  {
    name: "20c-stop-selling-first",
    markup: list({ rows: rows.slice(0, 1), sales: [SELLING], status: () => COPY.stopSellingFirst }),
  },
  {
    name: "20b-sales-unchecked",
    markup: list({ rows: rows.slice(0, 1), salesUnchecked: true, onRetrySales: noop }),
  },
  { name: "21-cash-out-app", markup: cashout({ status: "editing" }, null, "") },
  { name: "22-cash-out-name", markup: cashout({ status: "editing" }, "revolut", "") },
  { name: "22b-cash-out-checking", markup: cashout({ status: "working" }) },
  {
    name: "22c-cash-out-refused",
    markup: cashout({ status: "refused", words: COPY.nameRefused, retry: false }),
  },
  {
    name: "23-cash-out-hold",
    markup: cashout({ status: "ready", fee: 13_700n, stays: 336_300n, gets: "≈ 19.65 USD" }),
  },
  { name: "24-cashing-out", markup: cashing({}) },
  { name: "24b-not-cashed-out", markup: cashing({ kind: "failed", feeTaken: 0n }) },
  { name: "25-sale", markup: sale(saleFacts("19650000")) },
  { name: "25b-sale-opening", markup: sale(null) },
  { name: "25c-sale-buyer-paying", markup: sale(saleFacts("0", "0", 1)) },
  { name: "25d-sale-partly-paid", markup: sale(saleFacts("9650000", "10000000")) },
  { name: "25e-withdraw-off", markup: sale(saleFacts("19650000"), { status: "idle" }, false) },
  {
    name: "26-withdraw",
    markup: sale(saleFacts("19650000"), { status: "ready", fee: 10_000n, returns: 19_640_000n }),
  },
  { name: "27-withdrawing", markup: cashing({ withdraw: true, amount: 19_640_000n }) },
  {
    name: "28-withdrawn",
    markup: cashing({ withdraw: true, amount: 19_640_000n, kind: "done" }),
  },
  {
    name: "28b-not-withdrawn",
    markup: cashing({ withdraw: true, kind: "failed", feeTaken: 0n }),
  },
  { name: "12-not-sent", markup: status({ kind: "not_sent", feeTaken: 12_000n, info: USDC }) },
];

const VIEWS = [
  { name: "360", width: 360, scale: 1 },
  { name: "390", width: 390, scale: 1 },
  { name: "360-large-text", width: 360, scale: 2 },
] as const;
const THEMES = ["dim", "dark", "light"] as const;
const SHOT_THEMES: Record<string, string> = { dim: "dark", light: "light" };

/** Logos are module paths under vitest: inline them so the page shows them. */
const ROOT = resolve(SRC, "..");
const withImages = (html: string) =>
  html.replace(
    /(src=|url\()(?:"|&quot;)([^"&]+)(?:"|&quot;)/g,
    (match, kind: string, path: string) => {
      const file = resolve(ROOT, `.${path.replace(/\?.*$/u, "")}`);
      const type = file.endsWith(".png") ? "image/png" : "image/svg+xml";
      try {
        const data = `data:${type};base64,${readFileSync(file).toString("base64")}`;
        return kind === "src=" ? `src="${data}"` : `url(${data}`;
      } catch {
        return match;
      }
    },
  );

type Rgba = [number, number, number, number];
const luminance = ([r, g, b]: Rgba) => {
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
};
const over = ([r, g, b, a]: Rgba, [br, bg, bb]: Rgba): Rgba => [
  r * a + br * (1 - a),
  g * a + bg * (1 - a),
  b * a + bb * (1 - a),
  1,
];
const contrast = (fg: Rgba, bg: Rgba) => {
  const [hi, lo] = [luminance(over(fg, bg)), luminance(bg)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
};

describe.skipIf(!available)("stealth send screens in Chromium", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    // Letters keep their exact widths, as on a phone; Chromium on Linux rounds them by default.
    browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each(
    VIEWS.flatMap((view) =>
      THEMES.flatMap((theme) => SCREENS.map((screen) => ({ ...view, theme, screen }))),
    ),
  )("$screen.name fits at $name ($theme)", async ({ name, width, scale, theme, screen }) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d" data-theme="${theme}" style="font-size:${16 * scale}px">` +
        `<head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
        `<body style="margin:0;background:var(--obsidian)"><main style="padding:12px">` +
        `<div class="send-card">${withImages(renderToStaticMarkup(screen.markup))}</div></main></body></html>`,
    );
    if (screen.holding)
      await tab.evaluate(() => {
        const hold = document.querySelector(".hold-btn")!;
        hold.classList.add("hold-btn--holding");
        hold.querySelector(".hold-btn__label")!.textContent = "Keep holding";
        (hold.querySelector(".hold-btn__fill") as HTMLElement).style.transform = "scaleX(0.6)";
      });

    const layout = await tab.evaluate(() => {
      const rgba = (value: string): [number, number, number, number] => {
        const [r = 0, g = 0, b = 0, a = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
        return [r, g, b, a];
      };
      const rect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, height: r.height };
      };
      const lines = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      };
      const card = document.querySelector(".send-card")!;
      const style = (selector: string, prop: "color" | "borderTopColor") =>
        [...document.querySelectorAll(selector)].map((el) => rgba(getComputedStyle(el)[prop]));
      const page = rgba(getComputedStyle(document.body).backgroundColor);
      return {
        docWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        card: rect(card),
        surfaces: [page, rgba(getComputedStyle(card).backgroundColor)],
        controls: [...card.querySelectorAll("button, a, input")].map((el) => ({
          text: el.textContent || el.getAttribute("aria-label") || el.tagName,
          ...rect(el),
        })),
        addresses: [...card.querySelectorAll(".stealth-addr")].map((el) => lines(el)),
        longAddresses: [...card.querySelectorAll(".stealth-addr__long")].map(
          (el) => getComputedStyle(el).display !== "none",
        ),
        placeholders: [...card.querySelectorAll<HTMLInputElement>("input")].map((el) => {
          const style = getComputedStyle(el);
          const hint = getComputedStyle(el, "::placeholder");
          const text = document.createElement("span");
          text.textContent = el.placeholder;
          text.style.cssText = `position:absolute;white-space:pre;font:${hint.fontWeight} ${hint.fontSize} ${hint.fontFamily};letter-spacing:${hint.letterSpacing}`;
          document.body.append(text);
          const width = text.getBoundingClientRect().width;
          text.remove();
          const edges = [
            style.paddingLeft,
            style.paddingRight,
            style.borderLeftWidth,
            style.borderRightWidth,
          ];
          return edges.reduce((room, edge) => room - parseFloat(edge), el.offsetWidth) - width;
        }),
        appNames: [...card.querySelectorAll(".ramp-tile__name")].map((el) => lines(el)),
        rowSends: [...card.querySelectorAll(".stealth-send__actions")].map((el) => {
          const row = el.closest(".stealth-send__row")!.getBoundingClientRect();
          return row.right - el.getBoundingClientRect().right;
        }),
        text: {
          warn: style(".stealth-send__warn > svg", "color"),
          warnEdge: style(".stealth-send__warn", "borderTopColor"),
          ok: [...style(".stealth-send__ok", "color"), ...style(".stealth-send__check", "color")],
          error: style(".stealth-send__error", "color"),
          warnings: style(".stealth-send__warnings", "color"),
          quiet: [
            ...style(".stealth-send__note", "color"),
            ...style(".stealth-send__chain", "color"),
            ...style(".stealth-send__status", "color"),
            ...style(".stealth-addr", "color"),
            ...style(".stealth-send__quiet", "color"),
          ],
        },
      };
    });

    const shots = process.env.STEALTH_SEND_SHOTS;
    const shotTheme = SHOT_THEMES[theme];
    if (shots && shotTheme)
      await tab.screenshot({
        path: resolve(shots, `stealth-${screen.name}-${name}-${shotTheme}.png`),
        fullPage: true,
      });

    expect(layout.docWidth).toBeLessThanOrEqual(layout.viewport);
    for (const control of layout.controls) {
      expect(control.left, control.text).toBeGreaterThanOrEqual(layout.card.left);
      expect(control.right, control.text).toBeLessThanOrEqual(layout.card.right);
      if (control.text !== "INPUT") expect(control.height, control.text).toBeGreaterThanOrEqual(44);
    }
    for (const count of layout.addresses) expect(count).toBe(1);
    // 10 + 8 characters at normal text on a phone; 6 + 4 only at large text.
    for (const long of layout.longAddresses) expect(long, "10 + 8 address").toBe(scale === 1);
    for (const room of layout.placeholders) expect(room, "placeholder").toBeGreaterThanOrEqual(0);
    for (const count of layout.appNames) expect(count, "app name on one line").toBe(1);
    // A row's buttons sit at the row's right edge, wrapped or not.
    for (const gap of layout.rowSends) expect(gap, "row buttons right edge").toBeLessThan(1);

    const [page, cardFill] = layout.surfaces as [Rgba, Rgba];
    const card = over(cardFill, page);
    const check = (colors: Rgba[], min: number, what: string) => {
      for (const color of colors)
        expect(contrast(color, card), `${what} ${theme}`).toBeGreaterThanOrEqual(min);
    };
    check(layout.text.warn as Rgba[], 3, "warning icon");
    check(layout.text.warnEdge as Rgba[], 3, "warning edge");
    check(layout.text.warnings as Rgba[], 4.5, "warning text");
    check(layout.text.ok as Rgba[], 4.5, "ok text");
    check(layout.text.error as Rgba[], 4.5, "error text");
    check(layout.text.quiet as Rgba[], 4.5, "quiet text");

    await context.close();
  });

  it.each(THEMES)("highlights the linked line without moving anything (%s)", async (theme) => {
    const ready = { status: "ready", fee: 13_700n, stays: 336_300n, gets: "≈ 19.65 USD" } as const;
    const measure = async (linked: boolean, reducedMotion: "reduce" | "no-preference") => {
      const tab = await browser.newPage({ viewport: { width: 360, height: 900 }, reducedMotion });
      await tab.setContent(
        `<!doctype html><html data-look="candidate-d" data-theme="${theme}"><head><style>${css}</style></head>` +
          `<body style="margin:0;background:var(--obsidian)"><div class="send-card">` +
          `${withImages(renderToStaticMarkup(cashout({ ...ready, linked })))}</div></body></html>`,
      );
      const seen = await tab.evaluate(() => {
        // Its middle, where the tint is full.
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = 1_000;
        }
        const canvas = document.createElement("canvas").getContext("2d", {
          willReadFrequently: true,
        })!;
        const paint = (layers: Element[], text?: Element) => {
          for (const el of layers) {
            canvas.fillStyle = getComputedStyle(el).backgroundColor;
            canvas.fillRect(0, 0, 1, 1);
          }
          if (text) {
            canvas.fillStyle = getComputedStyle(text).color;
            canvas.fillRect(0, 0, 1, 1);
          }
          return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const line = document.querySelectorAll(".stealth-send__warnings > p")[1]!;
        const card = document.querySelector(".send-card")!;
        const layers = [document.body, card, line];
        return {
          boxes: [...card.querySelectorAll("*")].map((el) =>
            JSON.stringify(el.getBoundingClientRect()),
          ),
          plain: paint([document.body, card]),
          back: paint(layers),
          text: paint(layers, line),
        };
      });
      await tab.close();
      return seen;
    };
    const plain = await measure(false, "no-preference");
    expect(plain.back).toEqual(plain.plain);
    for (const motion of ["no-preference", "reduce"] as const) {
      const lit = await measure(true, motion);
      expect(lit.boxes).toEqual(plain.boxes);
      expect(lit.back).not.toEqual(lit.plain);
      const [text, back] = [lit.text, lit.back].map((rgb) => [...rgb, 1] as Rgba);
      expect(contrast(text!, back!), motion).toBeGreaterThanOrEqual(4.5);
    }
  });

  // A classic deployment whose frame asks for Candidate D has its attribute and the embed's.
  it.each(
    [
      ["classic", ""],
      ["candidate-d", ` data-look="candidate-d"`],
      ["mixed", ` data-look="candidate-d" data-embedded`],
    ].flatMap(([look, attributes]) => [344, 304, 288].map((width) => [look, width, attributes])),
  )(
    "keeps Selling and Stop selling first on the network's line (%s, %i px)",
    async (_look, width, attr) => {
      const { transfer } = JSON.parse(
        readFileSync(resolve(SRC, "test/fixtures/candidate-d-sweep-dom.json"), "utf8"),
      ) as { transfer: string };
      const height = width === 344 ? 542 : 515;
      const tab = await browser.newPage({ viewport: { width: Number(width), height } });
      await tab.setContent(
        `<!doctype html><html${attr} data-theme="dim"><head><style>${withFont(css)}</style></head>` +
          `<body style="margin:0">${transfer}</body></html>`,
      );
      const loaded = await tab.evaluate(async () => {
        const mono = getComputedStyle(document.body).getPropertyValue("--font-mono");
        return (await document.fonts.load(`12px ${mono}`)).map(({ family }) => family);
      });
      expect(loaded.join()).toContain("Monaspace Argon");
      const measure = (chainId: number, network: string) =>
        tab.evaluate(
          (markup) => {
            document.querySelector(".send-card")!.innerHTML = markup;
            return {
              sideways: document.documentElement.scrollWidth - window.innerWidth,
              rows: [...document.querySelectorAll(".stealth-send__row")].map((row) => {
                const line = row.querySelector(".stealth-send__chain")!;
                const text = document.createRange();
                text.selectNodeContents(line.lastChild!);
                const [a, b] = [row.getBoundingClientRect(), text.getBoundingClientRect()];
                return {
                  text: line.textContent,
                  lines: text.getClientRects().length,
                  height: a.height,
                  readable: parseFloat(getComputedStyle(line).fontSize) >= 11,
                  inside: b.left >= a.left && b.right <= a.right && b.bottom <= a.bottom,
                };
              }),
            };
          },
          // The testnet has no name here ("Chain 84532"): "Base Sepolia" is a letter longer.
          renderToStaticMarkup(
            list({
              rows: [row("a", chainId, 5_340_000n)],
              sales: [{ ...SELLING, chainId }],
              status: () => COPY.stopSellingFirst,
            }),
          )
            .replaceAll(`Chain ${chainId}`, network)
            .replace(
              /--chars:(\d+)/g,
              (_, n) => `--chars:${Number(n) + (chainId === 8453 ? 0 : 1)}`,
            ),
        );
      const fits = { lines: 1, readable: true, inside: true };
      const seen = await measure(8453, "Base");
      expect(seen).toMatchObject({
        sideways: 0,
        rows: [
          { text: "Base · Selling", ...fits },
          { text: "Base · Stop selling first.", ...fits },
        ],
      });
      // No taller than a payment with Send alone.
      expect(seen.rows[1]!.height).toBeLessThanOrEqual(66);
      // "Base Sepolia" leaves these words no room at 304 px and less: they wrap, inside the row.
      const lines = Number(width) < 344 ? {} : { lines: 1 };
      const staging = { readable: true, inside: true, ...lines };
      expect(await measure(84532, "Base Sepolia")).toMatchObject({
        sideways: 0,
        rows: [
          { text: "Base Sepolia · Selling", ...staging },
          { text: "Base Sepolia · Stop selling first.", ...staging },
        ],
      });
      await tab.close();
    },
  );

  // Classic nests the claims in Receive's card: phones leave them 160 to 210 px.
  it("keeps numbers whole in narrow cards at double text", async () => {
    const tab = await browser.newPage();
    const amounts = [20_000_000n, 1_234_567_891n];
    const quoted = amounts.map((amount) =>
      form(plain(FRIEND, false, false, [12_000n, amount - 12_000n]), "alice.eth", false, {
        ...(rows[0] as SendableRow),
        amount,
      }),
    );
    const markup = renderToStaticMarkup(
      <>
        {list({ rows: amounts.map((amount, i) => row(String(i), 42161, amount)) })}
        {quoted}
      </>,
    );
    await tab.setContent(
      `<!doctype html><html style="font-size:32px"><head><style>${css}</style></head>` +
        `<body><main>${markup}</main></body></html>`,
    );
    const broken = await tab.evaluate(() => {
      const found: string[] = [];
      for (let width = 160; width <= 380; width += 2) {
        document.querySelector("main")!.style.width = `${width}px`;
        for (const el of document.querySelectorAll(
          ".stealth-send__value, .stealth-send__facts dd",
        )) {
          const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text;
          const number = document.createRange();
          number.setStart(text, 0);
          number.setEnd(text, text.data.indexOf(" "));
          const lines = new Set([...number.getClientRects()].map((r) => Math.round(r.top)));
          if (lines.size > 1) found.push(`${text.data} at ${width} px`);
        }
      }
      return found;
    });
    expect(broken).toEqual([]);
    await tab.close();
  });
});
