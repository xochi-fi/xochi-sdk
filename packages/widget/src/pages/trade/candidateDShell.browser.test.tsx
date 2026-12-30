/**
 * Candidate D's section bar, frame and main action (Playwright Chromium, the
 * shipped stylesheet), at 440 and 360 px and a 360 px widget at 125 % (288
 * CSS px), in the dim and light themes, with the widest bar (Claim's count):
 *   - every label fits its tab, the bar fits the frame, nothing scrolls
 *     sideways;
 *   - the bar is the frame's width and the chosen tab sits on the frame,
 *     covering its top border;
 *   - every tab, the chosen one too, is at least 44 px wide and takes a tap
 *     44 px tall (its strip reaches up, never into the frame);
 *   - with the account chip above the bar (a real 44 px box, 11 px type),
 *     the chip and the tabs each keep their own taps;
 *   - the main action is 44 px tall and coral; disabled, it is a well.
 * Classic parity: without `data-look`, every element's computed style, its
 * ::before and ::after included, is the same with and without the look's
 * sheets (dim, light and dark; 440, 360 and 288 px; Swap and Activity
 * chosen), on a classic shell fixture and on the real Trade tree
 * (`test/fixtures/classic-trade-dom.json`), so classic renders as if
 * candidate-d/ did not exist.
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

import { candidateDNav } from "./candidateDNav.js";
import { WidgetTabs } from "./WidgetTabs.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D shell suite");
}

const tabs = candidateDNav({
  tabs: [
    { id: "trade", label: "Trade" },
    { id: "send", label: "Transfer" },
    { id: "activity", label: "Activity" },
    { id: "claims", label: "Claims", count: 3, countLabel: "ready to claim" },
  ],
  modes: ["swap", "onramp", "offramp"],
});

const classicTabs = [
  { id: "trade", label: "Trade" },
  { id: "send", label: "Transfer" },
  { id: "activity", label: "Activity" },
  { id: "claims", label: "Claims", count: 3, countLabel: "ready to claim" },
] as const;

const page = (
  active: "swap" | "activity" | "send",
  disabled = false,
  { chip = false }: { chip?: boolean } = {},
): string =>
  renderToStaticMarkup(
    <main className="launch-screen launch-screen--full">
      <div className="widget-bar">
        <WidgetTabs baseId="w" tabs={tabs} active={active} onSelect={() => undefined} />
        {chip && (
          <button type="button" className="connect-wallet-btn connected account-chip">
            0x7a3F…9c21
          </button>
        )}
      </div>
      <div className="widget-panel" role="tabpanel">
        <div className="trade-card">
          <p>From</p>
          <button type="button" className="submit-btn" disabled={disabled}>
            Connect wallet
          </button>
        </div>
      </div>
    </main>,
  );

describe.skipIf(!available)("Candidate D shell", () => {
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
    body: string,
    attrs = ' data-look="candidate-d"',
  ): Promise<import("playwright").Page> => {
    const context = await browser.newContext({ viewport: { width, height: 500 } });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html${attrs}><head><style>${css}</style></head>` +
        `<body style="margin:0">${body}</body></html>`,
    );
    return tab;
  };

  it("removes the high-fee recipient gap only for short Transfer reviews with the widget wallet", async () => {
    const page = await open(
      344,
      '<section class="send-quote"><div class="trade-card trade-card--own-wallet">' +
        '<section class="stealth-payee-note">Recipient</section><div class="high-fee-review">' +
        '<p class="decline-guidance__title">High fee for this small transfer</p></div></div></section>',
    );
    try {
      const gap = () =>
        page.locator(".stealth-payee-note").evaluate((el) => getComputedStyle(el).marginTop);
      expect(await gap()).toBe("0px");
      await page.locator("p").evaluate((el) => {
        el.classList.add("high-fee-review__failed");
        el.textContent = "Sign-in failed. Try again.";
      });
      expect(await gap()).toBe("0px");
      await page.setViewportSize({ width: 344, height: 630 });
      expect(await gap()).toBe("8px");
      await page.setViewportSize({ width: 344, height: 542 });
      await page
        .locator(".trade-card")
        .evaluate((el) => el.classList.remove("trade-card--own-wallet"));
      expect(await gap()).toBe("8px");
      await page.locator(".trade-card").evaluate((el) => {
        el.classList.add("trade-card--own-wallet");
        el.querySelector(".high-fee-review")!.remove();
      });
      expect(await gap()).toBe("8px");
    } finally {
      await page.context().close();
    }
  });

  it("fits a wallet icon and counted tabs with full keyboard and tap targets", async () => {
    const page = await open(
      344,
      renderToStaticMarkup(
        <main className="launch-screen launch-screen--full">
          <div className="widget-bar widget-bar--compact">
            <WidgetTabs
              baseId="w"
              tabs={[...classicTabs]}
              active="trade"
              onSelect={() => undefined}
            />
            <button className="prefs-pill prefs-pill--compact" aria-label="Wallet preferences" />
            <button className="account-chip connect-wallet-btn connected">0xFCAd…377c</button>
          </div>
        </main>,
      ),
      "",
    );
    try {
      await page.keyboard.press("Tab");
      for (const count of [3, 99, 999, 9999]) {
        const ok = await page.evaluate((n) => {
          document.querySelector(".claims-nudge__count")!.textContent = String(n);
          return [...document.querySelectorAll<HTMLElement>('[role="tab"],.prefs-pill')].every(
            (el, i) => {
              el.focus();
              const r = el.getBoundingClientRect();
              const style = getComputedStyle(el);
              return (
                r.width >= (i === 0 ? 60 : 44) &&
                r.height >= 44 &&
                el.scrollWidth <= el.clientWidth &&
                parseFloat(style.outlineOffset) <= -2 &&
                parseFloat(style.outlineWidth) >= 2 &&
                Array.from({ length: 44 }, (_, j) =>
                  el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + j + 0.5)),
                ).every(Boolean)
              );
            },
          );
        }, count);
        expect(ok, String(count)).toBe(true);
      }
      const bar = page.locator(".widget-bar");
      for (const tab of classicTabs) {
        for (const preferences of [true, false]) {
          const markup = renderToStaticMarkup(
            <>
              <WidgetTabs baseId="w" tabs={[tab]} active={tab.id} onSelect={() => undefined} />
              {preferences && <button className="prefs-pill prefs-pill--compact" />}
              <button className="account-chip connect-wallet-btn connected">0xFCAd…377c</button>
            </>,
          );
          await bar.evaluate((el, html) => {
            el.innerHTML = html;
          }, markup);
          const neighbour = bar.locator(preferences ? ".prefs-pill" : "[role=tab]");
          for (const wrapped of [false, true]) {
            if (wrapped)
              await bar.locator(".widget-tabs").evaluate((el) => (el.style.flexBasis = "100%"));
            const box = (await neighbour.boundingBox())!;
            const chip = (await bar.locator(".account-chip").boundingBox())!;
            expect(
              chip.y >= box.y + box.height || (preferences && box.y > (await bar.boundingBox())!.y),
            ).toBe(wrapped);
            await neighbour.evaluate((el) =>
              el.addEventListener("click", () => el.setAttribute("data-hit", "yes"), {
                once: true,
              }),
            );
            await page.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
            expect(await neighbour.getAttribute("data-hit")).toBe("yes");
            await neighbour.evaluate((el) => el.removeAttribute("data-hit"));
            const account = bar.locator(".account-chip");
            const openEdges = [chip.x + chip.width + 3];
            if (chip.y >= box.y + box.height) openEdges.push(chip.x - 3);
            for (const x of openEdges) {
              await account.evaluate((el) =>
                el.addEventListener("click", () => el.setAttribute("data-hit", "yes"), {
                  once: true,
                }),
              );
              await page.mouse.click(x, chip.y + chip.height / 2);
              expect(await account.getAttribute("data-hit")).toBe("yes");
              await account.evaluate((el) => el.removeAttribute("data-hit"));
            }
          }
        }
      }
      for (const width of [344, 401]) {
        await page.setViewportSize({ width, height: 542 });
        for (const preferences of [false, true]) {
          for (const count of [0, 3, 9999]) {
            const tabs = [
              ...(width === 401 ? [{ ...classicTabs[0], attention: true }] : []),
              classicTabs[1],
              { ...classicTabs[3], count },
            ];
            for (const subset of width === 344 ? [[classicTabs[1]], tabs] : [tabs]) {
              const markup = renderToStaticMarkup(
                <>
                  <WidgetTabs baseId="w" tabs={subset} active="send" onSelect={() => undefined} />
                  {preferences && <button className="prefs-pill prefs-pill--compact" />}
                  <button className="account-chip connect-wallet-btn connected">0xFCAd…377c</button>
                </>,
              );
              const result = await bar.evaluate((el, html) => {
                el.innerHTML = html;
                const chip = el.querySelector(".account-chip")!.getBoundingClientRect();
                const top = el.getBoundingClientRect().top;
                const fit = [...el.querySelectorAll('[role="tab"],.prefs-pill')].every((item) => {
                  const r = item.getBoundingClientRect();
                  const badge = item.querySelector(".claims-nudge__count")?.getBoundingClientRect();
                  return (
                    r.top === top &&
                    r.width >= 44 &&
                    item.scrollWidth <= item.clientWidth &&
                    (!badge || badge.right <= r.right) &&
                    Array.from({ length: 44 }, (_, j) =>
                      item.contains(document.elementFromPoint(r.left + r.width / 2, top + j + 0.5)),
                    ).every(Boolean)
                  );
                });
                return { fit, beside: chip.top < top + 44 };
              }, markup);
              expect(result.fit).toBe(true);
              if (!preferences || count < 9999 || subset.length === 1) {
                expect(result.beside).toBe(true);
              }
            }
          }
        }
      }
    } finally {
      await page.context().close();
    }
  });

  it.each([
    ["beside Wallet preferences in a 460 px frame", 460, 0, true],
    ["in a 344 px frame with 3 claims", 344, 3, false],
    ["in a 344 px frame with 99 claims", 344, 99, false],
  ])("keeps the classic tabs on one line %s", async (_, width, count, preferences) => {
    const tab = await open(
      width,
      renderToStaticMarkup(
        <main className="launch-screen launch-screen--full">
          <div className="widget-bar">
            <WidgetTabs
              baseId="w"
              tabs={classicTabs.map((item) => (item.id === "claims" ? { ...item, count } : item))}
              active="trade"
              onSelect={() => undefined}
            />
            {preferences && (
              <button type="button" className="prefs-pill prefs-pill--compact">
                Wallet preferences
              </button>
            )}
          </div>
        </main>,
      ),
      "",
    );
    const bar = await tab.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
      return { height: box(".widget-bar").height, tabs: box(".widget-tabs").height };
    });
    await tab.context().close();
    expect(bar).toEqual({ height: 44, tabs: 44 });
  });

  it.each(
    [440, 360, 288].flatMap((width) =>
      (["dim", "light"] as const).flatMap((theme) =>
        (["swap", "activity", "send"] as const).map((active) => ({ width, theme, active })),
      ),
    ),
  )("fits and sits on the frame at $width px ($theme, $active)", async (view) => {
    const theme = view.theme === "dim" ? "" : ` data-theme="${view.theme}"`;
    const tab = await open(view.width, page(view.active), ` data-look="candidate-d"${theme}`);
    const result = await tab.evaluate(() => {
      const box = (element: Element) => element.getBoundingClientRect();
      const bar = document.querySelector(".widget-tabs") as HTMLElement;
      const frame = document.querySelector(".launch-screen > .widget-panel") as HTMLElement;
      const all = Array.from(bar.querySelectorAll<HTMLElement>("[role=tab]"));
      const chosen = all.find((t) => t.getAttribute("aria-selected") === "true") as HTMLElement;
      const strips = all.map((t) => {
        const r = box(t);
        const x = r.left + r.width / 2;
        // 43 px above the tab's bottom edge, and 1 px above it.
        return [r.bottom - 43, r.bottom - 1].every((y) => document.elementFromPoint(x, y) === t);
      });
      const narrow = all.filter((t) => box(t).width < 44).map((t) => t.textContent);
      const cta = document.querySelector(".submit-btn") as HTMLElement;
      // The label's own box inside the tab's content box (scrollWidth would
      // count the chosen tab's corners, which sit outside it on purpose).
      const clipped = all.filter((t) => {
        const label = document.createRange();
        label.selectNodeContents(t.firstChild as Node);
        const text = label.getBoundingClientRect();
        const r = box(t);
        const style = getComputedStyle(t);
        return (
          text.left < r.left + parseFloat(style.paddingLeft) - 0.5 ||
          text.right > r.right - parseFloat(style.paddingRight) + 0.5
        );
      });
      return {
        clipped: clipped.map((t) => t.textContent),
        barOverflow: bar.scrollWidth - bar.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        bar: { left: box(bar).left, right: box(bar).right, bottom: box(bar).bottom },
        frame: { left: box(frame).left, right: box(frame).right, top: box(frame).top },
        chosenBottom: box(chosen).bottom,
        strips,
        narrow,
        cta: { height: box(cta).height, background: getComputedStyle(cta).backgroundColor },
        minFont: Math.min(...all.map((t) => parseFloat(getComputedStyle(t).fontSize))),
      };
    });
    expect(result.clipped).toEqual([]);
    expect(result.barOverflow).toBeLessThanOrEqual(0);
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
    expect(result.minFont).toBeGreaterThanOrEqual(11);
    expect(result.bar.left).toBeCloseTo(result.frame.left, 0);
    expect(result.bar.right).toBeCloseTo(result.frame.right, 0);
    // The chosen tab covers the frame's 1 px top border.
    expect(result.chosenBottom).toBeCloseTo(result.frame.top + 1, 0);
    expect(result.strips).toEqual(result.strips.map(() => true));
    expect(result.narrow).toEqual([]);
    expect(result.cta.height).toBeGreaterThanOrEqual(44);
    expect(result.cta.background).toBe(
      view.theme === "light" ? "rgb(196, 98, 28)" : "rgb(255, 205, 156)",
    );
  });

  it.each([440, 360, 288])(
    "keeps the account chip's tap and every tab's apart at %i px",
    async (width) => {
      const tab = await open(width, page("swap", false, { chip: true }));
      const result = await tab.evaluate(() => {
        const box = (element: Element) => element.getBoundingClientRect();
        const chip = document.querySelector(".account-chip") as HTMLElement;
        const c = box(chip);
        const tabs = Array.from(document.querySelectorAll<HTMLElement>("[role=tab]"));
        return {
          // The chip is a real 44 px box (no strip past it): its centre and
          // its foot take the tap, and nothing under it does.
          chip:
            c.height >= 44 &&
            [c.top + c.height / 2, c.bottom - 1].every(
              (y) => document.elementFromPoint(c.left + c.width / 2, y) === chip,
            ) &&
            document.elementFromPoint(c.left + c.width / 2, c.bottom + 1) !== chip,
          // The top of each tab's strip, also under the chip's column.
          tabs: tabs.map((t) => {
            const r = box(t);
            const xs = [r.left + 2, r.left + r.width / 2, r.right - 2];
            return xs.every((x) => document.elementFromPoint(x, r.bottom - 43) === t);
          }),
          gap: Math.min(...tabs.map((t) => box(t).bottom - 44)) - c.bottom,
        };
      });
      expect(result.chip).toBe(true);
      expect(result.tabs).toEqual(result.tabs.map(() => true));
      // The tabs' strips start clear of the chip's box.
      expect(result.gap).toBeGreaterThanOrEqual(5);
    },
  );

  it("keeps a disabled main action off coral, at full opacity", async () => {
    const tab = await open(440, page("swap", true));
    const cta = await tab.evaluate(() => {
      const style = getComputedStyle(document.querySelector(".submit-btn") as HTMLElement);
      return { background: style.backgroundColor, opacity: style.opacity };
    });
    expect(cta.opacity).toBe("1");
    expect(cta.background).not.toBe("rgb(255, 205, 156)");
  });

  it("leaves the markup classic without data-look", async () => {
    const tab = await open(440, page("swap"), "");
    const styles = await tab.evaluate(() => {
      const chosen = document.querySelector("[role=tab][aria-selected=true]") as HTMLElement;
      const frame = document.querySelector(".launch-screen > .widget-panel") as HTMLElement;
      const cta = document.querySelector(".submit-btn") as HTMLElement;
      return {
        tabRadius: getComputedStyle(chosen).borderTopLeftRadius,
        tabFont: getComputedStyle(chosen).fontSize,
        frameBorder: getComputedStyle(frame).borderTopWidth,
        cta: getComputedStyle(cta).backgroundColor,
      };
    });
    // Classic: no tab on a frame, the panel has no frame, and the action is
    // the classic gradient (no solid coral).
    expect(styles.tabRadius).not.toBe("8px 8px 0px 0px");
    expect(styles.tabFont).not.toBe("12px");
    expect(styles.frameBorder).toBe("0px");
    expect(styles.cta).not.toBe("rgb(255, 205, 156)");
  });
  it.each([344, 390, 1280])("gives classic's slider the room around it (%i px)", async (width) => {
    const { swap } = JSON.parse(
      readFileSync(resolve(SRC, "test/fixtures/classic-trade-dom.json"), "utf8"),
    ) as { swap: string };
    const tab = await open(width, swap, "");
    const found = await tab.evaluate(() => {
      const card = document.querySelector(".trade-card") as HTMLElement;
      const before = card.getBoundingClientRect().height;
      const pay = document.querySelector("#swap-pay-amount")?.closest(".input-group");
      pay?.insertAdjacentHTML(
        "beforeend",
        '<span class="amount-slider"><input type="range"></span>',
      );
      const slider = document.querySelector(".amount-slider input")?.getBoundingClientRect();
      const token = pay?.querySelector("button")?.getBoundingClientRect();
      const flip = document.querySelector(".swap-btn")?.getBoundingClientRect();
      if (!slider || !token || !flip) throw new Error("no form");
      return {
        grown: card.getBoundingClientRect().height - before,
        touch: slider.height,
        overToken: token.bottom - slider.top,
        overFlip: slider.bottom - flip.top,
      };
    });
    expect(found.touch).toBe(44);
    // 44 px of slider, all out of the gaps around it: no taller than without it.
    expect(found.grown).toBeLessThanOrEqual(0);
    expect(found.overToken).toBeLessThanOrEqual(0);
    // Its 4 px touch margin included.
    expect(found.overFlip).toBeLessThanOrEqual(-4);
  });

  // Classic parity: the shipped stylesheet with and without the look's
  // sheets, on classic markup (no data-look), must compute the same styles.
  const without = css.replace(stylesheet(resolve(SRC, "styles/candidate-d/index.css")), "");
  const classicPage = (active: "trade" | "activity"): string =>
    renderToStaticMarkup(
      <main className="launch-screen launch-screen--full">
        <div className="widget-bar">
          <WidgetTabs baseId="w" tabs={classicTabs} active={active} onSelect={() => undefined} />
          <button type="button" className="connect-wallet-btn connected account-chip">
            0x7a3F…9c21
          </button>
        </div>
        <div className="widget-panel" role="tabpanel">
          <div className="widget-bar">
            <WidgetTabs
              baseId="m"
              tabs={[
                { id: "swap", label: "Swap" },
                { id: "onramp", label: "Buy" },
                { id: "offramp", label: "Cash out" },
              ]}
              active="swap"
              label="Trade mode"
              className="widget-tabs trade-modes"
              onSelect={() => undefined}
            />
          </div>
          <div className="widget-panel">
            <div className="trade-card">
              <div className="trade-card__body">
                <p>From</p>
              </div>
              <button type="button" className="submit-btn" data-state="idle">
                Swap
              </button>
              <button type="button" className="submit-btn loading" data-state="quoting">
                Quoting
              </button>
              <button type="button" className="submit-btn" disabled>
                Enter an amount
              </button>
            </div>
          </div>
          <div className="send-card">
            <p className="send-note">Send</p>
          </div>
        </div>
        <p className="send-note">Note</p>
      </main>,
    );

  type Styles = Record<string, Record<string, string>>;

  /** Every element's computed style and its ::before and ::after, by position. */
  const computed = async (
    sheet: string,
    width: number,
    theme: "dim" | "light" | "dark",
    active: "trade" | "activity",
    markup: (active: "trade" | "activity") => string = classicPage,
  ): Promise<Styles> => {
    const context = await browser.newContext({
      viewport: { width, height: 700 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await tab.setContent(
      `<!doctype html><html${attr}><head><style>${sheet}</style>` +
        `<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>` +
        `</head><body style="margin:0">${markup(active)}</body></html>`,
    );
    const styles = await tab.evaluate(() => {
      const out: Record<string, Record<string, string>> = {};
      Array.from(document.body.querySelectorAll("*")).forEach((element, index) => {
        for (const pseudo of [null, "::before", "::after"]) {
          const style = getComputedStyle(element, pseudo);
          // Sorted: Chromium lists custom properties in no stable order.
          const props: Record<string, string> = {};
          for (const name of Array.from(style).sort()) props[name] = style.getPropertyValue(name);
          out[`${String(index)} ${element.tagName}.${element.className}${pseudo ?? ""}`] = props;
        }
      });
      return out;
    });
    await context.close();
    return styles;
  };

  it("finds the look's sheets inside the shipped stylesheet", () => {
    expect(without.length).toBeLessThan(css.length);
    expect(without).not.toContain('data-look="candidate-d"');
  });

  it.each(
    (["dim", "light", "dark"] as const).flatMap((theme) =>
      [440, 360, 288].flatMap((width) =>
        (["trade", "activity"] as const).map((active) => ({ theme, width, active })),
      ),
    ),
  )(
    "computes classic's styles unchanged with the look's sheets ($theme, $width px, $active)",
    async ({ theme, width, active }) => {
      const before = await computed(without, width, theme, active);
      const after = await computed(css, width, theme, active);
      expect(Object.keys(after)).toEqual(Object.keys(before));
      expect(Object.keys(before).length).toBeGreaterThan(60);
      const changed = Object.entries(after).flatMap(([key, props]) =>
        Object.entries(props)
          .filter(([name, value]) => before[key]?.[name] !== value)
          .map(([name, value]) => `${key} ${name}: ${before[key]?.[name]} -> ${value}`),
      );
      expect(changed).toEqual([]);
    },
  );

  // The same over the real classic Trade tree: the widget's <main> captured
  // from the real `Widget` in Chromium (staging config, classic, disconnected;
  // image sources dropped), on Swap and on Activity. Capture it again when
  // Trade's classic markup changes.
  const TRADE = JSON.parse(
    readFileSync(resolve(SRC, "test/fixtures/classic-trade-dom.json"), "utf8"),
  ) as Record<"swap" | "activity", string>;
  const tradeTree = (active: "trade" | "activity"): string =>
    TRADE[active === "trade" ? "swap" : "activity"];

  it.each(
    (["dim", "light", "dark"] as const).flatMap((theme) =>
      [440, 360, 288].flatMap((width) =>
        (["trade", "activity"] as const).map((active) => ({ theme, width, active })),
      ),
    ),
  )(
    "computes the real Trade tree's styles unchanged ($theme, $width px, $active)",
    async ({ theme, width, active }) => {
      const before = await computed(without, width, theme, active, tradeTree);
      const after = await computed(css, width, theme, active, tradeTree);
      expect(Object.keys(after)).toEqual(Object.keys(before));
      expect(Object.keys(before).length).toBeGreaterThan(300);
      const changed = Object.entries(after).flatMap(([key, props]) =>
        Object.entries(props)
          .filter(([name, value]) => before[key]?.[name] !== value)
          .map(([name, value]) => `${key} ${name}: ${before[key]?.[name]} -> ${value}`),
      );
      expect(changed).toEqual([]);
    },
  );
});
