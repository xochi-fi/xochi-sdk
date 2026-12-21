/**
 * The Candidate D look.
 *
 * The look's own sheets (`candidate-d/`): every selector starts with
 * `:root[data-look="candidate-d"]`, so classic, which sets no `data-look`,
 * renders as if they did not exist; 11 px floor, nothing uppercase.
 *
 * Its tokens (`candidate-d/tokens.css`): t1..t4, links and the action ink at
 * 4.5:1 in the dim, dark (high contrast) and light themes.
 *
 * The credential section (`credential-candidate-d.css`): every rule scoped to
 * `[data-style="candidate-d"]`, 11 px floor with no label exception, nothing
 * uppercase, no override of the 44 px touch rules; coral only on the main
 * action; the chosen segment t2 at 600 with its focus ring.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("./credential-candidate-d.css", import.meta.url), "utf8");
const BASE = readFileSync(new URL("./base.css", import.meta.url), "utf8");
const THEMES = readFileSync(new URL("./themes.css", import.meta.url), "utf8");
const LOOK_DIR = new URL("./candidate-d/", import.meta.url);
// Read from disk at test time (not a bundler glob), so a new file is covered.
const LOOK_FILES = readdirSync(LOOK_DIR)
  .filter((file) => file.endsWith(".css"))
  .map((file) => [file, readFileSync(new URL(file, LOOK_DIR), "utf8")] as const);
const TOKENS = LOOK_FILES.find(([file]) => file === "tokens.css")?.[1] ?? "";
const TRUST = readFileSync(new URL("./credential-trust.css", import.meta.url), "utf8");

type Rule = { selector: string; body: string };

/** Flat rules, with each `@media` / `@container` block's own rules inside it. */
const parseRules = (css: string): Rule[] => {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import[^;]*;/g, "");
  const out: Rule[] = [];
  const walk = (text: string): void => {
    let depth = 0;
    let start = 0;
    let head = "";
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (c === "{") {
        if (depth === 0) {
          head = text.slice(start, i).trim();
          start = i + 1;
        }
        depth += 1;
      } else if (c === "}") {
        depth -= 1;
        if (depth === 0) {
          const body = text.slice(start, i);
          if (head.startsWith("@")) walk(body);
          else out.push({ selector: head, body });
          start = i + 1;
        }
      }
    }
  };
  walk(bare);
  return out;
};

const rules = parseRules(CSS);
const tokenRules = parseRules(TOKENS);

/** Top-level selectors, split on commas outside parentheses. */
const selectors = (selector: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const c of selector) {
    if (c === "(") depth += 1;
    if (c === ")") depth -= 1;
    if (c === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += c;
  }
  parts.push(current.trim());
  return parts;
};

const declaration = (body: string, property: string): string | null =>
  new RegExp(`(?:^|;|\\s)${property}:\\s*([^;]+);`).exec(body)?.[1]?.trim() ?? null;

const block = (selector: string, from: readonly Rule[] = rules): string => {
  const found = from.find((rule) => rule.selector === selector);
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

const ROOT = ':root[data-look="candidate-d"]';

/** A Candidate D token (tokens.css): the theme's block, else the look's. */
const cdToken = (theme: Theme, name: string): string => {
  const own =
    theme === "dim" ? null : declaration(block(`${ROOT}[data-theme="${theme}"]`, tokenRules), name);
  const value = own ?? declaration(block(ROOT, tokenRules), name);
  if (value === null) throw new Error(`${name} not set for ${theme}`);
  return value;
};

const rgb = (value: string): Rgb => parse(value).slice(0, 3) as Rgb;
const hex = (c: Rgb): string =>
  `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/**
 * A colour as the theme paints it: `var(--cd-*)` through tokens.css,
 * `var(--x)` through the widget theme, and `color-mix(in srgb, A P%, B)`.
 */
const resolve = (theme: Theme, value: string): string => {
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) {
    const name = ref[1] ?? "";
    return resolve(
      theme,
      name.startsWith("--cd-") ? cdToken(theme, name) : themeToken(theme, name),
    );
  }
  const mix = /^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/.exec(value);
  if (mix) {
    const a = rgb(resolve(theme, mix[1] ?? ""));
    const b = rgb(resolve(theme, mix[3] ?? ""));
    const p = Number(mix[2]) / 100;
    return hex(a.map((c, i) => c * p + (b[i] ?? 0) * (1 - p)) as Rgb);
  }
  return value;
};

/** A Candidate D token as the theme paints it. */
const cdColour = (theme: Theme, name: string): Rgb => rgb(resolve(theme, cdToken(theme, name)));

/** The card: --panel-bg over --obsidian. */
const card = (theme: Theme): Rgb =>
  over(themeToken(theme, "--panel-bg"), rgb(themeToken(theme, "--obsidian")));

describe("Candidate D look sheets", () => {
  it("reads every sheet in candidate-d/ and imports each from its index", () => {
    const names = LOOK_FILES.map(([file]) => file);
    expect(names).toEqual(expect.arrayContaining(["index.css", "tokens.css", "tabs.css"]));
    const index = LOOK_FILES.find(([file]) => file === "index.css")?.[1] ?? "";
    for (const name of names.filter((file) => file !== "index.css"))
      expect(index, name).toContain(`@import "./${name}";`);
    const root = readFileSync(new URL("../index.css", import.meta.url), "utf8");
    expect(root).toContain('@import "./styles/candidate-d/index.css";');
  });

  it.each(LOOK_FILES.filter(([file]) => file !== "index.css"))(
    "scopes every selector in %s to the root's data-look",
    (_file, css) => {
      const own = parseRules(css);
      expect(own.length).toBeGreaterThan(0);
      for (const { selector } of own) {
        for (const part of selectors(selector)) {
          expect(part, part).toMatch(/^:root\[data-look="candidate-d"\](?=[\s[]|$)/);
        }
      }
    },
  );

  it.each(LOOK_FILES)("keeps the 11 px floor and uppercases nothing in %s", (_file, css) => {
    for (const { selector, body } of parseRules(css)) {
      const size = declaration(body, "font-size");
      if (size !== null)
        expect(Number(/^(\d+)px$/.exec(size)?.[1]), selector).toBeGreaterThanOrEqual(11);
      expect(declaration(body, "text-transform"), selector).not.toBe("uppercase");
    }
  });

  it.each(LOOK_FILES)("allows only @media, @container and @supports in %s", (file, css) => {
    // Any other at-rule (@property, @font-face, @layer, @keyframes...) would
    // reach classic: nothing in it can carry the root scope.
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const allowed = file === "index.css" ? ["import"] : ["media", "container", "supports"];
    for (const [, name] of bare.matchAll(/@([\w-]+)/g)) expect(allowed, `@${name}`).toContain(name);
  });

  it("sets the look's tokens only in tokens.css", () => {
    for (const [file, css] of LOOK_FILES.filter(([name]) => name !== "tokens.css"))
      expect(css, file).not.toMatch(/--cd-[\w-]+\s*:/);
    for (const [file, css] of [
      ["credential-candidate-d.css", CSS],
      ["credential-trust.css", TRUST],
    ] as const)
      expect(css, file).not.toMatch(/--cd-[\w-]+\s*:/);
  });

  it.each([
    ["credential-candidate-d.css", CSS],
    ["credential-trust.css", TRUST],
  ] as const)("reads the look's tokens in %s, not their literals", (file, css) => {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const literal of [
      "#0a0a0c",
      "rgba(232, 228, 220, 0.12)",
      "rgba(232, 228, 220, 0.16)",
      "rgba(60, 52, 40, 0.24)",
      "rgba(255, 255, 255, 0.22)",
      "rgba(168, 154, 128, 0.7)",
    ])
      expect(bare, `${file}: ${literal}`).not.toContain(literal);
    // No fallback after a look token: the token is always set in this look.
    expect(bare, file).not.toMatch(/var\(--cd-[\w-]+,/);
  });

  it("puts coral only on the main actions", () => {
    for (const [file, css] of LOOK_FILES) {
      for (const { selector, body } of parseRules(css)) {
        if (declaration(body, "background") !== "var(--cd-cta)") continue;
        // The swap card's action, a sub-page's own Done (one per page), and
        // each other tab's main action and the Report a bug sheet's Send
        // (other.css, one per surface).
        expect([
          `shell.css: ${ROOT} .trade-card .submit-btn`,
          `sheet.css: ${ROOT} .cd-sheet__button--primary:not(:disabled)`,
          `other.css: ${ROOT} :is([id$="-panel-onramp"], [id$="-panel-offramp"], [id$="-panel-send"] > :not(.send-quote), [id$="-panel-send"] > .send-quote > :not(.send-swap-mount), [id$="-panel-activity"], [id$="-panel-claims"], .swap-flow-modal, .bug-report-sheet, .toast-container, .modal-overlay[aria-labelledby="wrap-modal-title"]) :is(.send-cta, .modal-btn--confirm, .btn--primary)`,
        ]).toContain(
          `${file}: ${selector.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")")}`,
        );
      }
    }
  });
});

describe("Candidate D credential look", () => {
  it("scopes every rule to the Candidate D section", () => {
    expect(rules.length).toBeGreaterThan(30);
    for (const { selector } of rules) {
      for (const part of selector.split(",")) {
        expect(part.trim(), part).toMatch(/^\.credential-proof\[data-style="candidate-d"\]/);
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

  it.each(THEME_NAMES)(
    "clears 4.5:1 for the swap card's warning and link notes on the card and in the wells (%s)",
    (theme) => {
      const surface = card(theme);
      const grounds = [
        surface,
        over(themeToken(theme, "--inset-bg"), surface),
        over(cdToken(theme, "--cd-well-strong"), surface),
      ];
      for (const name of ["--cd-warn", "--cd-link"]) {
        const colour = cdColour(theme, name);
        for (const ground of grounds)
          expect(contrast(colour, ground), `${name}`).toBeGreaterThanOrEqual(4.5);
      }
      // The Transfer hint and Show all keep the link colour on a hover's
      // lit fill (--cd-sel-bg over the well they sit in).
      const link = cdColour(theme, "--cd-link");
      for (const ground of grounds) {
        const lit = over(cdToken(theme, "--cd-sel-bg"), ground);
        expect(contrast(link, lit), "--cd-link on --cd-sel-bg").toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it.each(THEME_NAMES)("clears 4.5:1 on a hovered and a chosen picker row (%s)", (theme) => {
    // A picker row lies on the frame (the card); a hovered one adds
    // --cd-well, the chosen one --cd-sel-bg, where t1 (under 4.5:1 there
    // in dim) gives way to t2 (picker.css).
    const surface = card(theme);
    const lit = over(cdToken(theme, "--cd-sel-bg"), surface);
    const hovered = over(themeToken(theme, "--inset-bg"), surface);
    for (const level of ["--cd-t1", "--cd-t2", "--cd-t3", "--cd-t4"]) {
      const value = cdToken(theme, level);
      expect(contrast(over(value, hovered), hovered), level).toBeGreaterThanOrEqual(4.5);
      if (level !== "--cd-t1")
        expect(contrast(over(value, lit), lit), level).toBeGreaterThanOrEqual(4.5);
    }
    const picker = LOOK_FILES.find(([file]) => file === "picker.css")?.[1] ?? "";
    expect(
      declaration(
        block(
          `${ROOT} .cd-picker__row[aria-selected="true"] .cd-picker__muted`,
          parseRules(picker),
        ),
        "color",
      ),
    ).toBe("var(--cd-t2)");
  });

  it.each(THEME_NAMES)(
    "clears 4.5:1 for the negative tone (Disconnect) on the strong well (%s)",
    (theme) => {
      const surface = card(theme);
      const well = over(cdToken(theme, "--cd-well-strong"), surface);
      const negative = rgb(themeToken(theme, "--color-negative"));
      expect(contrast(negative, well)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("gives the high-contrast theme its own brighter t1 (7:1)", () => {
    const t1 = cdToken("dark", "--cd-t1");
    expect(contrast(over(t1, card("dark")), card("dark"))).toBeGreaterThanOrEqual(7);
  });

  it.each(THEME_NAMES)("clears 4.5:1 for the action ink, links and link hover (%s)", (theme) => {
    const ink = cdColour(theme, "--cd-cta-ink");
    expect(contrast(ink, cdColour(theme, "--cd-cta")), "ink on coral").toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(ink, cdColour(theme, "--cd-cta-hover")),
      "ink on hovered coral",
    ).toBeGreaterThanOrEqual(4.5);
    const sky = cdColour(theme, "--cd-link");
    expect(contrast(sky, card(theme)), "link").toBeGreaterThanOrEqual(4.5);
    const hover = rgb(themeToken(theme, "--axol-coral"));
    expect(contrast(hover, card(theme)), "link hover").toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEME_NAMES)("draws the focus ring at 3:1 on the page and the frame (%s)", (theme) => {
    const page = rgb(themeToken(theme, "--obsidian"));
    for (const ground of [page, card(theme)]) {
      const ring = over(resolve(theme, cdToken(theme, "--cd-ring")), ground);
      expect(contrast(ring, ground)).toBeGreaterThanOrEqual(3);
    }
    // Every ring in the look's sheets is this token.
    for (const [file, css] of [...LOOK_FILES, ["credential-candidate-d.css", CSS] as const])
      for (const { selector, body } of parseRules(css)) {
        const shadow = declaration(body, "box-shadow");
        if (shadow !== null && /0 0 0 4px/.test(shadow))
          expect(shadow, `${file}: ${selector}`).toMatch(/0 0 0 4px var\(--cd-ring\)/);
      }
  });

  it("draws the frame and the chosen tab as the card measured above", () => {
    // --panel-bg laid on --obsidian, which is what `card()` composites.
    expect(declaration(block(ROOT, tokenRules), "--cd-frame")).toBe(
      "linear-gradient(var(--panel-bg), var(--panel-bg)), var(--obsidian)",
    );
  });

  it("uses the artboard's light coral and ink for the light action", () => {
    expect(cdToken("light", "--cd-cta")).toBe("#c4621c");
    expect(hex(cdColour("light", "--cd-cta-ink"))).toBe("#0a0a0c");
  });
});

/**
 * The 11 px floor on the other tabs (other.css): every classic rule that sets
 * text under 11 px and whose key class those surfaces render must be lifted
 * there. Sizes resolve px, rem (16 px), `var(--x)` through base.css and the
 * minimum of `clamp()` / `min()`; a size this cannot resolve is not counted.
 * The surfaces' classes are read from their TSX (Activity, Ramp, Transfer,
 * Claim, the flow modal and receipts, toasts, WrapModal).
 */
describe("Candidate D floor on the other tabs", () => {
  const STYLES = new URL("./", import.meta.url);
  const SRC_ROOT = new URL("../", import.meta.url);
  const CLASSIC = readdirSync(STYLES)
    .filter((file) => file.endsWith(".css") && !file.startsWith("credential-"))
    .map((file) => [file, readFileSync(new URL(file, STYLES), "utf8")] as const);
  const rootVars = new Map<string, string>();
  for (const [, css] of CLASSIC)
    for (const { selector, body } of parseRules(css))
      if (selector === ":root")
        for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g))
          if (name && value && !rootVars.has(name)) rootVars.set(name, value.trim());

  /** A font size in px, or null when it can't be resolved. */
  const px = (value: string, depth = 0): number | null => {
    const v = value.trim();
    if (depth > 8) return null;
    let m = /^([\d.]+)px$/.exec(v);
    if (m) return Number(m[1]);
    m = /^([\d.]+)rem$/.exec(v);
    if (m) return Number(m[1]) * 16;
    m = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(v);
    if (m) {
      const own = rootVars.get(m[1] ?? "");
      return own !== undefined ? px(own, depth + 1) : m[2] ? px(m[2], depth + 1) : null;
    }
    m = /^(?:clamp|min)\((.+)\)$/.exec(v);
    if (m) {
      const first = selectors(m[1] ?? "")[0] ?? "";
      return px(first, depth + 1);
    }
    return null;
  };

  const SURFACE_FILES = [
    "components/ActivityFeed.tsx",
    "components/AuthorizedAgents.tsx",
    "components/AssetsStrip.tsx",
    "components/RampActivityList.tsx",
    "components/IntentTimeline.tsx",
    "components/StealthClaims.tsx",
    "components/PrivacyPanel.tsx",
    "components/SwapFlowModal.tsx",
    "components/TransactionPreview.tsx",
    "components/SolverRace.tsx",
    "components/QuoteSupportCode.tsx",
    "components/ReceiptCommand.tsx",
    "components/Toast.tsx",
    "components/WrapModal.tsx",
    "pages/trade/BuyPanel.tsx",
    "pages/trade/RampRecovery.tsx",
  ];
  const SURFACE_DIRS = ["components/swap-flow", "pages/send", "ramp"];
  const walk = (dir: URL): string[] =>
    readdirSync(dir).flatMap((name) => {
      const entry = new URL(name, dir);
      if (statSync(entry).isDirectory()) return walk(new URL(`${name}/`, dir));
      return name.endsWith(".tsx") && !name.includes(".test.") ? [entry.pathname] : [];
    });
  const tsx = [
    ...SURFACE_FILES.map((file) => new URL(file, SRC_ROOT).pathname),
    ...SURFACE_DIRS.flatMap((dir) => walk(new URL(`${dir}/`, SRC_ROOT))),
  ].map((file) => readFileSync(file, "utf8"));
  const classes = new Set(
    tsx.flatMap((text) => text.match(/[a-z][a-z0-9]*(?:[-_]{1,2}[a-z0-9]+)+|[a-z]{3,}/g) ?? []),
  );

  const OTHER = LOOK_FILES.find(([file]) => file === "other.css")?.[1] ?? "";
  const norm = (selector: string): string =>
    selector.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
  const floored = new Set(
    parseRules(OTHER)
      .filter(({ body }) => declaration(body, "font-size") === "11px")
      .flatMap(({ selector }) => selectors(selector).map(norm)),
  );
  const prefix = norm(
    selectors(
      parseRules(OTHER).find(({ body }) => declaration(body, "--text-primary") !== null)
        ?.selector ?? "",
    )[0] ?? "",
  );

  it("lifts every sub-11 px classic rule these surfaces render", () => {
    expect(prefix).toMatch(/^:root\[data-look="candidate-d"\] :is\(/);
    const missing = new Set<string>();
    for (const [file, css] of CLASSIC) {
      for (const { selector, body } of parseRules(css)) {
        const size = declaration(body, "font-size");
        const value = size === null ? null : px(size);
        if (value === null || value >= 11) continue;
        for (const part of selectors(selector)) {
          if (part.startsWith(":root") || part.startsWith("html")) continue;
          // The key (rightmost) compound's classes, any of them rendered here.
          const key =
            part
              .split(/\s+|>|\+|~/)
              .filter(Boolean)
              .at(-1) ?? "";
          const keyClasses = [...key.matchAll(/\.([\w-]+)/g)].map((m) => m[1] ?? "");
          if (keyClasses.length === 0 || !keyClasses.some((name) => classes.has(name))) continue;
          if (!floored.has(norm(`${prefix} ${part}`))) missing.add(`${file}: ${part}`);
        }
      }
    }
    expect([...missing].sort()).toEqual([]);
  });
});
