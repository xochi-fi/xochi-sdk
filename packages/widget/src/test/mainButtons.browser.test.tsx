/**
 * Every order screen's main buttons read 4.5:1 in the classic look, in each
 * theme (Playwright Chromium, the shipped stylesheet). The Candidate D sweep
 * audits the same screens in its own look; classic has its own tokens.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stylesheet = (file: string): string =>
  readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_, path: string) =>
    stylesheet(resolve(dirname(file), path)),
  );
const screens = ["flow-states-dom", "flow-states-buy-dom"].flatMap((name) =>
  Object.values(
    JSON.parse(readFileSync(resolve(SRC, `test/fixtures/${name}.json`), "utf8")) as Record<
      string,
      string
    >,
  ),
);
const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) throw new Error("Playwright's Chromium is missing");

describe.skipIf(!available)("classic main buttons", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser.close());

  it.each(["dim", "light", "dark"])("read 4.5:1 in %s", async (theme) => {
    const tab = await browser.newPage({ viewport: { width: 360, height: 900 } });
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    const measured: { name: string; ratio: number }[] = [];
    const hovered: typeof measured = [];
    for (const body of screens) {
      await tab.setContent(
        `<!doctype html><html${attr}><head><style>${css}</style><style>*{transition:none!important}</style>` +
          `</head><body style="margin:0">${body}</body></html>`,
      );
      const read = (selector: string) =>
        tab.evaluate((selector) => {
          type Rgba = [number, number, number, number];
          const colours = (value: string): Rgba[] =>
            Array.from(value.matchAll(/(rgba?|color)\(([^)]*)\)/g), ([, kind, inner]) => {
              const n = inner!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
              const scale = kind === "color" ? 255 : 1;
              return [n[0]! * scale, n[1]! * scale, n[2]! * scale, n[3] ?? 1];
            });
          const over = ([r, g, b, a]: Rgba, under: Rgba): Rgba => [
            r * a + under[0] * (1 - a),
            g * a + under[1] * (1 - a),
            b * a + under[2] * (1 - a),
            1,
          ];
          const light = (c: Rgba) => {
            const [r, g, b] = c.slice(0, 3).map((v) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          // A gradient counts at each of its stops.
          const fills = (element: Element | null): Rgba[] => {
            if (element === null) return [[255, 255, 255, 1]];
            const style = getComputedStyle(element);
            const own = colours(style.backgroundImage);
            const base = colours(style.backgroundColor)[0] ?? ([0, 0, 0, 0] as Rgba);
            const layers = own.length > 0 ? own : [base];
            if (layers.every((layer) => layer[3] === 1)) return layers;
            const under = fills(element.parentElement);
            return layers.flatMap((layer) => under.map((below) => over(layer, below)));
          };
          return Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
            .filter((button) => !button.disabled && button.checkVisibility())
            .map((button) => {
              const ink = colours(getComputedStyle(button).color)[0]!;
              const ratios = fills(button).map((fill) => {
                const [a, b] = [light(over(ink, fill)), light(fill)];
                return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
              });
              return { name: button.textContent?.trim() ?? "", ratio: Math.min(...ratios) };
            });
        }, selector);
      measured.push(
        ...(await read(".submit-btn, .activity-main-btn, .report__send, .modal-btn--confirm")),
      );
      // Send's under the mouse too.
      for (const button of await tab.locator(".send-cta:enabled:visible").all()) {
        await button.hover();
        hovered.push(...(await read(".send-cta:hover")));
      }
    }
    await tab.close();
    expect(hovered.length).toBeGreaterThan(5);
    expect(hovered.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
    expect(measured.length).toBeGreaterThan(20);
    expect(measured.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
  });
});
