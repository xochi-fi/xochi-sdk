/**
 * The credential section's type floor and narrow-line order, read from the
 * shipped stylesheet: 11 px body, 10 px labels (root 16 px), nothing
 * uppercase, and at 360 px the receipt line cuts the provider before the
 * claim and never the tail.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("./assets-stealth.css", import.meta.url), "utf8");

/** Each `selector { body }` rule whose selector names the credential section. */
const rules = Array.from(CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => ({
  selector: (match[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").trim(),
  body: match[2] ?? "",
})).filter((rule) => /credential-/.test(rule.selector));

const declaration = (body: string, property: string): string | null =>
  new RegExp(`(?:^|;|\\s)${property}:\\s*([^;]+);`).exec(body)?.[1]?.trim() ?? null;

const rule = (selector: string) => {
  const found = rules.find((entry) => entry.selector === selector);
  if (found === undefined) throw new Error(`no rule ${selector}`);
  return found.body;
};

/**
 * Labels may sit at 10 px; everything else is body text at 11 px or more. The
 * chain menu stands in for the chain chip when both testnets are offered.
 */
const LABELS = new Set([
  ".credential-proof-chip",
  ".credential-proof-network",
  ".credential-receipt-row dt",
]);

const px = (size: string): number => {
  const rem = /^([\d.]+)rem$/.exec(size);
  if (rem) return Number(rem[1]) * 16;
  const pixels = /^([\d.]+)px$/.exec(size);
  if (pixels) return Number(pixels[1]);
  throw new Error(`unexpected font-size ${size}`);
};

describe("credential type floor", () => {
  it("finds the section's rules", () => {
    expect(rules.length).toBeGreaterThan(30);
  });

  it("sets body text at 11 px or more and labels at 10 px or more", () => {
    for (const { selector, body } of rules) {
      const size = declaration(body, "font-size");
      if (size === null || size === "inherit") continue;
      const floor = LABELS.has(selector) ? 10 : 11;
      expect(px(size), selector).toBeGreaterThanOrEqual(floor);
    }
  });

  it("uppercases nothing, and undoes the button style's uppercase", () => {
    for (const { selector, body } of rules) {
      expect(declaration(body, "text-transform"), selector).not.toBe("uppercase");
    }
    expect(declaration(rule(".credential-proof .btn"), "text-transform")).toBe("none");
    expect(declaration(rule(".credential-proof .btn"), "letter-spacing")).toBe("normal");
  });
});

describe("receipt line at 360 px", () => {
  const shrink = (selector: string): number => {
    const flex = declaration(rule(selector), "flex");
    const parts = flex?.split(/\s+/) ?? [];
    return Number(parts[1]);
  };

  it("cuts the provider before the claim", () => {
    expect(shrink(".credential-receipt-provider")).toBeGreaterThan(
      1000 * shrink(".credential-receipt-claim"),
    );
    const both = rule(".credential-receipt-claim,\n.credential-receipt-provider");
    expect(declaration(both, "text-overflow")).toBe("ellipsis");
    expect(declaration(both, "min-width")).toBe("0");
  });

  it("never cuts the tail or the mark", () => {
    expect(declaration(rule(".credential-receipt-tail"), "flex")).toBe("none");
    expect(declaration(rule(".credential-receipt-mark"), "flex")).toBe("none");
    expect(declaration(rule(".credential-receipt-line"), "white-space")).toBe("nowrap");
  });
});

describe("credential tones", () => {
  const THEMES = readFileSync(new URL("./themes.css", import.meta.url), "utf8");
  const BASE = readFileSync(new URL("./base.css", import.meta.url), "utf8");

  const hex = (value: string): [number, number, number] => {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value.trim());
    if (match === null) throw new Error(`not a hex colour: ${value}`);
    return [1, 2, 3].map((i) => parseInt(match[i] ?? "0", 16)) as [number, number, number];
  };
  const rgba = (value: string): [number, number, number, number] => {
    const parts = /rgba\(([^)]+)\)/.exec(value)?.[1]?.split(",").map(Number);
    if (parts?.length !== 4) throw new Error(`not rgba: ${value}`);
    return parts as [number, number, number, number];
  };
  const luminance = ([r, g, b]: [number, number, number]): number => {
    const channel = (c: number) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const contrast = (a: [number, number, number], b: [number, number, number]): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  /** A theme block's custom property. */
  const token = (css: string, block: string, name: string): string => {
    const start = css.indexOf(block);
    const body = css.slice(start, css.indexOf("}", start));
    const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];
    if (value === undefined) throw new Error(`${name} not in ${block}`);
    return value;
  };
  /** The light card: its translucent panel over the light page. */
  const lightCard = (): [number, number, number] => {
    const [r, g, b, a] = rgba(token(THEMES, '[data-theme="light"]', "--panel-bg"));
    const page = hex(token(THEMES, '[data-theme="light"]', "--obsidian"));
    return [r, g, b].map((c, i) => c * a + (page[i] ?? 0) * (1 - a)) as [number, number, number];
  };

  it("clears 4.5:1 for ok, warn and bad text on the light card and on the refusal tint", () => {
    const light = rule('[data-theme="light"] .credential-proof');
    for (const tone of ["--credential-ok", "--credential-warn", "--credential-bad"]) {
      const value = declaration(light, tone);
      expect(value, tone).not.toBeNull();
      const colour = hex(value ?? "");
      expect(contrast(colour, lightCard()), tone).toBeGreaterThanOrEqual(4.5);
      // The refusal box tints its background 10% with the same tone.
      const tinted = lightCard().map((c, i) => c * 0.9 + (colour[i] ?? 0) * 0.1) as [
        number,
        number,
        number,
      ];
      expect(contrast(colour, tinted), `${tone} on its tint`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("would not with the shared light warning colour (why the section darkens it)", () => {
    const shared = hex(token(THEMES, '[data-theme="light"]', "--color-warning"));
    expect(contrast(shared, lightCard())).toBeLessThan(4.5);
    expect(BASE).toContain("--color-warning");
  });
});

describe("touch and disabled states", () => {
  /** Every rule body for `selector`, inside any at-rule. */
  const all = (selector: string) =>
    rules.filter((entry) => entry.selector === selector).map((entry) => entry.body);

  it("makes the segments and the jurisdiction menu 44 px on a coarse pointer", () => {
    const blocks = Array.from(CSS.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g));
    const block =
      blocks.map((match) => match[1] ?? "").find((body) => body.includes("credential-")) ?? "";
    expect(block).toMatch(
      /\.credential-proof-segment,\s*\.credential-proof-jurisdiction \{\s*min-height: 44px;/,
    );
  });

  it("gives the small text actions a 44 px hit area on touch and at 360 px", () => {
    const hits = all(
      ".credential-receipt-expander::after,\n  .credential-receipt-action::after,\n  .credential-proof-link::after",
    );
    expect(hits).toHaveLength(2);
    for (const body of hits) {
      expect(declaration(body, "height")).toBe("44px");
      expect(declaration(body, "width")).toBe("max(100%, 44px)");
      expect(declaration(body, "position")).toBe("absolute");
    }
  });

  it("keeps the global focus ring on the pressed segment", () => {
    // Its inset edge (0,2,0) would otherwise beat the global :focus-visible ring.
    const focus = rule('.credential-proof-segment[aria-pressed="true"]:focus-visible');
    expect(declaration(focus, "box-shadow")).toMatch(/inset[\s\S]*0 0 0 4px/);
  });

  it("keeps a wait's disabled action at full opacity in an audited text token", () => {
    const wait = rule(".credential-proof .credential-proof-action--wait:disabled");
    expect(declaration(wait, "opacity")).toBe("1");
    expect(declaration(wait, "color")).toBe("var(--text-secondary)");
  });

  it("sets the refusal support line as content: 11 px in a text token", () => {
    const detail = rule(".credential-proof-detail");
    expect(px(declaration(detail, "font-size") ?? "0")).toBeGreaterThanOrEqual(11);
    expect(declaration(detail, "color")).toBe("var(--text-secondary)");
  });
});
