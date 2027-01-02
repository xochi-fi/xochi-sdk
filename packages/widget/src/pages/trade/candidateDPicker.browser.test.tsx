/**
 * The Candidate D token picker in Playwright Chromium with the shipped
 * stylesheet, on the real picker markup (`candidate-d-picker-dom.json`, kept
 * current by candidateDPickerDom.test.tsx): the From token step, its network
 * step, the To network step with Transfer possible, and the network-only
 * step, at 440, 360 and 344 px and a 360 px widget at 125 % (288 CSS px), in the
 * dim, light and dark (high contrast) themes, plus two long variants (the
 * network step with PYUSD on Robinhood and a seven-digit balance; the token
 * step with PYUSD, "+12" badges and an eight-digit balance):
 *   - the frame fits the viewport, at most 440 px wide; nothing scrolls
 *     sideways; a short viewport scrolls the list, never the page;
 *   - Back, the Popular chips, the search and every row are at least 44 px
 *     in both directions;
 *   - no symbol or network name is cut, the chosen token's included; text is 11 px or
 *     more;
 *   - a row that can't be picked has a dashed edge, not only a colour, and
 *     its reason wraps rather than being cut;
 *     Transfer possible shows its icon beside its words;
 *   - a row's name, figures and copy button never overlap, its copy button
 *     fills it, its figures line up with the other rows', and a one-network
 *     token's address is whole or absent.
 *   - after a refused copy the whole address is inside its row, between the
 *     logo and the copy button, and no row moves.
 * Classic is held unchanged by candidateDShell.browser.test.tsx.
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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D picker suite");
}

const PICKERS = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-picker-dom.json"), "utf8"),
) as Record<string, string>;
const CAPTURED = [
  "from-token",
  "from-network",
  "to-network",
  "chain",
  "one-network",
  "refused",
] as const;
const STATES = [...CAPTURED, "long", "long-token"] as const;

/** The network step at its longest: PYUSD on Robinhood with a large balance. */
const long = (html: string): string =>
  html
    .replace(/class="cd-picker__symbol">Ethereum</, 'class="cd-picker__symbol">Robinhood<')
    .replaceAll("USDC", "PYUSD")
    .replaceAll('cd-picker__amount">125.43<', 'cd-picker__amount">1,234,567<');

/**
 * The token step at its longest: PYUSD, three badges and "+12", and an
 * eight-digit balance over its value in francs on every row.
 */
const longToken = (html: string): string =>
  html
    .replaceAll("USDC", "PYUSD")
    .replace(/cd-picker__more">\+\d+</g, 'cd-picker__more">+12<')
    .replace(/(cd-picker__amount">)[^<]+/g, "$112,345,678")
    .replace(/(cd-picker__value">)[^<]+/g, "$1CHF 12,345,678.90");

const picker = (state: (typeof STATES)[number]): string =>
  state === "long"
    ? long(PICKERS["from-network"] ?? "")
    : state === "long-token"
      ? longToken(PICKERS["from-token"] ?? "")
      : (PICKERS[state] ?? "");

const TARGETS = [
  ".cd-picker__back",
  ".cd-picker__chain",
  ".cd-picker__close",
  ".cd-picker__search",
  ".cd-picker__row",
  ".cd-picker__copy button",
].join(", ");

describe.skipIf(!available)("Candidate D picker", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (
    width: number,
    height: number,
    theme: "dim" | "light" | "dark",
    html: string,
  ) => {
    const context = await browser.newContext({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full"></main>${html}</body></html>`,
    );
    return { tab, context };
  };

  it("has every state captured", () => {
    expect(Object.keys(PICKERS).sort()).toEqual([...CAPTURED].sort());
    expect(picker("long")).toContain(">Robinhood<");
    expect(picker("long")).toContain(">1,234,567<");
    expect(picker("long-token")).toContain(">CHF 12,345,678.90<");
    expect(picker("long-token")).toContain('cd-picker__more">+12<');
    expect(picker("to-network")).toContain("Transfer possible");
  });

  it.each(["from-token", "to-network"] as const)(
    "draws one search focus ring (%s)",
    async (step) => {
      const { tab, context } = await open(360, 640, "dim", picker(step));
      await tab.emulateMedia({ reducedMotion: "no-preference" });
      const wrapper = tab.locator(".cd-picker__search");
      const input = wrapper.locator("input");
      const focusStyle = () =>
        wrapper.evaluate((element) => {
          const outer = getComputedStyle(element);
          const inner = getComputedStyle(element.querySelector("input")!);
          return {
            style: outer.outlineStyle,
            width: outer.outlineWidth,
            color: outer.outlineColor,
            inputOutline: inner.outlineStyle,
            inputShadow: inner.boxShadow,
          };
        });

      await input.click();
      expect(await focusStyle()).toMatchObject({
        style: "solid",
        width: "2px",
        inputOutline: "none",
        inputShadow: "none",
      });
      await tab.keyboard.press("Shift+Tab");
      expect((await focusStyle()).style).toBe("none");
      await tab.emulateMedia({ forcedColors: "active" });
      await tab.keyboard.press("Tab");
      const highlight = await wrapper.evaluate((element) => {
        const sample = element.ownerDocument.createElement("span");
        sample.style.color = "Highlight";
        element.append(sample);
        const color = getComputedStyle(sample).color;
        sample.remove();
        return color;
      });
      expect(await focusStyle()).toEqual({
        style: "solid",
        width: "2px",
        color: highlight,
        inputOutline: "none",
        inputShadow: "none",
      });
      await context.close();
    },
  );

  it.each(
    STATES.flatMap((state) =>
      [440, 360, 344, 320, 288].flatMap((width) =>
        (["dim", "light", "dark"] as const).map((theme) => ({ state, width, theme })),
      ),
    ),
  )("fits and takes 44 px targets ($state, $width px, $theme)", async ({ state, width, theme }) => {
    const { tab, context } = await open(width, 800, theme, picker(state));
    const result = await tab.evaluate((selector) => {
      const box = (element: Element) => element.getBoundingClientRect();
      const panel = document.querySelector(".cd-picker__panel") as HTMLElement;
      const list = document.querySelector(".cd-picker__list") as HTMLElement;
      const targets = Array.from(document.querySelectorAll(selector));
      const small = targets
        .filter((element) => box(element).width < 44 || box(element).height < 44)
        .map(
          (element) =>
            `${element.className} ${Math.round(box(element).width)}x${Math.round(box(element).height)}`,
        );
      const clipped = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-picker__symbol, .cd-picker__chosen"),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 0.5)
        .map((element) => element.textContent);
      const tiny = Array.from(document.querySelectorAll<HTMLElement>(".cd-picker *"))
        .filter((element) => element.closest(".sr-only") === null)
        .filter((element) =>
          Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
        )
        .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
        .map((element) => element.className);
      const reasonsCut = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.cd-picker__row[aria-disabled="true"] .cd-picker__muted',
        ),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 0.5)
        .map((element) => element.textContent);
      const disabled = Array.from(
        document.querySelectorAll<HTMLElement>('.cd-picker__row[aria-disabled="true"]'),
      ).map((row) => getComputedStyle(row).borderTopStyle);
      // Every balance and badge group inside its row, never cut.
      const spilled = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-picker__holding, .cd-picker__badges"),
      )
        .filter((element) => {
          const row = element.closest(".cd-picker__row");
          if (!row) return false;
          const r = box(row);
          const e = box(element);
          return (
            e.right > r.right + 0.5 ||
            e.left < r.left - 0.5 ||
            element.scrollWidth > element.clientWidth + 0.5
          );
        })
        .map((element) => element.textContent);
      const rowFaults = Array.from(document.querySelectorAll(".cd-picker__item")).flatMap(
        (item) => {
          const parts = Array.from(
            item.querySelectorAll(
              ".cd-picker__symbol, .cd-picker__badges > *, .cd-picker__amount, .cd-picker__value, .cd-picker__chevron, .icon-btn",
            ),
          )
            // What a row has no room for is under its edge, unseen.
            .filter((part) => {
              const line = part.closest(".cd-picker__badges");
              return line === null || box(part).top < box(line).bottom;
            });
          const over = parts.flatMap((a, index) =>
            parts
              .slice(index + 1)
              .filter(
                (b) =>
                  Math.min(box(a).right, box(b).right) - Math.max(box(a).left, box(b).left) > 0.5 &&
                  Math.min(box(a).bottom, box(b).bottom) - Math.max(box(a).top, box(b).top) > 0.5,
              )
              .map((b) => `${a.className} over ${b.className}`),
          );
          const button = item.querySelector(".icon-btn");
          const row = box(item.querySelector(".cd-picker__row")!);
          const line = item.querySelector(".cd-picker__badges");
          return [
            ...over,
            ...(button && box(button).height < row.height - 0.5 ? ["copy shorter than row"] : []),
            ...(line && box(line).height > 16.5 ? [`badges ${box(line).height}`] : []),
          ];
        },
      );
      const amountEdges = new Set(
        Array.from(document.querySelectorAll(".cd-picker__amount"), (e) =>
          Math.round(box(e).right),
        ),
      ).size;
      const transfer = document.querySelector(".cd-picker__transfer");
      // Network badges: 16 px marks with a gap, never overlapped (item 527).
      const badgeFaults = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-picker__badges"),
      ).flatMap((group) => {
        const marks = Array.from(group.querySelectorAll("img"), (img) => box(img));
        return marks.flatMap((mark, index) => [
          ...(Math.round(mark.width) === 16 && Math.round(mark.height) === 16
            ? []
            : [`size ${mark.width}x${mark.height}`]),
          ...(index > 0 && mark.left - marks[index - 1]!.right < 3.5
            ? [`gap ${mark.left - marks[index - 1]!.right}`]
            : []),
        ]);
      });
      return {
        badgeFaults,
        rowFaults,
        amountEdges,
        controls: targets.map((target) => target.classList[0]),
        panelWidth: box(panel).width,
        panelInside: box(panel).left >= 0 && box(panel).right <= window.innerWidth,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        listOverflow: list.scrollWidth - list.clientWidth,
        small,
        clipped,
        tiny,
        disabled,
        reasonsCut,
        spilled,
        transfer:
          transfer === null
            ? null
            : {
                icon: transfer.querySelector("svg") !== null,
                text: transfer.textContent,
              },
      };
    }, TARGETS);
    await context.close();
    expect(result.panelWidth).toBeLessThanOrEqual(440);
    expect(result.panelInside).toBe(true);
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
    expect(result.listOverflow).toBeLessThanOrEqual(0);
    const tokenStep = ["from-token", "one-network", "long-token"].includes(state);
    expect(result.controls).toContain("cd-picker__search");
    expect(result.controls).toContain("cd-picker__row");
    expect(result.controls).toContain(tokenStep ? "cd-picker__close" : "cd-picker__back");
    if (tokenStep) expect(result.controls).toContain("cd-picker__chain");
    if (!["from-token", "long-token", "chain"].includes(state))
      expect(result.controls).toContain("icon-btn");
    expect(result.small).toEqual([]);
    expect(result.clipped).toEqual([]);
    expect(result.tiny).toEqual([]);
    expect(result.disabled).toEqual(result.disabled.map(() => "dashed"));
    expect(result.reasonsCut).toEqual([]);
    expect(result.spilled).toEqual([]);
    expect(result.badgeFaults).toEqual([]);
    expect(result.rowFaults).toEqual([]);
    expect(result.amountEdges).toBeLessThanOrEqual(1);
    if (state === "chain") expect(result.disabled.length).toBeGreaterThan(0);
    if (state === "to-network")
      expect(result.transfer).toEqual({ icon: true, text: "Transfer possible" });
  });

  it.each(["from-token", "from-network"] as const)(
    "keeps the arrow beside a CHF balance and the address suffix intact at 288 px (%s)",
    async (step) => {
      const html = picker(step).replaceAll(
        'cd-picker__value">--',
        'cd-picker__value">CHF 2,028.82',
      );
      const { tab, context } = await open(288, 507, "light", html);
      // The shipped digits are wider than Chromium's fallback monospace.
      const font = readFileSync(resolve(SRC, "assets/fonts/MonaspaceArgon-Regular.woff2"));
      await tab.addStyleTag({
        content: `@font-face { font-family: "Monaspace Argon"; src: url(data:font/woff2;base64,${font.toString("base64")}); }`,
      });
      await tab.evaluate(() => document.fonts.ready);
      const row = tab.locator(
        step === "from-token"
          ? '.cd-picker__row[aria-label^="USDC,"]'
          : '.cd-picker__row[aria-label^="Base,"]',
      );
      expect(await row.locator(".cd-picker__value").innerText()).toContain("2,028.82");
      expect((await row.boundingBox())?.height).toBe(52);
      if (step === "from-token") {
        const arrow = await row.locator(".cd-picker__chevron").boundingBox();
        const value = await row.locator(".cd-picker__holding").boundingBox();
        expect(arrow!.x).toBeGreaterThan(value!.x + value!.width);
      } else {
        const address = row.locator(".cd-picker__muted");
        expect(await address.innerText()).toBe("0x8335…2913");
        expect(await address.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
      }
      await row.locator(".cd-picker__value").evaluate((value, token) => {
        value.textContent = token ? "CHF 148,148,146.67" : "CHF 74,073.33";
      }, step === "from-token");
      for (const width of [288, 303, 304, 305]) {
        await tab.setViewportSize({ width, height: 507 });
        const bounds = (await row.boundingBox())!;
        const holding = (await row.locator(".cd-picker__holding").boundingBox())!;
        expect(holding.x + holding.width).toBeLessThanOrEqual(bounds.x + bounds.width - 44);
        if (step === "from-token") {
          const arrow = (await row.locator(".cd-picker__chevron").boundingBox())!;
          expect(arrow.x).toBeGreaterThan(holding.x + holding.width);
          expect(arrow.y + arrow.height / 2).toBeCloseTo(bounds.y + bounds.height / 2, 0);
        } else {
          expect(
            await row.locator(".cd-picker__muted").evaluate((e) => e.scrollWidth - e.clientWidth),
          ).toBe(0);
        }
      }
      await context.close();
    },
  );

  it.each([440, 402, 374, 344, 288])(
    "shows a refused copy's whole address in its row and moves none (%i px)",
    async (width) => {
      const { tab, context } = await open(width, 800, "dim", picker("refused"));
      const result = await tab.evaluate(() => {
        const boxes = () =>
          Array.from(
            document.querySelectorAll(".cd-picker__panel, .cd-picker__item"),
            (element) => {
              const { top, bottom } = element.getBoundingClientRect();
              return [top, bottom];
            },
          );
        const whole = document.querySelector(".cd-picker__whole")!;
        const row = whole.parentElement!;
        const range = document.createRange();
        range.selectNodeContents(whole);
        const text = range.getBoundingClientRect();
        const icon = row.querySelector(".cd-picker__icon")!.getBoundingClientRect();
        const button = row.querySelector(".icon-btn")!.getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        const inside =
          text.left >= icon.right &&
          text.right <= button.left + 0.5 &&
          text.top >= bounds.top &&
          text.bottom <= bounds.bottom;
        const under = getComputedStyle(row.querySelector(".cd-picker__text")!).visibility;
        const refused = boxes();
        whole.remove();
        return { characters: whole.textContent?.length, inside, under, refused, idle: boxes() };
      });
      await context.close();
      expect(result.characters).toBe(42);
      expect(result.inside).toBe(true);
      expect(result.under).toBe("hidden");
      expect(result.refused).toEqual(result.idle);
    },
  );

  it.each([440, 288])("scrolls the list, not the page, in a short frame (%i px)", async (width) => {
    const { tab, context } = await open(width, 320, "dim", picker("from-token"));
    const result = await tab.evaluate(() => {
      const panel = document.querySelector(".cd-picker__panel") as HTMLElement;
      const list = document.querySelector(".cd-picker__list") as HTMLElement;
      // The captured token step has only two options. Extend it to exercise scrolling.
      for (let index = 0; index < 6; index++) {
        const row = list.firstElementChild!.cloneNode(true) as HTMLElement;
        row.removeAttribute("id");
        list.append(row);
      }
      const controls = panel.querySelectorAll(".cd-picker__close, .cd-picker__search");
      const tops = () => Array.from(controls, (control) => control.getBoundingClientRect().top);
      const before = tops();
      list.scrollTop = list.scrollHeight;
      const last = list.lastElementChild!.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      return {
        panelBottom: panel.getBoundingClientRect().bottom,
        listScroll: list.scrollTop,
        controlsStayVisible: tops().every((top, index) => top === before[index] && top >= 0),
        lastRowVisible: last.top >= bounds.top && last.bottom <= bounds.bottom,
        pageScroll: document.documentElement.scrollHeight - window.innerHeight,
      };
    });
    await context.close();
    expect(result.panelBottom).toBeLessThanOrEqual(320);
    expect(result.listScroll).toBeGreaterThan(0);
    expect(result.controlsStayVisible).toBe(true);
    expect(result.lastRowVisible).toBe(true);
    expect(result.pageScroll).toBeLessThanOrEqual(0);
  });

  it.each(
    [440, 360, 320].flatMap((width) =>
      (["dim", "light", "dark"] as const).map((theme) => ({ width, theme })),
    ),
  )("keeps one aligned search frame under focus ($width px, $theme)", async ({ width, theme }) => {
    const { tab, context } = await open(width, 800, theme, picker("from-token"));
    const input = tab.locator(".cd-picker__search input");
    await input.focus();
    await input.fill("a very long token query that has no matching result");
    const result = await tab.locator(".cd-picker__search").evaluate((field) => {
      const input = field.querySelector("input") as HTMLInputElement;
      const icon = field.querySelector(".cd-picker__search-icon") as HTMLElement;
      const box = field.getBoundingClientRect();
      const iconBox = icon.getBoundingClientRect();
      const style = getComputedStyle(field);
      const inputStyle = getComputedStyle(input);
      return {
        height: box.height,
        outline: style.outlineStyle,
        shadow: style.boxShadow,
        border: style.borderTopColor,
        fontSize: parseFloat(inputStyle.fontSize),
        caret: inputStyle.caretColor,
        iconOffset: Math.abs(iconBox.top + iconBox.height / 2 - (box.top + box.height / 2)),
        value: input.value,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    await context.close();
    expect(result.height).toBeGreaterThanOrEqual(44);
    // One indicator: the wrapper outline from #396, never a second inset shadow.
    expect(result.outline).toBe("solid");
    expect(result.shadow).toBe("none");
    expect(result.fontSize).toBeGreaterThanOrEqual(16);
    expect(result.caret).not.toBe("auto");
    expect(result.iconOffset).toBeLessThanOrEqual(1);
    expect(result.value).toContain("no matching result");
    expect(result.overflow).toBeLessThanOrEqual(0);
  });

  it("keeps the focused field usable at 200% browser zoom", async () => {
    const { tab, context } = await open(320, 800, "dim", picker("from-token"));
    const session = await context.newCDPSession(tab);
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    const input = tab.locator(".cd-picker__search input");
    await input.focus();
    const result = await input.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        focused: document.activeElement === element,
        fontSize: parseFloat(getComputedStyle(element).fontSize),
        inside: box.left >= 0 && box.right <= innerWidth,
        overflow: document.documentElement.scrollWidth - innerWidth,
        scale: visualViewport?.scale,
      };
    });
    await context.close();
    expect(result.focused).toBe(true);
    expect(result.fontSize).toBeGreaterThanOrEqual(16);
    expect(result.inside).toBe(true);
    expect(result.overflow).toBeLessThanOrEqual(0);
    expect(result.scale).toBe(2);
  });
});
