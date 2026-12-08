/**
 * The Candidate D look (`credential-candidate-d.css`): every rule scoped to
 * `[data-style="candidate-d"]`, 11 px floor with no label exception, nothing
 * uppercase, no override of the 44 px touch rules, and t1..t4, links and the
 * action ink at 4.5:1 in the dim, dark (high contrast) and light themes; coral
 * only on the main action; the chosen segment t2 at 600 with its focus ring.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("./credential-candidate-d.css", import.meta.url), "utf8");
const BASE = readFileSync(new URL("./base.css", import.meta.url), "utf8");
const THEMES = readFileSync(new URL("./themes.css", import.meta.url), "utf8");

const rules = Array.from(CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => ({
  selector: (match[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").trim(),
  body: match[2] ?? "",
}));

const declaration = (body: string, property: string): string | null =>
  new RegExp(`(?:^|;|\\s)${property}:\\s*([^;]+);`).exec(body)?.[1]?.trim() ?? null;

const block = (selector: string): string => {
  const found = rules.find((rule) => rule.selector === selector);
  if (found === undefined) throw new Error(`no rule ${selector}`);
  return found.body;
};

type Rgb = [number, number, number];

const parse = (value: string): [number, number, number, number] => {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value.trim());
  if (hex) return [1, 2, 3].map((i) => parseInt(hex[i] ?? "0", 16)).concat(1) as never;
  const parts = /rgba\(([^)]+)\)/.exec(value)?.[1]?.split(",").map(Number);
  if (parts?.length !== 4) throw new Error(`not a colour: ${value}`);
  return parts as [number, number, number, number];
};
const over = (top: string, under: Rgb): Rgb => {
  const [r, g, b, a] = parse(top);
  return [r, g, b].map((c, i) => c * a + (under[i] ?? 0) * (1 - a)) as Rgb;
};
const luminance = (rgb: Rgb): number => {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const token = (css: string, start: string, name: string): string => {
  const from = css.indexOf(start);
  const body = css.slice(from, css.indexOf("}", from));
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];
  if (value === undefined) throw new Error(`${name} not in ${start}`);
  return value.trim();
};

const SCOPE = '.credential-proof[data-style="candidate-d"]';
const THEME_NAMES = ["dim", "dark", "light"] as const;
type Theme = (typeof THEME_NAMES)[number];

/** A widget theme token: the theme's block, else base.css (the dim default). */
const themeToken = (theme: Theme, name: string): string => {
  if (theme !== "dim") {
    const start = THEMES.indexOf(`[data-theme="${theme}"] {`);
    const body = THEMES.slice(start, THEMES.indexOf("\n}", start));
    const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];
    if (value !== undefined) return value.trim();
  }
  return token(BASE, ":root", name);
};

/** A Candidate D token: the theme's scoped block, else the base scope. */
const cdToken = (theme: Theme, name: string): string => {
  const own = theme === "dim" ? null : declaration(block(`[data-theme="${theme}"] ${SCOPE}`), name);
  const value = own ?? declaration(block(SCOPE), name);
  if (value === null) throw new Error(`${name} not set for ${theme}`);
  return value;
};

/** Resolve `var(--x)` against the widget theme. */
const resolve = (theme: Theme, value: string): string => {
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  return ref ? themeToken(theme, ref[1] ?? "") : value;
};

const rgb = (value: string): Rgb => parse(value).slice(0, 3) as Rgb;

/** The card: --panel-bg over --obsidian. */
const card = (theme: Theme): Rgb =>
  over(themeToken(theme, "--panel-bg"), rgb(themeToken(theme, "--obsidian")));

describe("Candidate D credential look", () => {
  it("scopes every rule to the Candidate D section", () => {
    expect(rules.length).toBeGreaterThan(30);
    for (const { selector } of rules) {
      for (const part of selector.split(",")) {
        expect(part.trim(), part).toMatch(
          /^(\[data-theme="(light|dark)"\] )?\.credential-proof\[data-style="candidate-d"\]/,
        );
      }
    }
  });

  it("keeps every font size at 11 px or more, and uppercases nothing", () => {
    for (const { selector, body } of rules) {
      const size = declaration(body, "font-size");
      if (size !== null)
        expect(Number(/^(\d+)px$/.exec(size)?.[1]), selector).toBeGreaterThanOrEqual(11);
      expect(declaration(body, "text-transform"), selector).not.toBe("uppercase");
    }
  });

  it("leaves the classic 44 px touch rules alone", () => {
    for (const { selector, body } of rules) {
      if (/segment|jurisdiction|proof-later|proof-link|expander|receipt-action/.test(selector)) {
        expect(declaration(body, "min-height"), selector).toBeNull();
        expect(declaration(body, "margin-top"), selector).toBeNull();
        expect(declaration(body, "height"), selector).toBeNull();
      }
    }
    expect(
      declaration(
        block(`${SCOPE} .credential-proof-action,\n${SCOPE} .credential-proof-send`),
        "min-height",
      ),
    ).toBe("44px");
  });

  it("keeps a disabled action (busy or a wait) at full opacity in t2", () => {
    const disabled = block(`${SCOPE} .credential-proof-action:disabled`);
    expect(declaration(disabled, "opacity")).toBe("1");
    expect(declaration(disabled, "color")).toBe("var(--cd-t2)");
  });

  it("puts coral only on the main action: renew and retry keep the receipt tone", () => {
    for (const { selector, body } of rules) {
      if (/receipt-action/.test(selector) && !/:disabled/.test(selector)) {
        expect(declaration(body, "color"), selector).toBeNull();
      }
      if (declaration(body, "background") === "var(--cd-cta)") {
        expect(selector).toBe(
          `${SCOPE} .credential-proof-action,\n${SCOPE} .credential-proof-send`,
        );
      }
    }
  });

  it("keeps a quiet (secondary) action off coral", () => {
    const quiet = block(`${SCOPE} .credential-proof-action.btn--secondary`);
    expect(declaration(quiet, "background")).toBe("var(--cd-well)");
    expect(declaration(quiet, "color")).toBe("var(--cd-t3)");
  });

  it("sets the chosen segment in t2 at 600, the others t1 at 500", () => {
    const chosen = block(`${SCOPE} .credential-proof-segment[aria-pressed="true"]`);
    expect(declaration(chosen, "color")).toBe("var(--cd-t2)");
    expect(declaration(chosen, "font-weight")).toBe("600");
    const other = block(`${SCOPE} .credential-proof-segment`);
    expect(declaration(other, "color")).toBe("var(--cd-t1)");
    expect(declaration(other, "font-weight")).toBe("500");
  });

  it("keeps the focus ring on the chosen segment", () => {
    const focus = block(`${SCOPE}\n  .credential-proof-segment[aria-pressed="true"]:focus-visible`);
    expect(declaration(focus, "box-shadow")).toMatch(/inset[\s\S]*0 0 0 4px/);
  });

  it.each(THEME_NAMES)("clears 4.5:1 for t1..t4 on the card and in both wells (%s)", (theme) => {
    const surface = card(theme);
    const wells = [
      over(themeToken(theme, "--inset-bg"), surface),
      over(cdToken(theme, "--cd-well-strong"), surface),
    ];
    for (const level of ["--cd-t1", "--cd-t2", "--cd-t3", "--cd-t4"]) {
      const value = cdToken(theme, level);
      for (const ground of [surface, ...wells]) {
        expect(contrast(over(value, ground), ground), `${level}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("gives the high-contrast theme its own brighter t1 (7:1)", () => {
    const t1 = cdToken("dark", "--cd-t1");
    expect(contrast(over(t1, card("dark")), card("dark"))).toBeGreaterThanOrEqual(7);
  });

  it.each(THEME_NAMES)("clears 4.5:1 for the action ink, links and link hover (%s)", (theme) => {
    const coral = rgb(resolve(theme, cdToken(theme, "--cd-cta")));
    const ink = rgb(cdToken(theme, "--cd-cta-ink"));
    expect(contrast(ink, coral), "ink on coral").toBeGreaterThanOrEqual(4.5);
    const sky = rgb(resolve(theme, cdToken(theme, "--cd-link")));
    expect(contrast(sky, card(theme)), "link").toBeGreaterThanOrEqual(4.5);
    const hover = rgb(themeToken(theme, "--axol-coral"));
    expect(contrast(hover, card(theme)), "link hover").toBeGreaterThanOrEqual(4.5);
  });

  it("uses the artboard's light coral and ink for the light action", () => {
    expect(cdToken("light", "--cd-cta")).toBe("#c4621c");
    expect(cdToken("light", "--cd-cta-ink")).toBe("#0a0a0c");
  });
});
