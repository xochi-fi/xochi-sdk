/**
 * The other tabs in the Candidate D look (D9, tokens only) in Playwright
 * Chromium with the shipped stylesheet, on the real markup
 * (`candidate-d-other-dom.json`, kept current by candidateDOtherDom.test.tsx):
 * Ramp's Buy and Cash out, Transfer, Claim, Activity, a swap receipt and
 * toasts, and the dense states (twelve Activity rows and one expanded, a
 * claims list of six, the Wrap modal, Transfer's send quote), at 440 and
 * 360 px and a 360 px widget at 125 % (288 CSS px), in the dim, light and
 * dark (high contrast) themes:
 *   - nothing scrolls sideways;
 *   - no text under 11 px, nothing in uppercase;
 *   - every button, link and field takes a 44 px tap down its centre and
 *     across its middle (a strip counts, as in tap-targets.css);
 *   - the surface's main action, where one is live, is the look's coral;
 *   - Activity's status badges and links read at 4.5:1 on what they sit on;
 *   - each toast tone has its own edge and a leading mark that names it.
 * And the swap card that Transfer's send quote moves into the send panel
 * paints exactly as it does outside it: nothing scoped to the other tabs
 * reaches it.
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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D other-tabs suite");
}

const OTHER = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-other-dom.json"), "utf8"),
) as Record<string, string>;
const STATES = [
  "buy",
  "cashout",
  "transfer",
  "claim",
  "activity",
  "receipt",
  "toast",
  "activityRows",
  "activityExpanded",
  "claimsList",
  "wrap",
  "sendQuote",
] as const;
/** Portaled over the widget rather than a tab panel inside its frame. */
const OVER = new Set(["receipt", "toast", "wrap"]);
const THEMES = ["dim", "light", "dark"] as const;

/** A read-only output out of the tab order (the quote's receive amount) is no target. */
const TARGETS =
  'button, a[href], input:not([type="hidden"]):not([readonly][tabindex="-1"]), select, [role="tab"]';
/** Long enough to run past one screen: the frame grows to fit them (frameHeight). */
const TALL = new Set(["activityRows", "activityExpanded", "claimsList", "sendQuote"]);

describe.skipIf(!available)("Candidate D other tabs", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (width: number, theme: "dim" | "light" | "dark", state: string) => {
    const context = await browser.newContext({
      viewport: { width, height: TALL.has(state) ? 4000 : 900 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    const html = OTHER[state] ?? "";
    const body = OVER.has(state)
      ? `<main class="launch-screen launch-screen--full"></main>${html}`
      : `<main class="launch-screen launch-screen--full">${html}</main>`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style>` +
        `<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>` +
        `</head><body style="margin:0">${body}</body></html>`,
    );
    return { tab, context };
  };

  it("has every state captured", () => {
    expect(Object.keys(OTHER).sort()).toEqual([...STATES].sort());
  });

  it.each(
    STATES.flatMap((state) =>
      [440, 360, 288].flatMap((width) => THEMES.map((theme) => ({ state, width, theme }))),
    ),
  )(
    "fits, keeps 11 px and 44 px taps ($state, $width px, $theme)",
    async ({ state, width, theme }) => {
      const { tab, context } = await open(width, theme, state);
      const result = await tab.evaluate((selector) => {
        const box = (element: Element) => element.getBoundingClientRect();
        const visible = (element: Element): boolean => {
          const r = box(element);
          const style = getComputedStyle(element);
          // checkVisibility: a closed <details> keeps its content's boxes but
          // paints none of it.
          return (
            r.width > 0 &&
            r.height > 0 &&
            style.visibility !== "hidden" &&
            element.checkVisibility()
          );
        };
        const hits = (element: Element, x: number, y: number) => {
          const hit = document.elementFromPoint(x, y);
          // The control or something inside it; an ancestor is not a hit.
          return hit !== null && (hit === element || element.contains(hit));
        };
        const short = Array.from(document.querySelectorAll<HTMLElement>(selector))
          .filter(visible)
          .filter((element) => element.closest(".sr-only") === null)
          // Item 61's overview owns a documented compact-target exception.
          // accountOverview.browser.test.tsx holds its rows at 36px with 8px gaps.
          .filter(
            (element) =>
              element.closest('[data-tap-target-exemption="compact-wallet-overview"]') === null,
          )
          .filter((element) => {
            // A long list scrolls inside its own box (Claim on a phone): bring
            // the control into view, as the sweep does.
            element.scrollIntoView({ block: "center", inline: "center" });
            const r = box(element);
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const across = [-21, 0, 21].every((d) => hits(element, cx + d, cy));
            // Its 44 px need not lie evenly around the drawn box (Send's first line).
            let [up, down] = [0, 0];
            while (up < 43 && hits(element, cx, cy - up - 1)) up++;
            while (down < 43 && hits(element, cx, cy + down + 1)) down++;
            return !(across && up + down + 1 >= 43);
          })
          .map(
            (element) =>
              `${element.tagName.toLowerCase()}.${element.className} "${(element.textContent?.trim() || element.getAttribute("aria-label") || "").slice(0, 24)}" ${Math.round(box(element).width)}x${Math.round(box(element).height)}`,
          );
        const tiny = Array.from(document.querySelectorAll<HTMLElement>("body *"))
          .filter(visible)
          .filter((element) => element.closest(".sr-only") === null)
          .filter((element) =>
            Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
          )
          .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
          .map((element) => `${element.className} ${getComputedStyle(element).fontSize}`);
        const cta = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            ".send-cta, .modal-btn--confirm, .btn--primary",
          ),
        )
          .filter(visible)
          .filter((button) => !button.disabled)
          .map((button) => getComputedStyle(button).backgroundColor);
        const upper = Array.from(document.querySelectorAll<HTMLElement>("body *"))
          .filter(visible)
          .filter((element) => getComputedStyle(element).textTransform === "uppercase")
          .map((element) => element.className);
        // The theme's coral, as the look paints it (high contrast has its own).
        const probe = document.createElement("span");
        probe.style.background = "var(--cd-cta)";
        document.body.appendChild(probe);
        const coral = getComputedStyle(probe).backgroundColor;
        probe.remove();
        // WCAG contrast of an element's text on what it sits on: its own and
        // its ancestors' fills laid over the page.
        const rgba = (value: string): number[] => {
          const n = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
          const srgb = value.startsWith("color(srgb");
          const [r, g, b] = srgb ? n.slice(0, 3).map((c) => c * 255) : n.slice(0, 3);
          return [r, g, b, n[3] ?? 1];
        };
        const over = (top: number[], base: number[]): number[] =>
          [0, 1, 2].map((i) => top[3] * top[i] + (1 - top[3]) * base[i]).concat(1);
        const fill = (element: Element): number[] => {
          const layers: number[][] = [];
          for (let at: Element | null = element; at; at = at.parentElement) {
            const layer = rgba(getComputedStyle(at).backgroundColor);
            if (layer[3] > 0) layers.push(layer);
            if (layer[3] >= 1) break;
          }
          // The page under everything: --obsidian, resolved to rgb() by a probe.
          const under = document.createElement("span");
          under.style.background = "var(--obsidian)";
          document.body.appendChild(under);
          const page = rgba(getComputedStyle(under).backgroundColor);
          under.remove();
          return layers
            .reverse()
            .reduce((base, top) => over(top, base), page.slice(0, 3).concat(1));
        };
        const lum = (c: number[]) =>
          c
            .slice(0, 3)
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const ratio = (element: Element) => {
          const bg = fill(element);
          const fg = over(rgba(getComputedStyle(element).color), bg);
          const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
          return (hi + 0.05) / (lo + 0.05);
        };
        const faint = Array.from(
          document.querySelectorAll(
            ".activity-status-badge, .expanded-detail-link, .activity-tx-link",
          ),
        )
          .filter(visible)
          .map((element) => ({ text: element.textContent?.trim(), ratio: ratio(element) }))
          // NaN (a colour this cannot read) fails too.
          .filter(({ ratio }) => !(ratio >= 4.5))
          .map(({ text, ratio }) => `${text} ${ratio.toFixed(2)}`);
        const toasts = Array.from(document.querySelectorAll(".toast")).map((toast) => ({
          tone: toast.className,
          edge: getComputedStyle(toast).borderTopColor,
          mark: getComputedStyle(toast, "::before").content,
        }));
        // Payment-app marks: 16 px, apart, never overlapped (item 527).
        const providerFaults = Array.from(
          document.querySelectorAll<HTMLElement>(".ramp-provider-stack"),
        ).flatMap((stack) => {
          const marks = Array.from(stack.querySelectorAll(".ramp-tile__icon-slot"), box);
          return marks.flatMap((mark, index) => [
            ...(Math.round(mark.width) === 16 ? [] : [`size ${mark.width}`]),
            ...(index > 0 && mark.left - marks[index - 1]!.right < 3.5
              ? [`gap ${mark.left - marks[index - 1]!.right}`]
              : []),
          ]);
        });
        return {
          providerFaults,
          faint,
          toasts,
          upper,
          coral,
          short,
          tiny,
          cta,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      }, TARGETS);
      await context.close();
      expect(result.pageOverflow).toBeLessThanOrEqual(0);
      expect(result.tiny).toEqual([]);
      expect(result.upper).toEqual([]);
      expect(result.short).toEqual([]);
      expect(result.cta).toEqual(result.cta.map(() => result.coral));
      expect(result.faint).toEqual([]);
      expect(result.providerFaults).toEqual([]);
      if (state === "toast") {
        const edge = (tone: string) => result.toasts.find((t) => t.tone === `toast ${tone}`)?.edge;
        expect(new Set([edge("success"), edge("error"), edge("info")]).size).toBe(3);
        const marks = new Map(result.toasts.map((t) => [t.tone, t.mark]));
        expect(marks.get("toast success")).toMatch(/"Done:"/);
        expect(marks.get("toast error")).toMatch(/"Error:"/);
        expect(marks.get("toast info")).toMatch(/"Note:"/);
      }
    },
  );

  // The send quote moves the swap card into the send panel (Trade's
  // send-swap-mount); the other tabs' rules must not reach what it paints there.
  it.each(THEMES)("leaves the swap card in the send panel as it is (%s)", async (theme) => {
    const { tab, context } = await open(440, theme, "sendQuote");
    const result = await tab.evaluate(() => {
      const PROPS = [
        "color",
        "background-color",
        "background-image",
        "border-top-color",
        "border-top-width",
        "border-radius",
        "font-family",
        "font-size",
        "font-weight",
        "text-transform",
        "letter-spacing",
        "min-height",
        "box-shadow",
        "outline-color",
        "opacity",
      ];
      const mount = document.querySelector(".send-swap-mount:has(.trade-card)");
      if (!mount) return { found: false, diff: [] as string[] };
      const paint = () =>
        Array.from(mount.querySelectorAll("*")).map((element) => {
          const style = getComputedStyle(element);
          return PROPS.map((p) => `${p}:${style.getPropertyValue(p)}`).join(";");
        });
      const inPanel = paint();
      // Transfer's page only reads some of the card out: nothing of those is painted.
      const drawn = Array.from(mount.querySelectorAll("*"), (element) => {
        for (let part: Element | null = element; part && part !== mount; part = part.parentElement)
          if (getComputedStyle(part).clipPath !== "none") return false;
        return element.checkVisibility();
      });
      // The same card in a swap panel, where only the swap card's rules apply.
      const swap = document.createElement("div");
      swap.setAttribute("role", "tabpanel");
      swap.id = "w-panel-swap";
      swap.className = "widget-panel";
      document.querySelector("main")?.appendChild(swap);
      const home = mount.parentElement;
      const next = mount.nextSibling;
      swap.appendChild(mount);
      const outside = paint();
      home?.insertBefore(mount, next);
      const names = Array.from(mount.querySelectorAll("*")).map(
        (element) => `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}`,
      );
      const diff = inPanel.flatMap((line, i) => {
        if (line === outside[i] || !drawn[i]) return [];
        const a = line.split(";");
        const b = outside[i].split(";");
        return [
          `${names[i]} ${a.filter((x, j) => x !== b[j]).join(" ")} (outside: ${b.filter((x, j) => x !== a[j]).join(" ")})`,
        ];
      });
      return { found: true, diff };
    });
    await context.close();
    expect(result.found).toBe(true);
    expect(result.diff).toEqual([]);
  });

  // One focus outline per Send field (To and Amount), in both looks, as on the
  // recipient sub-page and the picker search: the field's outline alone, no
  // ring on the input inside it, and no inset box at rest. Counts every
  // outline or box-shadow the field, its input and its buttons paint.
  it.each(
    (["candidate-d", "classic"] as const).flatMap((look) =>
      THEMES.flatMap((theme) =>
        (["to", "amount"] as const).map((field) => ({ look, theme, field })),
      ),
    ),
  )(
    "draws one focus outline on Transfer's $field field ($look, $theme)",
    async ({ look, theme, field }) => {
      const context = await browser.newContext({ viewport: { width: 440, height: 900 } });
      const tab = await context.newPage();
      const attrs =
        (look === "candidate-d" ? ' data-look="candidate-d"' : "") +
        (theme === "dim" ? "" : ` data-theme="${theme}"`);
      await tab.setContent(
        `<!doctype html><html${attrs}><head><style>${css}</style></head>` +
          `<body style="margin:0"><main class="launch-screen launch-screen--full">${OTHER.transfer}</main></body></html>`,
      );
      const input = tab.locator(`input[id$="-${field}"]`);
      const wrapper = tab.locator(".send-input").filter({ has: input });
      const rings = () =>
        wrapper.evaluate((element) => {
          const ring = (node: Element) => {
            const style = getComputedStyle(node);
            const painted: string[] = [];
            if (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) {
              painted.push(`outline ${style.outlineWidth} ${style.outlineColor}`);
            }
            if (style.boxShadow !== "none") painted.push("shadow");
            return painted;
          };
          return [element, ...element.querySelectorAll("input, button")].flatMap((node) =>
            ring(node).map((painted) => `${node.tagName.toLowerCase()} ${painted}`),
          );
        });

      // At rest: no inset box on the input, no ring anywhere.
      expect(await rings()).toEqual([]);
      await input.click();
      expect(await rings()).toEqual([expect.stringMatching(/^div outline 2px /)]);
      await tab.keyboard.press("Shift+Tab");
      expect(await rings()).toEqual([]);

      await tab.emulateMedia({ forcedColors: "active" });
      const highlight = await tab.evaluate(() => {
        const sample = document.createElement("span");
        sample.style.color = "Highlight";
        document.body.append(sample);
        const color = getComputedStyle(sample).color;
        sample.remove();
        return color;
      });
      await input.focus();
      expect(await rings()).toEqual([`div outline 2px ${highlight}`]);
      await context.close();
    },
  );
});
