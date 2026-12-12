/**
 * The widget's ground in a host's frame (Playwright Chromium, the shipped
 * stylesheet), on two origins served here. A host page shaped like
 * staging.xochi.fi/trade (a 60 px header, an 800 px frame column, 8 px of
 * padding; 1280x720 and 390x844) mounts the frame with the real
 * `createXochiWidget`. The frame runs the shipped `applyInitialWidgetTheme`
 * (src/frameStart.ts, what a frame's entry runs before its trading chunk)
 * over the real Trade trees: Candidate D's and classic's fixtures, under
 * EmbedApp's atmosphere layers. No module is mocked.
 *
 * In the dim and light themes, for both looks:
 *   - with `ground: "host"` the host page shows through everywhere outside
 *     the widget, exactly, even on a host whose own page declares
 *     `color-scheme: dark`, and still after the theme changes in place. The
 *     card itself paints the same on two different host colours (opaque).
 *   - with a picker or dialog open (the token picker, the Trust picker, the
 *     wallet picker), it paints the same on two host colours (opaque), and
 *     only in the widget's column: the gutters beside it stay the host's.
 *   - a toast sits in the widget's column, not in the host's margin.
 *   - without the opt-in the frame keeps its own opaque ground: a light frame
 *     on a dark page, or a dim one on a white page, paints the same on two
 *     host colours, so nothing of the host's page shows through.
 *   - opened directly (not framed), even with `ground=host`, the document is
 *     not marked and keeps its own ground.
 *
 * With `EMBED_FRAME_SCREENSHOTS=<dir>` each Candidate D view and classic's
 * swap are also saved on a staging-like host (its atmosphere, both themes),
 * as main paints them and with the opt-in.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { RollupOutput } from "rollup";
import { build } from "vite";
import { chromium, type Browser, type Frame, type Page } from "playwright";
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
const OTHER = fixture("candidate-d-other-dom");
const CLASSIC = fixture("classic-trade-dom");
const MAIN = '<main class="launch-screen launch-screen--full">';

type Theme = "dim" | "light";
type Look = "candidate-d" | "classic";

/** A widget view: its look, its Trade tree, and the overlay or toast it shows, if any. */
interface View {
  name: string;
  look: Look;
  body: string;
  overlay?: string;
  toast?: boolean;
}

const VIEWS: readonly View[] = [
  { name: "candD-swap", look: "candidate-d", body: SWEEP.swap },
  { name: "classic-swap", look: "classic", body: CLASSIC.swap },
  {
    name: "candD-tokenPicker",
    look: "candidate-d",
    body: SWEEP.tokenPicker,
    overlay: ".cd-picker",
  },
  { name: "candD-trust", look: "candidate-d", body: SWEEP.trustProof, overlay: ".trust-picker" },
  {
    name: "candD-wallet",
    look: "candidate-d",
    body: SWEEP.walletPicker,
    overlay: ".cd-wallet-picker",
  },
  { name: "candD-toast", look: "candidate-d", body: `${SWEEP.swap}${OTHER.toast}`, toast: true },
];

/** The xochi host's /trade layout, as measured on staging (2026-12-11). */
const SIZES = [
  { name: "1280x720", width: 1280, height: 720, header: 60, pad: 8 },
  { name: "390x844", width: 390, height: 844, header: 44, pad: 8 },
] as const;
type Size = (typeof SIZES)[number];

/** Two flat host colours no theme of the widget uses, so a host pixel is unmistakable. */
type Rgb = readonly [number, number, number];
const HOST_A: Rgb = [37, 140, 99];
const HOST_B: Rgb = [190, 40, 150];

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

/**
 * The host page: a header and a centred frame column, on `ground` (a CSS
 * background). `scheme` is the page's own color-scheme, which the iframe
 * inherits unless createXochiWidget sets one.
 */
function hostPage(size: Size, ground: string, scheme: string, tall: boolean): string {
  return (
    `<!doctype html><html style="color-scheme:${scheme}"><head><meta charset="utf-8"><style>` +
    `body{margin:0;min-height:100vh;background:${ground};background-attachment:fixed}` +
    `header{height:${String(size.header)}px;box-sizing:border-box;` +
    `border-bottom:1px solid rgba(128,128,128,.25);` +
    `font:600 18px/${String(size.header)}px monospace;letter-spacing:.3em;padding:0 24px}` +
    `main{display:flex;justify-content:center;padding:${String(size.pad)}px}` +
    `#host{display:flex;width:min(100%,800px)}` +
    `#host iframe{display:block;width:100%;border:0;height:` +
    // The checks: taller than every view, so space under the widget is always
    // in the frame (staging's frame is at least 700 px; the host page scrolls).
    (tall ? "1000px" : `calc(100vh - ${String(size.header + 2 * size.pad)}px)`) +
    `}</style></head><body><header>XOCHI</header><main><div id="host"></div></main>` +
    `<script type="module" src="/host.js"></script></body></html>`
  );
}

/** The frame: EmbedApp's atmosphere layers over a real Trade tree; its entry runs on load. */
function framePage(css: string, view: View): string {
  const look = view.look === "candidate-d" ? ' data-look="candidate-d"' : "";
  const body = view.body.includes(MAIN) ? view.body : `${MAIN}</main>${view.body}`;
  return (
    `<!doctype html><html${look}><head><meta charset="utf-8">` +
    `<style>${css}</style></head><body>` +
    `<div class="pearl-bg demo-bg"></div><div class="dark-overlay demo-overlay"></div>` +
    `<div id="root">${body}</div>` +
    `<script type="module" src="/frame.js"></script></body></html>`
  );
}

/** Both entries, built with Vite as a consuming app builds them. Every chunk by path. */
async function bundle(): Promise<Map<string, string>> {
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const out = (await build({
    configFile: false,
    envFile: false,
    mode: "production",
    root: resolve(SRC, ".."),
    base: "/",
    logLevel: "silent",
    build: {
      write: false,
      minify: false,
      rollupOptions: {
        input: {
          frame: resolve(SRC, "test/embedFrameHarness.ts"),
          host: resolve(SRC, "test/embedFrameHost.ts"),
        },
        output: { format: "es", entryFileNames: "[name].js" },
      },
    },
  }).finally(() => {
    process.env.NODE_ENV = nodeEnv;
  })) as RollupOutput | RollupOutput[];
  const files = new Map<string, string>();
  for (const file of (Array.isArray(out) ? out : [out]).flatMap((o) => o.output))
    if (file.type === "chunk") files.set(`/${file.fileName}`, file.code);
  return files;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
type Point = [number, number];

describe.skipIf(!available)("widget ground in a host frame", () => {
  let browser: Browser;
  let frameOrigin = "";
  let hostOrigin = "";
  const servers: Server[] = [];
  const css = stylesheet(resolve(SRC, "index.css"));
  /** What the servers serve next: one view and host at a time, as the tests run in order. */
  let view: View = VIEWS[0];
  let host = { size: SIZES[0] as Size, ground: "", scheme: "normal", tall: true };

  async function serve(
    respond: (path: string) => [string, string | Buffer],
  ): Promise<{ origin: string; server: Server }> {
    const server = createServer((req, res) => {
      const [type, body] = respond(new URL(req.url ?? "/", "http://localhost").pathname);
      res.writeHead(200, { "content-type": type });
      res.end(body);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    return { origin: `http://localhost:${String(port)}`, server };
  }

  beforeAll(async () => {
    browser = await chromium.launch();
    const files = await bundle();
    const script = (path: string): [string, string] | null => {
      const code = files.get(path);
      return code === undefined ? null : ["text/javascript", code];
    };
    const frame = await serve((path) => {
      // The stylesheet's own fonts, so lines wrap as shipped.
      if (path.startsWith("/assets/fonts/"))
        return ["font/woff2", readFileSync(resolve(SRC, path.slice(1)))];
      return script(path) ?? ["text/html", framePage(css, view)];
    });
    const hostServer = await serve(
      (path) =>
        script(path) ?? ["text/html", hostPage(host.size, host.ground, host.scheme, host.tall)],
    );
    frameOrigin = frame.origin;
    hostOrigin = hostServer.origin;
    servers.push(frame.server, hostServer.server);
  }, 300_000);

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
    frame: Frame;
    /** The iframe's box on the host page. */
    box: Box;
    /** The widget's painted extent on the host page. */
    widget: { left: number; right: number; bottom: number };
    card: Box | null;
    /** The column an open overlay paints, on the host page. */
    column: Box | null;
    toast: Box | null;
    embedded: boolean;
    /** The iframe's and the frame root's computed color-scheme. */
    schemes: [string, string];
  }

  async function waitForFrame(page: Page): Promise<Frame> {
    for (let i = 0; i < 100; i++) {
      const frame = page.frames().find((f) => f.url().startsWith(frameOrigin));
      if (frame !== undefined) return frame;
      await page.waitForTimeout(50);
    }
    throw new Error("no frame");
  }

  /** The widget's boxes inside the frame, in frame coordinates. */
  const measure = (frame: Frame, v: View) =>
    frame.evaluate(
      ({ overlay, toast }) => {
        const main = document.querySelector(".launch-screen");
        if (main === null) throw new Error("no widget");
        const style = (el: Element) => getComputedStyle(el);
        const visible = (color: string) => !/^(transparent|rgba\(.*, 0\))$/.test(color);
        // Every box that paints something: the tabs, the card, what sits under it.
        const boxes = Array.from(main.querySelectorAll("*"))
          .filter((el) => {
            if (el.getClientRects().length === 0) return false;
            const s = style(el);
            const text = Array.from(el.childNodes).some(
              (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
            );
            return (
              text ||
              el instanceof SVGElement ||
              ["IMG", "INPUT"].includes(el.tagName) ||
              visible(s.backgroundColor) ||
              s.backgroundImage !== "none" ||
              s.boxShadow !== "none" ||
              (Number.parseFloat(s.borderTopWidth) > 0 && visible(s.borderTopColor)) ||
              (Number.parseFloat(s.borderLeftWidth) > 0 && visible(s.borderLeftColor))
            );
          })
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.height > 0);
        const rect = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
        // The card, where a view shows one (an overlay's view may hide it).
        const cardEl =
          document.querySelector(".launch-screen > .widget-panel:not([hidden]) .trade-card") ??
          document.querySelector(".launch-screen > .widget-panel:not([hidden])");
        const overlayEl = overlay ? document.querySelector(overlay) : null;
        // The column an overlay paints: the widget's column, centred, never wider than it.
        let column = null;
        if (overlayEl !== null) {
          const r = overlayEl.getBoundingClientRect();
          const declared = Number.parseFloat(
            style(document.documentElement).getPropertyValue("--embed-column"),
          );
          const width = Math.min(r.width, Number.isNaN(declared) ? r.width : declared);
          column = { x: r.x + (r.width - width) / 2, y: r.y, width, height: r.height };
        }
        const toastEl = toast ? document.querySelector(".toast-container") : null;
        // A toast is the widget's too: it paints where the container puts it.
        if (toastEl !== null) boxes.push(toastEl.getBoundingClientRect());
        return {
          left: Math.min(...boxes.map((r) => r.left)),
          right: Math.max(...boxes.map((r) => r.right)),
          bottom: Math.max(...boxes.map((r) => r.bottom)),
          card: cardEl === null ? null : rect(cardEl.getBoundingClientRect()),
          column,
          toast: toastEl ? rect(toastEl.getBoundingClientRect()) : null,
          embedded: document.documentElement.hasAttribute("data-embedded"),
          rootScheme: style(document.documentElement).colorScheme,
        };
      },
      { overlay: v.overlay ?? null, toast: v.toast === true },
    );

  async function open(
    v: View,
    size: Size,
    params: { theme: Theme; ground?: "host"; hostGround: string; hostScheme?: string },
    tall = true,
  ): Promise<Opened> {
    view = v;
    host = { size, ground: params.hostGround, scheme: params.hostScheme ?? "normal", tall };
    const page = await browser.newPage({
      viewport: { width: size.width, height: size.height },
      reducedMotion: "reduce",
    });
    await page.goto(hostOrigin);
    await page.waitForFunction(() => typeof window.createXochiWidget === "function");
    await page.evaluate(
      ({ origin, theme, ground }) => {
        const container = document.getElementById("host");
        if (container === null) throw new Error("no host");
        window.widget = window.createXochiWidget(container, {
          origin,
          provider: null,
          params: ground === null ? { theme } : { theme, ground },
        });
      },
      { origin: frameOrigin, theme: params.theme, ground: params.ground ?? null },
    );
    const iframe = page.locator("iframe");
    await iframe.waitFor({ state: "visible" });
    const frame = await waitForFrame(page);
    await frame.waitForSelector("html[data-ready]", { state: "attached" });
    await frame.evaluate(() => document.fonts.ready.then(() => undefined));
    // Finite entrances (a toast slides in) settle; endless ones are decorative.
    await frame.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished),
      ).then(() => undefined),
    );
    const box = await iframe.boundingBox();
    if (box === null) throw new Error("no iframe box");
    const iframeScheme = await iframe.evaluate((el) => getComputedStyle(el).colorScheme);
    const inner = await measure(frame, v);
    const shift = (b: Box | null) => (b === null ? null : { ...b, x: box.x + b.x, y: box.y + b.y });
    return {
      page,
      frame,
      box,
      widget: {
        left: box.x + inner.left,
        right: box.x + inner.right,
        bottom: box.y + inner.bottom,
      },
      card: shift(inner.card),
      column: shift(inner.column),
      toast: shift(inner.toast),
      embedded: inner.embedded,
      schemes: [iframeScheme, inner.rootScheme],
    };
  }

  /**
   * The host page's colour at each point, from a full-page screenshot the
   * browser decodes itself (no image library); only the samples cross back.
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

  const near = (a: Rgb, b: Rgb, by = 2) => a.every((c, i) => Math.abs(c - b[i]) <= by);
  const flat = (rgb: Rgb) => `rgb(${rgb.join(",")})`;

  /** A grid of points inside `box`, `step` apart, 3 px in from its edges. */
  function grid(box: Box, step: number): Point[] {
    const points: Point[] = [];
    for (let y = box.y + 3; y < box.y + box.height - 3; y += step)
      for (let x = box.x + 3; x < box.x + box.width - 3; x += step) points.push([x, y]);
    return points;
  }

  /**
   * Points in the frame but clear of the widget (16 px past its outermost
   * boxes, for shadows) and of an open overlay's column: the gutters beside
   * it, and the space under it when no overlay fills the column.
   */
  function outside(o: Opened): Point[] {
    const left = Math.min(o.widget.left, o.column?.x ?? Infinity) - 16;
    const right = Math.max(o.widget.right, o.column ? o.column.x + o.column.width : -Infinity) + 16;
    return grid(o.box, 12).filter(
      ([x, y]) => x < left || x > right || (o.column === null && y > o.widget.bottom + 16),
    );
  }

  /**
   * The overlay's column, or the card: what must paint the same on any host.
   * 12 px in from its edges, clear of rounded corners.
   */
  function own(o: Opened): Point[] {
    const area = o.column ?? o.card;
    if (area === null) throw new Error("no card and no overlay");
    const inset = {
      x: area.x + 9,
      y: area.y + 9,
      width: area.width - 18,
      height: area.height - 18,
    };
    return grid({ ...inset, height: Math.min(inset.height, 600) }, 9);
  }

  const CASES = VIEWS.flatMap((v) =>
    SIZES.flatMap((size) =>
      (["dim", "light"] as const).map((theme) => ({ v, size, theme, label: v.name })),
    ),
  );

  it.each(CASES)(
    "$label at $size.name ($theme), ground host: the host shows through, the widget does not",
    async ({ v, size, theme }) => {
      // The host page declares dark, as a dark host often does: the pinned
      // iframe must still match the frame in either theme.
      const options = { theme, ground: "host" as const, hostScheme: "dark" };
      const a = await open(v, size, { ...options, hostGround: flat(HOST_A) });
      expect(a.embedded).toBe(true);
      expect(a.schemes).toEqual(["normal", "normal"]);
      const gutters = outside(a);
      if (size.name === "1280x720") expect(gutters.length).toBeGreaterThan(20);
      const ownPoints = own(a);
      const both = await sample(a.page, [...gutters, ...ownPoints]);
      const painted = gutters.filter((_, i) => !near(both[i], HOST_A));
      expect(painted, `${String(painted.length)} of ${String(gutters.length)} painted`).toEqual([]);
      await a.page.close();

      // The same view on another host colour: the widget's own pixels are its own.
      const b = await open(v, size, { ...options, hostGround: flat(HOST_B) });
      const ownB = await sample(b.page, ownPoints);
      const ownA = both.slice(gutters.length);
      expect(ownPoints.filter((_, i) => !near(ownA[i], ownB[i], 1))).toEqual([]);
      if (b.toast !== null) {
        // In the card's column (its padding aside), not in the host's margin.
        const card = b.card ?? b.toast;
        expect(b.toast.x).toBeGreaterThanOrEqual(card.x - 12);
        expect(b.toast.x + b.toast.width).toBeLessThanOrEqual(card.x + card.width + 12);
      }

      // The theme changes in place: still nothing of the frame outside the widget.
      await b.frame.evaluate(
        (next) => {
          if (next === "light") document.documentElement.dataset.theme = "light";
          else delete document.documentElement.dataset.theme;
        },
        theme === "light" ? "dim" : "light",
      );
      const after = await sample(b.page, gutters);
      expect(gutters.filter((_, i) => !near(after[i], HOST_B))).toEqual([]);
      await b.page.close();
    },
  );

  it.each(
    (["dim", "light"] as const).flatMap((theme) =>
      (["candD-swap", "classic-swap"] as const).map((name) => ({
        theme,
        v: VIEWS.find((x) => x.name === name) as View,
        label: name,
      })),
    ),
  )(
    "$label ($theme), no opt-in: the frame keeps its own opaque ground on any host",
    async ({ v, theme }) => {
      // A light frame on a dark page, and a dim one on a white page, included.
      const grounds: Rgb[] = theme === "light" ? [[10, 10, 12], HOST_B] : [[255, 255, 255], HOST_A];
      const seen: Rgb[][] = [];
      let points: Point[] = [];
      for (const ground of grounds) {
        const o = await open(v, SIZES[0], { theme, hostGround: flat(ground) });
        expect(o.embedded).toBe(false);
        if (points.length === 0) points = outside(o);
        const colors = await sample(o.page, points);
        expect(colors.filter((c) => near(c, ground))).toEqual([]);
        seen.push(colors);
        await o.page.close();
      }
      expect(points.length).toBeGreaterThan(20);
      expect(points.filter((_, i) => !near(seen[0][i], seen[1][i], 1))).toEqual([]);
    },
  );

  it("opened directly, even with ground=host, keeps its own ground", async () => {
    view = VIEWS[0];
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto(`${frameOrigin}/embed?theme=dim&ground=host`);
    await page.waitForSelector("html[data-ready]", { state: "attached" });
    const state = await page.evaluate(() => ({
      embedded: document.documentElement.hasAttribute("data-embedded"),
      body: getComputedStyle(document.body).backgroundColor,
      layer: getComputedStyle(document.querySelector(".pearl-bg") as Element).display,
    }));
    expect(state.embedded).toBe(false);
    expect(state.body).not.toBe("rgba(0, 0, 0, 0)");
    expect(state.layer).not.toBe("none");
    await page.close();
  });

  it.skipIf(!SHOTS)(
    "saves staging-like screenshots, as main paints them and with the opt-in",
    async () => {
      const dir = SHOTS ?? "";
      mkdirSync(dir, { recursive: true });
      for (const v of VIEWS.filter((x) => !x.toast))
        for (const size of SIZES)
          for (const theme of ["dim", "light"] as const)
            for (const ground of [undefined, "host"] as const) {
              const o = await open(
                v,
                size,
                { theme, ground, hostGround: STAGING_GROUND[theme] },
                false,
              );
              const label = ground === undefined ? "default" : "ground-host";
              await o.page.screenshot({
                path: join(dir, `${v.name}-${size.name}-${theme}-${label}.png`),
              });
              await o.page.close();
            }
    },
    900_000,
  );
});
