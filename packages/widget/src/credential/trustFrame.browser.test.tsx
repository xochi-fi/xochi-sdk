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

const SETTINGS = {
  live: true,
  chainId: 84532,
  rpcUrl: "https://sepolia.base.org",
  issuerUrl: "https://issuer.example.test/",
  deployment: DEPLOYMENT,
  proofTypes: [4, 9],
  jurisdictionIds: [0, 1],
  providerNames: {
    "84532": {
      "1": { catalog: "human-passport", testSigner: true },
      "2": { catalog: "zkpassport", testSigner: true },
      "3": { catalog: "world-id", testSigner: true },
    },
  },
};

/**
 * The xochi host's /trade layout at each size, as measured on staging
 * (2026-12-11): the header's height, the frame's width and the trade card's
 * reported height.
 */
const SIZES = [
  { name: "1280x720", width: 1280, height: 720, header: 68, frame: 800, card: 615, desktop: true },
  { name: "1440x900", width: 1440, height: 900, header: 68, frame: 800, card: 615, desktop: true },
  { name: "390x844", width: 390, height: 844, header: 52, frame: 390, card: 623, desktop: false },
] as const;

type Step = "choose" | "signing" | "proving" | "confirm" | "retry" | "sending" | "error" | "saved";
const STEPS: readonly Step[] = [
  "choose",
  "signing",
  "proving",
  "confirm",
  "retry",
  "sending",
  "error",
  "saved",
];

describe.skipIf(!available)("Trust picker in a host frame", () => {
  let browser: Browser;
  let frameOrigin = "";
  let hostOrigin = "";
  const servers: Server[] = [];
  const css = stylesheet(resolve(SRC, "index.css"));
  let card = 615;

  beforeAll(async () => {
    browser = await chromium.launch();
    const files = await bundle();
    const frame = await serve(
      () =>
        `<!doctype html><html data-look="candidate-d"><head><meta charset="utf-8">` +
        `<style>${css}</style></head><body style="margin:0"><div id="root"></div>` +
        `<script>window.trustFrameConfig=${JSON.stringify({
          hostOrigin,
          settings: SETTINGS,
          cardHeight: card,
        })}</script><script type="module" src="/frame.js"></script></body></html>`,
      files,
    );
    frameOrigin = frame.origin;
    const host = await serve(
      () =>
        `<!doctype html><html><head><meta charset="utf-8"><style>` +
        `body{margin:0;font-family:sans-serif}header{position:sticky;top:0;height:var(--h)}` +
        `#host{max-width:var(--w);margin:0 auto}</style></head><body>` +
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

  async function open(size: (typeof SIZES)[number]): Promise<{ page: Page; frame: Frame }> {
    card = size.card;
    const page = await browser.newPage({
      viewport: { width: size.width, height: size.height },
      reducedMotion: "reduce",
    });
    await page.goto(hostOrigin);
    await page.evaluate(
      ({ origin, header, frame }) => {
        document.documentElement.style.setProperty("--h", `${String(header)}px`);
        document.documentElement.style.setProperty("--w", `${String(frame)}px`);
        const host = document.getElementById("host");
        if (host === null) throw new Error("no host");
        window.createXochiWidget(host, {
          origin,
          provider: null,
          walletUi: "host",
          onConnectRequest: () => undefined,
          params: { theme: "dim" },
        });
      },
      { origin: frameOrigin, header: size.header, frame: size.frame },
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
        clientHeight: overlay.clientHeight,
        scrollHeight: overlay.scrollHeight,
        scrollTop: overlay.scrollTop,
        frameHeight: innerHeight,
        lastBottom: Math.ceil(last?.getBoundingClientRect().bottom ?? 0),
      };
    });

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
    const check = async (label: string) => {
      const height = await settle(page, frame);
      const box = await picker(frame);
      if (box === null) throw new Error(`${label}: no picker`);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({
          path: join(SHOTS, `trust-${size.name}-${label}.png`),
          fullPage: true,
        });
      }
      expect
        .soft(box.scrollHeight, `${label}: picker scrolls inside the frame`)
        .toBe(box.clientHeight);
      expect
        .soft(box.lastBottom, `${label}: content below the frame`)
        .toBeLessThanOrEqual(box.frameHeight);
      expect.soft(box.scrollTop, `${label}: picker scrolled`).toBe(0);
      expect.soft(height, `${label}: frame under the card`).toBeGreaterThanOrEqual(size.card);
      if (size.desktop) {
        expect.soft(height, `${label}: frame grew on desktop`).toBe(size.card);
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
      await check(`${String(index + 1)}-${next}`);
      if (next === "choose" || next === "confirm") {
        // The flow's own disclosure, opened: the longest form of the step.
        const toggle = frame.locator(
          next === "choose" ? ".trust-record__toggle" : ".credential-proof-details summary",
        );
        await toggle.first().click();
        await check(`${String(index + 1)}-${next}-open`);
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
    "holds the strip and the action in place through Prove and confirm at $name",
    async (size) => {
      const { page, frame } = await open(size);
      const layout = async (next: Step) => {
        await frame.evaluate((s) => window.trustFrame.step(s as never), next);
        await settle(page, frame);
        return frame.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(".trust-picker__panel");
          const strip = document.querySelector<HTMLElement>(".trust-strip");
          const block = document.querySelector<HTMLElement>(
            ".trust-picker__panel > .trust-cta, .trust-picker__panel > .credential-proof-notice",
          );
          if (!panel || !strip || !block) throw new Error("picker not rendered");
          const overlay = getComputedStyle(document.querySelector(".trust-picker")!);
          return {
            strip: strip.getBoundingClientRect().height,
            // The action block's foot against the panel's content edge.
            gap:
              panel.getBoundingClientRect().bottom -
              Number.parseFloat(getComputedStyle(panel).paddingBottom) -
              block.getBoundingClientRect().bottom,
            focused: document.activeElement?.className ?? null,
            ground: overlay.backgroundColor,
          };
        });
      };
      const choose = await layout("choose");
      const proving = await layout("proving");
      const confirm = await layout("confirm");
      // The strip keeps its height as "Prove: ..." gives way to the busy line.
      expect(proving.strip).toBe(choose.strip);
      // Prove and Send proof both sit at the panel's foot.
      expect(Math.abs(choose.gap)).toBeLessThanOrEqual(1);
      expect(Math.abs(confirm.gap)).toBeLessThanOrEqual(1);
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
    expect(tipBox.x).toBeGreaterThanOrEqual(panelBox.x);
    expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width + 0.5);
    // Over its provider: the tip spans the provider's own column.
    expect(tipBox.x).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    expect(tipBox.x + tipBox.width).toBeGreaterThanOrEqual(rowBox.x);
    await page.close();
  });
});
