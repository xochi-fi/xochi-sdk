/**
 * The Candidate D Trust picker inside a host's frame, through the whole flow
 * (Playwright Chromium, the shipped stylesheet): a host page sizes its iframe
 * with the real `createXochiWidget`, the frame runs the real bridge, the
 * widget's real height reporter and the real `TrustPicker`
 * (`src/test/trustFrameHarness.tsx`, bundled with esbuild), on two origins
 * served here. No module is mocked; the picker is driven by plain states.
 *
 * The picker is a fixed overlay portaled to <body>, so it is capped at the
 * frame's viewport, and the host sizes the frame from what the widget
 * reports. At every step (choose, what it reveals open, signing, proving,
 * confirm with its details open, confirm again after a failed send, sending,
 * an error, saved):
 *   - at 1280x720 and 1440x900 the picker fits the trade card: the frame
 *     never grows, and neither the frame nor the host page scrolls;
 *   - at 390x844 the frame may grow (the host page scrolls on a phone), but
 *     is always at least as tall as the picker's content;
 *   - nothing ever scrolls inside the frame, and the frame returns to the
 *     card's height once the picker closes. A step never moves the picker's scroll. The
 * strip keeps its height from Prove to proving, Send proof lands at the
 * panel's foot where Prove was and takes focus, the overlay's ground is
 * opaque, and the shared tip stays inside the panel.
 *
 * With `CREDENTIAL_SCREENSHOTS=<dir>` each step is saved there at each size.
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

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import SEPOLIA_DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-11155111.anvil.json";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.CREDENTIAL_SCREENSHOTS;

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
  throw new Error("Playwright's Chromium is missing; CI must run the Trust frame suite");
}

/**
 * Both entries, built with Vite as a consuming app builds the widget
 * (esbuild's single bundle orders wagmi's chain modules wrongly for this
 * tree; walletConnectOption.browser.test.tsx). Every output file by path.
 */
async function bundle(): Promise<Map<string, [string, string | Uint8Array]>> {
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const out = (await build({
    configFile: false,
    envFile: false,
    mode: "production",
    root: resolve(SRC, ".."),
    base: "/",
    logLevel: "silent",
    esbuild: { jsx: "automatic" },
    build: {
      write: false,
      minify: false,
      rollupOptions: {
        input: {
          frame: resolve(SRC, "test/trustFrameHarness.tsx"),
          host: resolve(SRC, "test/trustFrameHost.ts"),
        },
        output: { format: "es", entryFileNames: "[name].js" },
      },
    },
  }).finally(() => {
    process.env.NODE_ENV = nodeEnv;
  })) as RollupOutput | RollupOutput[];
  const files = new Map<string, [string, string | Uint8Array]>();
  for (const file of (Array.isArray(out) ? out : [out]).flatMap((o) => o.output)) {
    const type = file.fileName.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
    files.set(
      `/${file.fileName}`,
      file.type === "chunk" ? ["text/javascript", file.code] : [type, file.source],
    );
  }
  return files;
}

/** One origin: a built file by its path, else the page (`/`, the frame's `/embed`). */
async function serve(
  html: () => string,
  files: Map<string, [string, string | Uint8Array]>,
): Promise<{ origin: string; server: Server }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    // The stylesheet's own fonts, so lines wrap as shipped.
    if (path.startsWith("/assets/fonts/")) {
      res.writeHead(200, { "content-type": "font/woff2" });
      res.end(readFileSync(resolve(SRC, path.slice(1))));
      return;
    }
    const file = files.get(path);
    res.writeHead(200, { "content-type": file?.[0] ?? "text/html" });
    res.end(file?.[1] ?? html());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://localhost:${String(port)}`, server };
}

/** World ID on a chain, as staging sets it (its own issuer, the simulator). */
const worldId = (chainId: number) => ({
  appId: "app_staging_harness",
  rpId: "rp_staging_harness",
  action: `xochi-personhood-${String(chainId)}`,
  environment: "staging",
  issuerUrl: "https://issuer-world.example.test/",
});
/** Staging's providers on a chain: three test signers, and World ID outside the config. */
const STAGING_NAMES = {
  "1": { catalog: "human-passport", testSigner: true },
  "2": { catalog: "zkpassport", testSigner: true },
  "3": { catalog: "humanity-protocol", testSigner: true },
  "4": { catalog: "world-id" },
};
/**
 * As staging deploys it (xochi-widget `.env.staging`): Base Sepolia and
 * Ethereum Sepolia (the network menu), World ID on both, both proofs and both
 * rules: the longest picker the owner sees.
 */
const SETTINGS = {
  live: true,
  chains: [
    {
      chainId: 84532,
      rpcUrl: "https://sepolia.base.org",
      issuerUrl: "https://issuer.example.test/",
      deployment: DEPLOYMENT,
      worldId: worldId(84532),
    },
    {
      chainId: 11155111,
      rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
      issuerUrl: "https://issuer.example.test/",
      deployment: SEPOLIA_DEPLOYMENT,
      worldId: worldId(11155111),
    },
  ],
  proofTypes: [4, 9],
  jurisdictionIds: [0, 1],
  providerNames: { "84532": STAGING_NAMES, "11155111": STAGING_NAMES },
};

/**
 * The xochi host's /trade layout at each size, as measured on staging
 * (2026-12-11): the header's height, the frame's width and the trade card's
 * reported height.
 */
const SIZES = [
  // The owner's sizes (item 53: nothing scrolls inside the widget at any
  // step). As the real host (xochi #1000): the frame is told its visible part,
  // and a phone host opts in to room under the frame.
  {
    name: "1280x720",
    width: 1280,
    height: 720,
    header: 68,
    frame: 800,
    card: 531,
    desktop: true,
    viewport: true,
  },
  {
    name: "1440x760",
    width: 1440,
    height: 760,
    header: 68,
    frame: 800,
    card: 531,
    desktop: true,
    viewport: true,
  },
  {
    name: "390x720",
    width: 390,
    height: 720,
    header: 52,
    frame: 390,
    card: 542,
    desktop: false,
    viewport: true,
    room: true,
  },
  {
    name: "390x844",
    width: 390,
    height: 844,
    header: 52,
    frame: 390,
    card: 542,
    desktop: false,
    viewport: true,
    room: true,
  },
] as const;
/** A short phone (iPhone SE with Safari's bars) on a host passing the viewport option. */
const SHORT = {
  name: "390x550",
  width: 390,
  height: 550,
  header: 52,
  frame: 390,
  card: 623,
  desktop: false,
  viewport: true,
} as const;
/**
 * Phones on a host passing the viewport option, with a short trade card so
 * the picker needs more than the card: room enough under it (844), and not
 * (600, where the frame stops at the fold and the panel scrolls).
 */
const ROOMY = [
  {
    name: "390x844",
    width: 390,
    height: 844,
    header: 52,
    frame: 390,
    card: 360,
    desktop: false,
    viewport: true,
    room: true,
  },
  {
    name: "390x600",
    width: 390,
    height: 600,
    header: 52,
    frame: 390,
    card: 360,
    desktop: false,
    viewport: true,
    room: true,
  },
] as const;
/**
 * A 390x720 phone whose host page has a padded footer under the frame (as
 * xochi's /trade has 8 px of trailing space): the frame may grow only into
 * the space the page leaves empty, never pushing the footer past the fold.
 */
const FOOTED = {
  name: "390x720 footer",
  width: 390,
  height: 720,
  header: 52,
  frame: 390,
  card: 360,
  desktop: false,
  viewport: true,
  footer: 150,
} as const;
/**
 * Host pages the room must read right (real layout): a container padded
 * 8 px (as xochi's /trade); the widget mounted in a web component's shadow
 * root with a 150 px footer after the component; a 64 px bottom bar fixed
 * over the page's foot.
 */
const BAR = { ...FOOTED, height: 600, footer: 0, room: true, layout: "bar" } as const;
const HOSTS = [
  { ...FOOTED, name: "390x560 padded 8", height: 560, footer: 8, room: true, layout: "flow" },
  { ...FOOTED, name: "390x720 footer", room: true, layout: "flow" },
  // Room is the host's opt-in: a viewport host without it never grows the frame.
  { ...FOOTED, name: "390x720 footer, no room opt-in", room: false, layout: "flow" },
  {
    ...FOOTED,
    name: "390x720 shadow root",
    footer: 0,
    below: 150,
    room: true,
    layout: "shadow",
  },
  { ...BAR, name: "390x600 fixed bar", bar: "fixed" },
  // The bars `pinnedBottom` must also see (review hosts I to L).
  { ...BAR, name: "390x600 floating bar 16 px up", bar: "floating" },
  { ...BAR, name: "390x600 fixed bar in a shadow root", bar: "shadow" },
  { ...BAR, name: "390x600 launcher at the right", bar: "fab" },
  { ...BAR, name: "390x600 banner added after load", bar: "late" },
  // A known miss (README "Overlay viewport"): hit testing skips a bar with
  // `pointer-events: none`, so room runs under it. A host with one does not opt in.
  { ...BAR, name: "390x600 pointer-events none bar", bar: "inert", miss: true },
  // A bar already over the frame's foot, above the content's end (review host
  // P): every row of the probe band still sees it, so there is no room at all.
  {
    ...BAR,
    name: "390x720 bar over the frame's foot",
    height: 720,
    header: 332,
    footer: 8,
    bar: "over",
    still: true,
  },
] as const;
type Size =
  | (typeof SIZES)[number]
  | typeof SHORT
  | (typeof ROOMY)[number]
  | typeof FOOTED
  | (typeof HOSTS)[number];

type Step =
  | "world-disclose"
  | "world-qr"
  | "choose"
  | "signing"
  | "proving"
  | "confirm"
  | "retry"
  | "sending"
  | "error"
  | "saved"
  | "renew-confirm"
  | "renew-retry"
  | "refused";
/** A first proof through to saved, then a Renew on it: confirm, and a failed send. */
const STEPS: readonly Step[] = [
  "choose",
  "world-disclose",
  "world-qr",
  "signing",
  "proving",
  "confirm",
  "retry",
  "sending",
  "error",
  "refused",
  "saved",
  "renew-confirm",
  "renew-retry",
];

describe.skipIf(!available)("Trust picker in a host frame", () => {
  let browser: Browser;
  let frameOrigin = "";
  let hostOrigin = "";
  const servers: Server[] = [];
  const css = stylesheet(resolve(SRC, "index.css"));
  let card = 615;
  /** The deploy's providers for the next page: the three, or a fourth live one. */
  let settings: unknown = SETTINGS;

  beforeAll(async () => {
    browser = await chromium.launch();
    const files = await bundle();
    const frame = await serve(
      () =>
        `<!doctype html><html data-look="candidate-d"><head><meta charset="utf-8">` +
        `<style>${css}</style></head><body style="margin:0"><div id="root"></div>` +
        `<script>window.trustFrameConfig=${JSON.stringify({
          hostOrigin,
          settings,
          cardHeight: card,
        })}</script><script type="module" src="/frame.js"></script></body></html>`,
      files,
    );
    frameOrigin = frame.origin;
    const host = await serve(
      () =>
        `<!doctype html><html><head><meta charset="utf-8"><style>` +
        `body{margin:0;font-family:sans-serif}header{position:sticky;top:0;height:var(--h)}` +
        `#host{max-width:var(--w);margin:0 auto;padding-bottom:var(--footer,0px)}#host iframe{display:block;width:100%;border:0}</style></head><body>` +
        `<header></header><main id="host"></main>` +
        `<script type="module" src="/host.js"></script></body></html>`,
      files,
    );
    hostOrigin = host.origin;
    servers.push(frame.server, host.server);
  }, 300_000);
  afterAll(async () => {
    await browser?.close();
    // Keep-alive connections would hold `close` open.
    await Promise.all(
      servers.map((s) => {
        s.closeAllConnections();
        return new Promise((done) => s.close(done));
      }),
    );
  }, 60_000);

  async function open(
    size: Size,
    deploy: unknown = SETTINGS,
  ): Promise<{ page: Page; frame: Frame }> {
    card = size.card;
    settings = deploy;
    const page = await browser.newPage({
      viewport: { width: size.width, height: size.height },
      reducedMotion: "reduce",
    });

    await page.goto(hostOrigin);
    await page.evaluate(
      ({ origin, header, frame, viewport, room, footer, layout, below, bar }) => {
        document.documentElement.style.setProperty("--h", `${String(header)}px`);
        document.documentElement.style.setProperty("--footer", `${String(footer)}px`);
        document.documentElement.style.setProperty("--w", `${String(frame)}px`);
        const main = document.getElementById("host");
        if (main === null) throw new Error("no host");
        let host: HTMLElement = main;
        if (layout === "shadow") {
          // A web component: the widget inside its shadow root, a footer after it.
          const element = document.createElement("div");
          main.append(element);
          const root = element.attachShadow({ mode: "open" });
          root.innerHTML = "<style>iframe{display:block;width:100%;border:0}</style><div></div>";
          host = root.querySelector("div") as HTMLElement;
          const after = document.createElement("div");
          after.style.height = `${String(below)}px`;
          main.append(after);
        }
        if (layout === "bar") {
          const nav = document.createElement("nav");
          nav.id = "bar";
          const full = "position:fixed;left:0;right:0;bottom:0;height:64px;background:#333";
          nav.style.cssText = {
            fixed: full,
            inert: `${full};pointer-events:none`,
            over: "position:fixed;left:0;right:0;bottom:30px;height:40px;background:#333",
            floating:
              "position:fixed;left:16px;right:16px;bottom:16px;height:56px;border-radius:16px;background:#333",
            fab: "position:fixed;right:16px;bottom:16px;width:56px;height:56px;border-radius:50%;background:#333",
            shadow: "position:fixed;left:0;right:0;bottom:0;height:120px;background:#333",
            late: "position:fixed;left:0;right:0;bottom:0;height:100px;background:#333",
          }[bar as string] as string;
          if (bar === "shadow") {
            // A consent manager's web component: the fixed banner in its shadow root.
            const element = document.createElement("div");
            element.id = "barhost";
            element.attachShadow({ mode: "open" }).append(nav);
            document.body.append(element);
          } else if (bar === "late") {
            // Shown once the page has settled, as a late consent banner is.
            (window as unknown as { showBar: () => void }).showBar = () =>
              document.body.append(nav);
          } else document.body.append(nav);
        }
        window.createXochiWidget(host, {
          origin,
          provider: null,
          walletUi: "host",
          onConnectRequest: () => undefined,
          params: { theme: "dim" },
          viewport: viewport
            ? { header: document.querySelector("header") ?? undefined, room }
            : undefined,
        });
      },
      {
        origin: frameOrigin,
        header: size.header,
        frame: size.frame,
        viewport: size.viewport,
        footer: "footer" in size ? size.footer : 0,
        layout: "layout" in size ? size.layout : "flow",
        below: "below" in size ? size.below : 0,
        bar: "bar" in size ? size.bar : "",
        room: "room" in size ? size.room : false,
      },
    );
    const iframe = page.locator("iframe");
    await iframe.waitFor({ state: "visible" });
    await expect.poll(() => frameHeight(page)).toBe(size.card);
    const frame = page.frames().find((f) => f.url().startsWith(frameOrigin));
    if (frame === undefined) throw new Error("no frame");
    return { page, frame };
  }

  const frameHeight = (page: Page) =>
    page.locator("iframe").evaluate((el) => Math.round(el.getBoundingClientRect().height));

  /** The picker's scroll box and its panel's content, inside the frame. */
  const picker = (frame: Frame) =>
    // The panel is the picker's scroller (the overlay never scrolls).
    frame.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>(".trust-picker");
      const panel = overlay?.querySelector<HTMLElement>(".trust-picker__panel");
      if (!overlay || !panel) return null;
      const last = Array.from(panel.children)
        .filter((child) => {
          const style = getComputedStyle(child);
          return style.position !== "absolute" && style.display !== "none";
        })
        .at(-1);
      return {
        clientHeight: panel.clientHeight,
        scrollHeight: panel.scrollHeight,
        scrollTop: panel.scrollTop + overlay.scrollTop,
        frameHeight: innerHeight,
        lastBottom: Math.ceil(last?.getBoundingClientRect().bottom ?? 0),
      };
    });

  /**
   * The error, when one shows: wholly inside the panel's visible box, not
   * under its pinned actions, and inside the host's viewport.
   */
  const errorInSight = async (page: Page, frame: Frame) => {
    const frameTop = await page.locator("iframe").evaluate((el) => el.getBoundingClientRect().top);
    const box = await frame.evaluate(() => {
      const error = document.querySelector<HTMLElement>(
        ".trust-picker .credential-proof-error, .trust-picker .credential-proof-refusal-box, .trust-picker [role='alert']",
      );
      const panel = document.querySelector<HTMLElement>(".trust-picker__panel");
      if (error === null || panel === null) return null;
      const e = error.getBoundingClientRect();
      const p = panel.getBoundingClientRect();
      // The topmost element at the error's centre is the error (or inside it).
      const hit = document.elementFromPoint(e.left + e.width / 2, e.top + e.height / 2);
      return {
        text: error.textContent ?? "",
        inPanel: e.top >= p.top - 0.5 && e.bottom <= p.bottom + 0.5,
        onTop: hit !== null && error.contains(hit),
        bottom: e.bottom,
        top: e.top,
      };
    });
    if (box === null) return null;
    const view = await page.evaluate(() => ({
      top: document.querySelector("header")?.getBoundingClientRect().bottom ?? 0,
      bottom: innerHeight,
    }));
    return {
      text: box.text,
      visible:
        box.inPanel &&
        box.onTop &&
        frameTop + box.bottom <= view.bottom + 0.5 &&
        frameTop + box.top >= view.top - 0.5,
    };
  };

  /**
   * The steps that show an error, and its words; at every other step none
   * shows. A step whose error is missing fails, not only one that is hidden.
   */
  const ERRORS: Partial<Record<Step, RegExp>> = {
    retry: /^Not enough ETH on Base Sepolia to pay the gas/,
    "renew-retry": /^Not enough ETH on Base Sepolia to pay the gas/,
    error: /^Not enough ETH on Base Sepolia to pay the gas/,
    refused: /^Daily limit reached on your network\. Try again tomorrow\./,
  };
  const expectError = async (page: Page, frame: Frame, step: Step, label: string) => {
    const error = await errorInSight(page, frame);
    const words = ERRORS[step];
    if (words === undefined) {
      expect.soft(error, `${label}: an error shows`).toBeNull();
      return;
    }
    expect.soft(error, `${label}: no error shows`).not.toBeNull();
    expect.soft(error?.text, `${label}: error words`).toMatch(words);
    expect.soft(error?.visible, `${label}: error out of sight`).toBe(true);
  };

  const settle = async (page: Page, frame: Frame) => {
    // Two frames for the report and the host's resize, then until steady.
    let last = -1;
    for (let i = 0; i < 20; i++) {
      await frame.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      const now = await frameHeight(page);
      if (now === last) return now;
      last = now;
    }
    return last;
  };

  it.each(SIZES)("keeps the whole flow visible in the frame at $name", async (size) => {
    const { page, frame } = await open(size);
    const step = async (next: Step | "closed") => {
      await frame.evaluate((s) => window.trustFrame.step(s as never), next);
      await settle(page, frame);
    };
    let tallest = 0;
    const check = async (label: string, step: Step) => {
      const height = await settle(page, frame);
      // The frame is held at the tallest step (never shrinks while open).
      expect.soft(height, `${label}: frame shrank between steps`).toBeGreaterThanOrEqual(tallest);
      tallest = Math.max(tallest, height);
      const box = await picker(frame);
      if (box === null) throw new Error(`${label}: no picker`);
      // No band (owner rule, review round 3 SHOULD 1): the panel is its
      // content's height at every step, and the action sits right under the
      // content above it, never at the foot of an empty stretch.
      const band = await frame.evaluate(() => {
        const panel = document.querySelector<HTMLElement>(".trust-picker__panel");
        if (panel === null) return null;
        const style = getComputedStyle(panel);
        const px = (value: string) => Number.parseFloat(value) || 0;
        const items = Array.from(panel.children).filter((child) => {
          const s = getComputedStyle(child);
          return s.display !== "none" && s.position !== "absolute" && s.position !== "fixed";
        }) as HTMLElement[];
        const content =
          px(style.paddingTop) +
          px(style.paddingBottom) +
          px(style.borderTopWidth) +
          px(style.borderBottomWidth) +
          px(style.rowGap) * Math.max(0, items.length - 1) +
          items.reduce(
            (sum, item) =>
              sum +
              item.getBoundingClientRect().height +
              px(getComputedStyle(item).marginTop) +
              px(getComputedStyle(item).marginBottom),
            0,
          );
        const action = panel.querySelector<HTMLElement>(
          ":scope > .trust-cta, :scope > .credential-proof-actions",
        );
        const above = action?.previousElementSibling ?? null;
        return {
          extra: panel.getBoundingClientRect().height - content,
          gap:
            action === null || above === null
              ? 0
              : action.getBoundingClientRect().top -
                above.getBoundingClientRect().bottom -
                px(style.rowGap),
        };
      });
      if (band === null) throw new Error(`${label}: no panel`);
      expect.soft(band.extra, `${label}: empty band in the panel`).toBeLessThanOrEqual(1);
      expect.soft(band.gap, `${label}: band above the action`).toBeLessThanOrEqual(1);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({
          path: join(SHOTS, `trust-${size.name}-${label}.png`),
          fullPage: true,
        });
      }
      // Owner rule (item 53): nothing scrolls inside the widget, at any step.
      expect
        .soft(box.scrollHeight, `${label}: picker scrolls inside the frame`)
        .toBeLessThanOrEqual(box.clientHeight);
      expect
        .soft(box.lastBottom, `${label}: content below the frame`)
        .toBeLessThanOrEqual(box.frameHeight);
      expect.soft(box.scrollTop, `${label}: picker scrolled`).toBe(0);
      expect.soft(height, `${label}: frame under the card`).toBeGreaterThanOrEqual(size.card);
      await expectError(page, frame, step, label);
      const choices = await frame.locator(".trust-confirm-choice").count();
      expect
        .soft(choices, `${label}: choice summary`)
        .toBe(step === "confirm" || step === "retry" || step === "sending" ? 1 : 0);
      if (size.desktop) {
        expect.soft(height, `${label}: frame grew on desktop`).toBe(size.card);
        // Nothing scrolls under the pinned block on desktop: no edge over empty panel.
        const edge = await frame.evaluate(() => {
          const foot = document.querySelector<HTMLElement>(
            ".trust-picker__panel > .trust-cta, .trust-picker__panel > .credential-proof-actions",
          );
          return foot === null ? "none" : getComputedStyle(foot).boxShadow;
        });
        expect.soft(edge, `${label}: edge over empty panel`).toBe("none");
        const host = await page.evaluate(() => ({
          scroll: document.scrollingElement?.scrollHeight ?? 0,
          view: innerHeight,
        }));
        expect.soft(host.scroll, `${label}: host page scrolls`).toBeLessThanOrEqual(host.view);
      }
      return height;
    };

    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `trust-${size.name}-0-row.png`), fullPage: true });
    }
    for (const [index, next] of STEPS.entries()) {
      await step(next);
      await check(`${String(index + 1)}-${next}`, next);
      if (next === "world-qr") {
        // A network switch remounts the picker (review NIT 9): the frame
        // keeps its held height, never dropping to 0 in between.
        await frame.evaluate(() => window.trustFrame.remount());
        await check(`${String(index + 1)}-${next}-remount`, next);
        const extents = await frame.evaluate(() => window.trustFrame.extents);
        expect
          .soft(Math.min(...extents), `${next}: the held extent dropped on a remount`)
          .toBeGreaterThan(0);
      }
      if (next === "choose" || next === "confirm") {
        // What it reveals, opened: an (i)'s note over the page, never a
        // disclosure that grows the panel.
        const info = frame.locator(".trust-picker .cd-info").last();
        await info.click();
        expect(await info.getAttribute("aria-expanded")).toBe("true");
        await check(`${String(index + 1)}-${next}-open`, next);
        await info.click();
      }
    }
    await step("closed");
    expect(await frameHeight(page)).toBe(size.card);
    // Closed mid-flow, the row says where the flow is.
    for (const [next, word] of [
      ["row-proving", "Proving..."],
      ["row-confirm", "Send proof"],
    ] as const) {
      await step(next as never);
      expect(await frame.locator(".trust-row__word").textContent()).toBe(word);
      if (SHOTS)
        await page.screenshot({
          path: join(SHOTS, `trust-${size.name}-${next}.png`),
          fullPage: true,
        });
    }
    await page.close();
  });

  it.each([SIZES[0], SIZES[2]])(
    "holds the action in place through Prove, proving, confirm and sending at $name",
    async (size) => {
      const { page, frame } = await open(size);
      const layout = async (next: Step) => {
        await frame.evaluate((s) => window.trustFrame.step(s as never), next);
        await settle(page, frame);
        return frame.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(".trust-picker__panel");
          const block = document.querySelector<HTMLElement>(
            ".trust-picker__panel > .trust-cta, .trust-picker__panel > .credential-proof-actions",
          );
          const foot = document.querySelector<HTMLElement>(".trust-picker__panel .trust-foot");
          if (!panel || !block) throw new Error("picker not rendered");
          const overlay = getComputedStyle(document.querySelector(".trust-picker")!);
          return {
            foot: foot?.getBoundingClientRect().height ?? null,
            actionTop: Math.round(block.getBoundingClientRect().top),
            // The action block reaches the panel's bottom edge (through its foot padding).
            gap:
              panel.getBoundingClientRect().bottom -
              Number.parseFloat(getComputedStyle(panel).borderBottomWidth) -
              block.getBoundingClientRect().bottom,
            focused: document.activeElement?.className ?? null,
            ground: overlay.backgroundColor,
            proofChoice: document.querySelector(".trust-prove") !== null,
          };
        });
      };
      const choose = await layout("choose");
      const proving = await layout("proving");
      const confirm = await layout("confirm");
      const sending = await layout("sending");
      // The status takes the footnote's line under Prove: same height, Prove still.
      expect(proving.foot).toBe(choose.foot);
      expect(proving.actionTop).toBe(choose.actionTop);
      // Prove and Send proof both sit at the panel's foot.
      expect(Math.abs(choose.gap)).toBeLessThanOrEqual(1);
      expect(Math.abs(confirm.gap)).toBeLessThanOrEqual(1);
      // Sending keeps the confirm layout (no flip back to the proof choice).
      expect(sending.proofChoice).toBe(false);
      expect(sending.actionTop).toBe(confirm.actionTop);
      // Confirm hands focus to its action, without scrolling.
      expect(confirm.focused).toContain("credential-proof-send");
      expect(await page.evaluate(() => scrollY)).toBe(0);
      // An opaque ground: nothing of the swap card shows through.
      expect(choose.ground).toMatch(/^rgb\(/);
      await page.close();
    },
  );

  it("places the shared tip inside the panel, under its row", async () => {
    const size = SIZES[1];
    const { page, frame } = await open(size);
    await frame.evaluate(() => window.trustFrame.step("choose"));
    await settle(page, frame);
    const row = frame.locator('.trust-provider[data-provider="1"] .trust-provider__row');
    await row.hover();
    const tip = frame.locator(".credential-tip");
    await tip.waitFor({ state: "visible" });
    const [tipBox, panelBox, rowBox] = await Promise.all([
      tip.boundingBox(),
      frame.locator(".trust-picker__panel").boundingBox(),
      row.boundingBox(),
    ]);
    if (!tipBox || !panelBox || !rowBox) throw new Error("no boxes");
    // Where SharedTip's clamp puts it in the panel's own box: centred on its
    // row, kept 6 px inside the panel. Measured from the overlay instead,
    // it lands 180 px to the right here (the panel's inset in an 800 px frame).
    // The case the fix is for: the panel well inside a wider frame (the
    // host's 800 px column), so measuring from the overlay would show.
    const frameBox = await page.locator("iframe").boundingBox();
    expect(panelBox.x - (frameBox?.x ?? 0)).toBeGreaterThan(150);
    const gap = 6;
    const expected = Math.max(
      panelBox.x + gap,
      Math.min(
        panelBox.x + panelBox.width - gap - tipBox.width,
        rowBox.x + rowBox.width / 2 - tipBox.width / 2,
      ),
    );
    expect(Math.abs(tipBox.x - expected)).toBeLessThanOrEqual(1.5);
    await page.close();
  });

  it("keeps the action and a focused control in sight on a short phone (390x550)", async () => {
    const { page, frame } = await open(SHORT);
    /** The foot (Prove or Send proof) and the panel, in the host's viewport. */
    const inSight = async (label: string) => {
      await settle(page, frame);
      const frameTop = await page
        .locator("iframe")
        .evaluate((el) => el.getBoundingClientRect().top);
      const box = await frame.evaluate(() => {
        const panel = document.querySelector<HTMLElement>(".trust-picker__panel");
        const foot = panel?.querySelector<HTMLElement>(
          ":scope > .trust-cta, :scope > .credential-proof-actions",
        );
        if (!panel || !foot) throw new Error("picker not rendered");
        const action = foot.querySelector<HTMLElement>("button");
        if (action === null) throw new Error("no action in the pinned block");
        const p = panel.getBoundingClientRect();
        // Just above the panel's bottom border: the pinned block, never content
        // scrolled into the panel's foot padding under it.
        const below = document.elementFromPoint(p.left + p.width / 2, p.bottom - 4);
        return {
          actionTop: action.getBoundingClientRect().top,
          actionBottom: action.getBoundingClientRect().bottom,
          panelTop: p.top,
          overflows: panel.scrollHeight > panel.clientHeight + 0.5,
          shadow: getComputedStyle(foot).boxShadow,
          footCoversBottom: below !== null && foot.contains(below),
        };
      });
      const view = await page.evaluate(() => ({
        top: document.querySelector("header")?.getBoundingClientRect().bottom ?? 0,
        bottom: innerHeight,
      }));
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `trust-390x550-${label}.png`) });
      expect.soft(box.footCoversBottom, `${label}: content under the pinned block`).toBe(true);
      // The pinned block's edge: only while content scrolls under it.
      expect.soft(box.shadow !== "none", `${label}: edge`).toBe(box.overflows);
      expect
        .soft(frameTop + box.actionBottom, `${label}: action below the fold`)
        .toBeLessThanOrEqual(view.bottom + 0.5);
      expect
        .soft(frameTop + box.actionTop, `${label}: action under the header`)
        .toBeGreaterThanOrEqual(view.top - 0.5);
      expect
        .soft(frameTop + box.panelTop, `${label}: panel under the header`)
        .toBeGreaterThanOrEqual(view.top - 0.5);
    };
    // World ID's own steps have no pinned action (Continue and Cancel are its body's).
    for (const next of STEPS.filter((step) => !step.startsWith("world-"))) {
      await frame.evaluate((s) => window.trustFrame.step(s as never), next);
      await inSight(next);
      await expectError(page, frame, next, next);
      // The host reports the viewport: the frame stays the card, the panel scrolls.
      expect.soft(await frameHeight(page), `${next}: frame grew`).toBe(SHORT.card);
    }
    // Back to choose: focus World ID's Connect, above the pinned action.
    await frame.evaluate(() => window.trustFrame.step("closed"));
    await frame.evaluate(() => window.trustFrame.step("choose"));
    await settle(page, frame);
    const toggle = frame.locator(".trust-world__connect");
    await toggle.focus();
    const seen = await frame.evaluate(() => {
      const el = document.querySelector<HTMLElement>(".trust-world__connect");
      const foot = document.querySelector<HTMLElement>(".trust-picker__panel > .trust-cta");
      const panel = document.querySelector<HTMLElement>(".trust-picker__panel");
      if (!el || !foot || !panel) throw new Error("picker not rendered");
      return {
        bottom: el.getBoundingClientRect().bottom,
        top: el.getBoundingClientRect().top,
        footTop: foot.getBoundingClientRect().top,
        panelTop: panel.getBoundingClientRect().top,
      };
    });
    expect(seen.bottom).toBeLessThanOrEqual(seen.footTop + 0.5);
    expect(seen.top).toBeGreaterThanOrEqual(seen.panelTop - 0.5);
    await page.close();
  });

  it.each(ROOMY)(
    "grows the frame into the visible room under it, never past the fold ($name)",
    async (size) => {
      const { page, frame } = await open(size);
      const viewBottom = await page.evaluate(() => innerHeight);
      const frameBottom = () =>
        page.locator("iframe").evaluate((el) => el.getBoundingClientRect().bottom);
      let grew = false;
      for (const next of STEPS) {
        await frame.evaluate((s) => window.trustFrame.step(s as never), next);
        await settle(page, frame);
        const box = await picker(frame);
        if (box === null) throw new Error("picker not rendered");
        const bottom = await frameBottom();
        grew ||= (await frameHeight(page)) > size.card;
        // Into the space the host shows below the card, and no further.
        expect.soft(bottom, `${next}: frame past the fold`).toBeLessThanOrEqual(viewBottom + 0.5);
        // The panel scrolls only once the frame already reaches the fold.
        if (box.scrollHeight > box.clientHeight + 0.5)
          expect
            .soft(bottom, `${next}: scrolls with room left`)
            .toBeGreaterThanOrEqual(viewBottom - 1);
      }
      expect(grew, "no step grew the frame").toBe(true);
      // Closed: back to the card.
      await frame.evaluate(() => window.trustFrame.step("closed"));
      await expect.poll(() => frameHeight(page), { timeout: 5_000 }).toBe(size.card);
      await page.close();
    },
  );

  it.each(HOSTS)(
    "keeps the host page put and the frame above its bars, never chasing its scroll ($name)",
    async (size) => {
      const { page, frame } = await open(size);
      const pageHeight = () => page.evaluate(() => document.documentElement.scrollHeight);
      const frameBottom = () =>
        page.locator("iframe").evaluate((el) => el.getBoundingClientRect().bottom);
      if ("bar" in size && size.bar === "late") {
        await page.evaluate(() => (window as unknown as { showBar: () => void }).showBar());
        await settle(page, frame);
      }
      // The frame's lowest allowed edge: the fold, or the bar's top.
      const floor = await page.evaluate(
        () =>
          (
            document.getElementById("bar") ??
            document.getElementById("barhost")?.shadowRoot?.getElementById("bar")
          )?.getBoundingClientRect().top ?? innerHeight,
      );
      const view = await page.evaluate(() => innerHeight);
      const before = await pageHeight();
      expect(before).toBe(view);
      let grew = false;
      let lowest = 0;
      for (const next of STEPS) {
        await frame.evaluate((s) => window.trustFrame.step(s as never), next);
        await settle(page, frame);
        grew ||= (await frameHeight(page)) > size.card;
        lowest = Math.max(lowest, await frameBottom());
        // The page's own content stays on screen: it never becomes scrollable.
        expect.soft(await pageHeight(), `${next}: page height`).toBe(before);
      }
      if (!size.room || "still" in size) {
        // No opt-in, or a bar already over the frame: no room, so the frame
        // stays the card, exactly as before.
        expect(grew, "the frame grew without room").toBe(false);
      } else if ("miss" in size) {
        // Documented: detection cannot see this bar, so room may run under
        // it. The compact picker needs little room: it may stop short of the
        // bar, and it never pushes the page (checked above).
        expect(lowest, "frame below the fold").toBeLessThanOrEqual(view + 0.5);
      } else {
        expect(grew, "no step grew the frame").toBe(true);
        expect(lowest, "frame under the bar").toBeLessThanOrEqual(floor + 0.5);
      }
      // Scrolling the host (by wheel, as a user would) never grows the frame.
      const opened = await frameHeight(page);
      for (let i = 0; i < 4; i++) {
        await page.mouse.move(size.width / 2, 30);
        await page.mouse.wheel(0, 120);
        await settle(page, frame);
        expect.soft(await frameHeight(page), `scroll ${String(i)}: frame grew`).toBe(opened);
        expect.soft(await pageHeight(), `scroll ${String(i)}: page height`).toBe(before);
      }
      await frame.evaluate(() => window.trustFrame.step("closed"));
      await expect.poll(() => frameHeight(page), { timeout: 5_000 }).toBe(size.card);
      expect(await pageHeight()).toBe(before);
      await page.close();
    },
  );

  it("measures the room again when the host's own layout changes (390x720)", async () => {
    const size = HOSTS[1];
    const { page, frame } = await open(size);
    const pageHeight = () => page.evaluate(() => document.documentElement.scrollHeight);
    const before = await pageHeight();
    // The host adds a banner under the widget after the frame reported its room.
    await page.evaluate(() => {
      const banner = document.createElement("aside");
      banner.style.height = "120px";
      document.getElementById("host")?.after(banner);
    });
    await settle(page, frame);
    expect(await pageHeight()).toBe(before);
    for (const next of STEPS) {
      await frame.evaluate((s) => window.trustFrame.step(s as never), next);
      await settle(page, frame);
      expect.soft(await pageHeight(), `${next}: page height`).toBe(before);
    }
    await page.close();
  });

  it("keeps focus in the picker while a renewal sends", async () => {
    const { page, frame } = await open(SIZES[1]);
    await frame.evaluate(() => window.trustFrame.step("saved"));
    await settle(page, frame);
    await frame.locator(".trust-cta .trust-button").focus();
    await frame.evaluate(() => window.trustFrame.step("renewing" as never));
    await settle(page, frame);
    // The renewal's confirm step holds through sending: focus stays on its Send proof.
    expect(await frame.evaluate(() => document.activeElement?.className ?? "body")).toMatch(
      /credential-proof-send/,
    );
    await page.close();
  });

  it("lets Tab reach a refusal's Details, and Enter open it", async () => {
    const { page, frame } = await open(SIZES[1]);
    await frame.evaluate(() => window.trustFrame.step("refused"));
    await settle(page, frame);
    // Prove waits (disabled): after World ID's Connect, Details is the last stop.
    await frame.locator(".trust-world__connect").focus();
    await page.keyboard.press("Tab");
    const focused = await frame.evaluate(() => {
      const active = document.activeElement;
      return active?.tagName === "SUMMARY" && active.closest(".credential-proof-detail") !== null;
    });
    expect(focused).toBe(true);
    await page.keyboard.press("Enter");
    expect(await frame.locator(".credential-proof-detail").getAttribute("open")).not.toBeNull();
    await expect
      .poll(() => frame.locator(".credential-proof-detail").textContent())
      .toContain("RATE_LIMITED_IP_DAILY_NEW_HOLDER");
    // And on: Tab wraps to Back, the first stop.
    await page.keyboard.press("Tab");
    expect(await frame.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
      "Back",
    );
    await page.close();
  });

  it("keeps focus in the picker while it signs, proves and sends", async () => {
    const { page, frame } = await open(SIZES[1]);
    await frame.evaluate(() => window.trustFrame.step("choose"));
    await settle(page, frame);
    // Prove is focused, then disabled under focus as the flow starts.
    await frame.locator(".trust-cta .trust-button").focus();
    for (const next of ["signing", "proving", "sending"] as const) {
      await frame.evaluate((s) => window.trustFrame.step(s as never), next);
      await settle(page, frame);
      // On the step's status line under the action, or on Send proof (aria-disabled) while sending.
      expect(await frame.evaluate(() => document.activeElement?.className ?? "body")).toMatch(
        /trust-foot--status|credential-proof-send/,
      );
    }
    await page.close();
  });

  it("fits the card on desktop with a fourth live provider", async () => {
    const [base, sepolia] = SETTINGS.chains;
    // Provider 4, World ID's on staging, as a fourth live screening provider
    // instead (no World ID on this chain).
    const names = { ...STAGING_NAMES, "4": { catalog: "privado-id", testSigner: true } };
    const four = {
      ...SETTINGS,
      chains: [
        {
          ...base,
          worldId: undefined,
          deployment: {
            ...DEPLOYMENT,
            providers: [
              ...DEPLOYMENT.providers,
              { ...DEPLOYMENT.providers[0], id: 4, credentialSigner: `0x${"44".repeat(20)}` },
            ],
            providerConfig: { ...DEPLOYMENT.providerConfig, providerIds: [1, 2, 3, 4] },
          },
        },
        sepolia,
      ],
      providerNames: { "84532": names, "11155111": STAGING_NAMES },
    };
    const { page, frame } = await open(SIZES[0], four);
    for (const next of STEPS) {
      await frame.evaluate((s) => window.trustFrame.step(s as never), next);
      expect.soft(await settle(page, frame), `${next}: frame grew`).toBe(SIZES[0].card);
      const box = await picker(frame);
      expect.soft(box?.scrollHeight, `${next}: panel scrolls`).toBe(box?.clientHeight);
    }
    await frame.evaluate(() => window.trustFrame.step("choose"));
    expect(await frame.locator(".trust-provider").count()).toBe(4);
    await page.close();
  });
});
