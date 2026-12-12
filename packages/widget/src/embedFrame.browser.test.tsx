/**
 * The widget in a host's frame paints only its card (Playwright Chromium, the
 * shipped stylesheet), on two origins served here: a host page shaped like
 * staging.xochi.fi/trade (a 60 px header, an 800 px frame column, 8 px of
 * padding; 1280x720 and 390x844) frames a widget document that runs the real
 * `markEmbeddedFrame` over the real Trade trees (Candidate D's and classic's
 * fixtures, under EmbedApp's atmosphere layers). No module is mocked.
 *
 * In the dim and light themes, for both looks:
 *   - a host that declares the frame's color-scheme on its <iframe> sees its
 *     own page through the frame everywhere outside the widget: the gutters
 *     beside the card and the space under it are the host's colour, exactly;
 *   - a host with no background and no color-scheme still gets a ground the
 *     widget's text reads on (4.5:1 against the theme's text colour);
 *   - the token picker and the Trust picker stay opaque: no pixel of the host
 *     shows through either.
 *
 * With `EMBED_FRAME_SCREENSHOTS=<dir>` each Candidate D view is also saved on
 * a staging-like host (its atmosphere, both themes, with and without the
 * host's color-scheme rule), before (`unmarked`: the frame as main paints it)
 * and after.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Browser, type Page } from "playwright";
import { transformWithEsbuild } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const SHOTS = process.env.EMBED_FRAME_SCREENSHOTS;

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
  throw new Error("Playwright's Chromium is missing; CI must run the embed frame suite");
}

const fixture = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(SRC, `test/fixtures/${name}.json`), "utf8")) as Record<
    string,
    string
  >;

const SWEEP = fixture("candidate-d-sweep-dom");
const CLASSIC = fixture("classic-trade-dom");

type Theme = "dim" | "light";
type Look = "candidate-d" | "classic";

/** A widget view: its look, its Trade tree, and the overlay it opens, if any. */
interface View {
  name: string;
  look: Look;
  body: string;
  overlay?: string;
}

const VIEWS: readonly View[] = [
  { name: "candD-swap", look: "candidate-d", body: SWEEP.swap },
  {
    name: "candD-tokenPicker",
    look: "candidate-d",
    body: SWEEP.tokenPicker,
    overlay: ".cd-picker",
  },
  { name: "candD-trust", look: "candidate-d", body: SWEEP.trustProof, overlay: ".trust-picker" },
  { name: "classic-swap", look: "classic", body: CLASSIC.swap },
];

/** The xochi host's /trade layout, as measured on staging (2026-12-11). */
const SIZES = [
  { name: "1280x720", width: 1280, height: 720, header: 60, pad: 8 },
  { name: "390x844", width: 390, height: 844, header: 44, pad: 8 },
] as const;

/** A flat host colour no theme of the widget uses, so a host pixel is unmistakable. */
const HOST_RGB = [37, 140, 99] as const;

/**
 * The host page. `ground`: a flat colour (the checks), nothing (a host that
 * sets no background), or staging's own atmosphere (the screenshots).
 * `scheme`: whether the host declares the frame's color-scheme on the iframe.
 */
interface HostSetup {
  ground: "flat" | "none" | "staging";
  scheme: boolean;
  theme: Theme;
  size: (typeof SIZES)[number];
}

const STAGING_GROUND: Record<Theme, string> = {
  dim:
    "radial-gradient(ellipse at 20% 80%, rgba(120,90,160,.10), transparent 50%)," +
    "radial-gradient(ellipse at 80% 20%, rgba(90,140,120,.08), transparent 40%)," +
    "linear-gradient(160deg, #12121a, #0a0a0c)",
  light:
    "radial-gradient(ellipse at 20% 80%, rgba(200,180,230,.25), transparent 50%)," +
    "radial-gradient(ellipse at 80% 20%, rgba(190,225,205,.25), transparent 40%)," +
    "linear-gradient(160deg, #f6f3ee, #fbfaf7)",
};

function hostPage(frameUrl: string, setup: HostSetup): string {
  const { ground, scheme, theme, size } = setup;
  const dark = theme !== "light";
  const background =
    ground === "flat"
      ? `rgb(${HOST_RGB.join(",")})`
      : ground === "staging"
        ? STAGING_GROUND[theme]
        : "none";
  const header =
    ground === "none"
      ? ""
      : `<header style="height:${String(size.header)}px;box-sizing:border-box;` +
        `border-bottom:1px solid ${dark ? "rgba(255,255,255,.08)" : "rgba(0,0,0,.08)"};` +
        `background:${dark ? "rgba(10,10,12,.85)" : "rgba(255,255,255,.95)"};` +
        `color:${dark ? "#e8e4dc" : "#2a2622"};font:600 18px/1 monospace;` +
        `letter-spacing:.3em;display:flex;align-items:center;padding:0 24px">XOCHI</header>`;
  return (
    `<!doctype html><html><head><meta charset="utf-8"><style>` +
    `body{margin:0;min-height:100vh;background:${background};background-attachment:fixed}` +
    `main{display:flex;justify-content:center;padding:${String(size.pad)}px}` +
    `iframe{display:block;width:min(100%,800px);border:0;height:` +
    // The checks: taller than every view, so space under the widget is always
    // in the frame (staging's frame is at least 700 px; the host page scrolls).
    (ground === "staging" ? `calc(100vh - ${String(size.header + 2 * size.pad)}px)` : "1000px") +
    `}` +
    (scheme ? `iframe{color-scheme:${dark ? "dark" : "light"}}` : "") +
    `</style></head><body>${header}<main><iframe src="${frameUrl}" title="Xochi"></iframe></main>` +
    `</body></html>`
  );
}

/** The frame: EmbedApp's atmosphere layers over a real Trade tree, marked as EmbedApp marks it. */
function framePage(css: string, view: View, theme: Theme, marked: boolean): string {
  const look = view.look === "candidate-d" ? ' data-look="candidate-d"' : "";
  const themeAttr = theme === "light" ? ' data-theme="light"' : "";
  return (
    `<!doctype html><html${look}${themeAttr}><head><meta charset="utf-8">` +
    `<style>${css}</style></head><body>` +
    `<div class="pearl-bg demo-bg"></div><div class="dark-overlay demo-overlay"></div>` +
    `<div id="root">${view.body}</div>` +
    `<script type="module">` +
    (marked ? `import { markEmbeddedFrame } from "/embedFrame.js"; markEmbeddedFrame();` : "") +
    `document.documentElement.dataset.ready = "";</script></body></html>`
  );
}

describe.skipIf(!available)("widget in a host frame", () => {
  let browser: Browser;
  let frameOrigin = "";
  let hostOrigin = "";
  const servers: Server[] = [];
  const css = stylesheet(resolve(SRC, "index.css"));
  let embedFrameJs = "";

  async function serve(respond: (url: URL) => [string, string | Buffer]): Promise<{
    origin: string;
    server: Server;
  }> {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const [type, body] = respond(url);
      res.writeHead(200, { "content-type": type });
      res.end(body);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    return { origin: `http://localhost:${String(port)}`, server };
  }

  beforeAll(async () => {
    browser = await chromium.launch();
    const source = readFileSync(resolve(SRC, "lib/embedFrame.ts"), "utf8");
    embedFrameJs = (await transformWithEsbuild(source, "embedFrame.ts")).code;
    const frame = await serve((url) => {
      if (url.pathname === "/embedFrame.js") return ["text/javascript", embedFrameJs];
      // The stylesheet's own fonts, so lines wrap as shipped.
      if (url.pathname.startsWith("/assets/fonts/"))
        return ["font/woff2", readFileSync(resolve(SRC, url.pathname.slice(1)))];
      const view = VIEWS.find((v) => v.name === url.searchParams.get("view"));
      if (view === undefined) return ["text/plain", "no view"];
      const theme = url.searchParams.get("theme") === "light" ? "light" : "dim";
      return ["text/html", framePage(css, view, theme, url.searchParams.get("marked") !== "0")];
    });
    const host = await serve((url) => {
      const size = SIZES.find((s) => s.name === url.searchParams.get("size")) ?? SIZES[0];
      const theme: Theme = url.searchParams.get("theme") === "light" ? "light" : "dim";
      const ground = (url.searchParams.get("ground") ?? "flat") as HostSetup["ground"];
      const frameUrl = `${frameOrigin}/embed?${url.searchParams.toString()}`;
      return [
        "text/html",
        hostPage(frameUrl, { ground, scheme: url.searchParams.get("scheme") === "1", theme, size }),
      ];
    });
    frameOrigin = frame.origin;
    hostOrigin = host.origin;
    servers.push(frame.server, host.server);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await Promise.all(
      servers.map((s) => {
        s.closeAllConnections();
        return new Promise((done) => s.close(done));
      }),
    );
  }, 60_000);

  interface Opened {
    page: Page;
    /** The iframe's box on the host page. */
    frame: { x: number; y: number; width: number; height: number };
    /** The widget's own boxes, in host-page coordinates. */
    widget: { left: number; right: number; bottom: number };
    overlay: { x: number; y: number; width: number; height: number } | null;
    /** The theme's text colour, as the frame computes it. */
    text: string;
    embedded: boolean;
  }

  async function open(
    view: View,
    size: (typeof SIZES)[number],
    params: { theme: Theme; ground: HostSetup["ground"]; scheme: boolean; marked?: boolean },
  ): Promise<Opened> {
    const page = await browser.newPage({
      viewport: { width: size.width, height: size.height },
      reducedMotion: "reduce",
    });
    const query = new URLSearchParams({
      view: view.name,
      size: size.name,
      theme: params.theme,
      ground: params.ground,
      scheme: params.scheme ? "1" : "0",
      marked: params.marked === false ? "0" : "1",
    });
    await page.goto(`${hostOrigin}/?${query.toString()}`);
    const iframe = page.locator("iframe");
    const box = await iframe.boundingBox();
    if (box === null) throw new Error("no iframe");
    const frame = page.frames().find((f) => f.url().startsWith(frameOrigin));
    if (frame === undefined) throw new Error("no frame");
    await frame.waitForSelector("html[data-ready]", { state: "attached" });
    await frame.evaluate(() => document.fonts.ready.then(() => undefined));
    const inner = await frame.evaluate((overlaySelector) => {
      const main = document.querySelector(".launch-screen");
      if (main === null) throw new Error("no widget");
      // Every box that paints something: the tabs, the card, what sits under it.
      const boxes = Array.from(main.querySelectorAll<Element>("*"))
        .filter((el) => {
          if (el.getClientRects().length === 0) return false;
          const style = getComputedStyle(el);
          const visible = (color: string) => !/^(transparent|rgba\(.*, 0\))$/.test(color);
          const text = Array.from(el.childNodes).some(
            (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
          );
          return (
            text ||
            el instanceof SVGElement ||
            ["IMG", "INPUT"].includes(el.tagName) ||
            visible(style.backgroundColor) ||
            style.backgroundImage !== "none" ||
            style.boxShadow !== "none" ||
            (Number.parseFloat(style.borderTopWidth) > 0 && visible(style.borderTopColor)) ||
            (Number.parseFloat(style.borderLeftWidth) > 0 && visible(style.borderLeftColor))
          );
        })
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const rect = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
      const overlayEl = overlaySelector ? document.querySelector(overlaySelector) : null;
      return {
        left: Math.min(...boxes.map((r) => r.left)),
        right: Math.max(...boxes.map((r) => r.right)),
        bottom: Math.max(...boxes.map((r) => r.bottom)),
        overlay: overlayEl ? rect(overlayEl.getBoundingClientRect()) : null,
        text: getComputedStyle(document.body).color,
        embedded: document.documentElement.hasAttribute("data-embedded"),
      };
    }, view.overlay ?? null);
    return {
      page,
      frame: box,
      widget: {
        left: box.x + inner.left,
        right: box.x + inner.right,
        bottom: box.y + inner.bottom,
      },
      overlay: inner.overlay
        ? { ...inner.overlay, x: box.x + inner.overlay.x, y: box.y + inner.overlay.y }
        : null,
      text: inner.text,
      embedded: inner.embedded,
    };
  }

  type Point = [number, number];
  type Rgb = [number, number, number];

  /**
   * The host page's colour at each point, from a screenshot the browser
   * decodes itself (no image library); only the samples cross back.
   */
  async function sample(page: Page, points: readonly Point[]): Promise<Rgb[]> {
    const png = (await page.screenshot({ fullPage: true })).toString("base64");
    const decoder = await browser.newPage();
    const colors = await decoder.evaluate(
      async ({ data, at }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d");
        if (context === null) throw new Error("no canvas");
        context.drawImage(image, 0, 0);
        const { data: rgba, width } = context.getImageData(0, 0, canvas.width, canvas.height);
        return at.map(([x, y]) => {
          const i = (Math.floor(y) * width + Math.floor(x)) * 4;
          return [rgba[i], rgba[i + 1], rgba[i + 2]] as [number, number, number];
        });
      },
      { data: png, at: points as Point[] },
    );
    await decoder.close();
    return colors;
  }

  const isHost = ([r, g, b]: readonly number[]) =>
    Math.abs(r - HOST_RGB[0]) <= 2 &&
    Math.abs(g - HOST_RGB[1]) <= 2 &&
    Math.abs(b - HOST_RGB[2]) <= 2;

  /**
   * Points in the frame but clear of the widget (16 px past its outermost
   * boxes, for shadows) and of its open overlay: the gutters beside it and
   * the space under it.
   */
  function outside(o: Opened): Point[] {
    const points: Point[] = [];
    const { x, y, width, height } = o.frame;
    for (let py = y + 2; py < y + height - 2; py += 12)
      for (let px = x + 2; px < x + width - 2; px += 12) {
        const beside = px < o.widget.left - 16 || px > o.widget.right + 16;
        const under = py > o.widget.bottom + 16;
        const overlay =
          o.overlay !== null &&
          px >= o.overlay.x &&
          px <= o.overlay.x + o.overlay.width &&
          py >= o.overlay.y &&
          py <= o.overlay.y + o.overlay.height;
        if ((beside || under) && !overlay) points.push([px, py]);
      }
    return points;
  }

  const luminance = ([r, g, b]: readonly number[]) => {
    const lin = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const contrast = (a: readonly number[], b: readonly number[]) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (hi + 0.05) / (lo + 0.05);
  };
  const rgb = (color: string) => (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);

  const CASES = VIEWS.flatMap((view) =>
    SIZES.flatMap((size) =>
      (["dim", "light"] as const).map((theme) => ({ view, size, theme, label: view.name })),
    ),
  );

  it.each(CASES)(
    "$label at $size.name ($theme): the host shows through outside the widget",
    async ({ view, size, theme }) => {
      const o = await open(view, size, { theme, ground: "flat", scheme: true });
      expect(o.embedded).toBe(true);
      const points = outside(o);
      if (o.overlay === null) expect(points.length).toBeGreaterThan(20);
      const inside: Point[] = [];
      if (o.overlay !== null) {
        const { x, y, width, height } = o.overlay;
        for (let py = y + 2; py < y + height - 2; py += 6)
          for (let px = x + 2; px < x + width - 2; px += 6) inside.push([px, py]);
      }
      const colors = await sample(o.page, [...points, ...inside]);
      const covered = points.filter((_, i) => !isHost(colors[i] ?? [0, 0, 0]));
      expect(
        covered,
        `${String(covered.length)} of ${String(points.length)} points painted`,
      ).toEqual([]);
      if (o.overlay !== null) {
        // An overlay keeps its own opaque ground: no host pixel inside it.
        expect(inside.length).toBeGreaterThan(20);
        const shown = inside.filter((_, i) => isHost(colors[points.length + i] ?? [0, 0, 0]));
        expect(shown).toEqual([]);
      }
      await o.page.close();
    },
  );

  it.each(CASES)(
    "$label at $size.name ($theme): a host with no background still gives the text a ground",
    async ({ view, size, theme }) => {
      const o = await open(view, size, { theme, ground: "none", scheme: false });
      const points = outside(o);
      if (o.overlay === null) expect(points.length).toBeGreaterThan(20);
      const text = rgb(o.text);
      const colors = await sample(o.page, points);
      const unreadable = points.filter((_, i) => contrast(colors[i] ?? [0, 0, 0], text) < 4.5);
      expect(unreadable, `${o.text} on the frame's ground`).toEqual([]);
      await o.page.close();
    },
  );

  it.skipIf(!SHOTS)(
    "saves staging-like before and after screenshots",
    async () => {
      const dir = SHOTS ?? "";
      mkdirSync(dir, { recursive: true });
      for (const view of VIEWS.filter((v) => v.look === "candidate-d"))
        for (const size of SIZES)
          for (const theme of ["dim", "light"] as const)
            for (const [label, marked, scheme] of [
              ["before", false, false],
              ["after", true, false],
              ["after-host-scheme", true, true],
            ] as const) {
              const o = await open(view, size, { theme, ground: "staging", scheme, marked });
              await o.page.screenshot({
                path: join(dir, `${view.name}-${size.name}-${theme}-${label}.png`),
              });
              await o.page.close();
            }
    },
    600_000,
  );
});
