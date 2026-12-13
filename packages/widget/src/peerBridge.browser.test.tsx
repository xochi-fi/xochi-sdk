/**
 * Buy in a cross-origin frame, in Playwright's Chromium, at 390x844 and
 * 1366x768, against a mock Peer extension: a `window.peer` injected into the
 * HOST page only (late, after load, with `peer#initialized`), as the real
 * extension reaches the top frame and not a cross-origin one.
 *
 *   - A first-party host lending it (`createXochiWidget({ peerExtension:
 *     createPeerExtensionSdk() })`): Buy reads readiness, connects and captures
 *     through the host's extension and completes in the frame. No handoff link.
 *   - A host that does not lend it: the frame's own extension is missing, and
 *     Buy offers only "Open Buy", which opens the widget origin in a new tab
 *     with no opener.
 *
 * Both servers are on loopback, on two ports: two origins. Shipped stylesheet;
 * the buyer port (`src/test/buyerPort.ts`) stands in for Peer's API and chain.
 *
 * With `PEER_EXTENSION_DIR=<unpacked PeerAuth extension>` (Chrome Web Store id
 * ijpgccednehjpeclfcllnjjcmiohdjih, `PEER_EXTENSION_CHROME_URL` in @zkp2p/sdk),
 * one more check runs against the REAL extension: the host page on
 * http://localhost (where it injects `window.peer`), the frame on 127.0.0.1
 * (where it does not, as on any https frame: `all_frames: false`). From inside
 * the frame, with no user gesture anywhere, the bridged `requestConnection`
 * opens the extension's approval window and, once approved, `authenticate`
 * opens its capture tab on the payment app (Wise). Not in CI: it needs the
 * extension's files. Run it headed (`PEER_EXTENSION_HEADED=1`, the window is
 * placed off-screen): headless, the extension opens its approval but not its
 * capture tab, whatever the gesture. Verified 2026-12-14 with PeerAuth 0.7.14.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import type { RollupOutput } from "rollup";
import { build } from "vite";
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from "playwright";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the Peer bridge suite");
}

function stylesheet(file: string): string {
  return readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_, path: string) =>
    stylesheet(resolve(dirname(file), path)),
  );
}

const SIZES = [
  { width: 390, height: 844 },
  { width: 1366, height: 768 },
] as const;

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
    esbuild: { jsx: "automatic" },
    build: {
      write: false,
      minify: false,
      target: "es2022",
      rollupOptions: {
        input: {
          frame: resolve(SRC, "test/peerBridgeFrame.tsx"),
          host: resolve(SRC, "test/peerBridgeHost.ts"),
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

/** The mock extension: in the host page only, injected late as the real one is. */
function mockPeer(hostOrigin: string) {
  if (location.origin !== hostOrigin) return;
  const callbacks = new Set<(message: unknown) => void>();
  let connected = false;
  const record = { authenticated: [] as unknown[], connects: 0 };
  Object.assign(window, {
    peerMock: {
      record,
      deliver: (message: unknown) => {
        for (const callback of callbacks) callback(message);
      },
    },
  });
  setTimeout(() => {
    Object.assign(window, {
      peer: {
        checkConnectionStatus: async () => (connected ? "connected" : "disconnected"),
        requestConnection: async () => {
          record.connects++;
          connected = true;
          return true;
        },
        getVersion: async () => "0.7.6",
        authenticate: (params: unknown) => record.authenticated.push(params),
        onMetadataMessage: (callback: (message: unknown) => void) => {
          callbacks.add(callback);
          return () => callbacks.delete(callback);
        },
      },
    });
    window.dispatchEvent(new Event("peer#initialized"));
  }, 300);
}

describe.skipIf(!available)("Peer extension bridge in Chromium", () => {
  let browser: Browser;
  let frameOrigin = "";
  let hostOrigin = "";
  const servers: Server[] = [];
  const css =
    readFileSync(
      createRequire(import.meta.url).resolve("@rainbow-me/rainbowkit/styles.css"),
      "utf8",
    ) + stylesheet(resolve(SRC, "index.css"));
  /** The host origin the frame trusts as first party, per test. */
  let firstParty = "";

  async function serve(respond: (path: string) => [string, string | Buffer]) {
    const server = createServer((req, res) => {
      const [type, body] = respond(new URL(req.url ?? "/", "http://localhost").pathname);
      res.writeHead(200, { "content-type": type });
      res.end(body);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    servers.push(server);
    return `http://localhost:${String(port)}`;
  }

  beforeAll(async () => {
    browser = await chromium.launch();
    const files = await bundle();
    const script = (path: string): [string, string] | null => {
      const code = files.get(path);
      return code === undefined ? null : ["text/javascript", code];
    };
    frameOrigin = await serve((path) => {
      if (path.startsWith("/assets/fonts/"))
        return ["font/woff2", readFileSync(resolve(SRC, path.slice(1)))];
      return (
        script(path) ?? [
          "text/html",
          `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>` +
            `<body><div id="root"></div><script>window.firstParty=${JSON.stringify(firstParty)}</script>` +
            `<script type="module" src="/frame.js"></script></body></html>`,
        ]
      );
    });
    hostOrigin = await serve(
      (path) =>
        script(path) ?? [
          "text/html",
          `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" ` +
            `content="width=device-width"><style>body{margin:0}#host{display:flex;` +
            `justify-content:center}#host iframe{height:760px}</style></head><body>` +
            `<div id="host"></div><script type="module" src="/host.js"></script></body></html>`,
        ],
    );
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

  async function open(
    size: (typeof SIZES)[number],
    bridge: boolean,
  ): Promise<{ context: BrowserContext; page: Page; frame: Frame }> {
    firstParty = hostOrigin;
    const context = await browser.newContext({ viewport: size });
    await context.addInitScript(mockPeer, hostOrigin);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `${hostOrigin}/?frame=${encodeURIComponent(frameOrigin)}${bridge ? "&bridge=1" : ""}`,
    );
    const handle = await page.waitForSelector("iframe");
    const frame = (await handle.contentFrame())!;
    await frame.getByRole("button", { name: "Get quote" }).waitFor();
    expect(errors).toEqual([]);
    return { context, page, frame };
  }

  async function confirm(frame: Frame): Promise<void> {
    await frame.getByRole("button", { name: "Get quote" }).click();
    await frame.getByText("You pay").waitFor();
    const accept = frame.getByRole("checkbox");
    if (!(await accept.isChecked())) await accept.check();
    await frame.getByRole("button", { name: "Confirm purchase" }).click();
  }

  /** Nothing in the frame is wider than the frame, and the frame fits the viewport. */
  async function fits(page: Page, frame: Frame, width: number): Promise<void> {
    const box = (await (await page.$("iframe"))!.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const overflow = await frame.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  }

  const EXTENSION = process.env.PEER_EXTENSION_DIR;
  it.skipIf(!EXTENSION)(
    "the real Peer extension opens its windows from bridged calls with no user gesture",
    async () => {
      firstParty = hostOrigin;
      // Not matched by the extension's localhost-only http pattern: no window.peer here.
      const frame127 = frameOrigin.replace("localhost", "127.0.0.1");
      const context = await chromium.launchPersistentContext(
        mkdtempSync(join(tmpdir(), "peer-ext-")),
        {
          channel: "chromium",
          // PEER_EXTENSION_HEADED=1: a real window (placed off-screen), as a user has.
          headless: process.env.PEER_EXTENSION_HEADED !== "1",
          // No viewport emulation: the extension sizes its popup from the real window.
          viewport: null,
          args: [
            `--disable-extensions-except=${EXTENSION!}`,
            `--load-extension=${EXTENSION!}`,
            // Headless only: the extension places its popup beside the last
            // focused window, and fails at headless's default placement.
            process.env.PEER_EXTENSION_HEADED === "1"
              ? "--window-position=-3000,-3000"
              : "--window-position=0,0",
          ],
        },
      );
      try {
        const page = await context.newPage();
        await page.goto(`${hostOrigin}/?frame=${encodeURIComponent(frame127)}&bridge=1`);
        const frame = (await (await page.waitForSelector("iframe")).contentFrame())!;
        await frame.getByRole("button", { name: "Get quote" }).waitFor();
        await page.waitForFunction(() => "peer" in window);
        expect(await frame.evaluate(() => "peer" in window)).toBe(false);
        expect(await frame.evaluate(() => window.hostPeer() !== null)).toBe(true);
        expect(await frame.evaluate(() => window.hostPeer()!.getState())).toBe("needs_connection");
        expect(await frame.evaluate(() => window.hostPeer()!.getVersion())).toMatch(/^\d+\.\d+/);

        // No click anywhere: the frame asks, the host relays from a message handler.
        const approval = context.waitForEvent("page");
        void frame.evaluate(() => {
          void window
            .hostPeer()!
            .requestConnection()
            .catch(() => {});
        });
        const approvalPage = await approval;
        await approvalPage.waitForLoadState("domcontentloaded");
        expect(approvalPage.url()).toMatch(/^chrome-extension:\/\/[a-z]+\/approval\.html/);
        const SHOTS = process.env.PEER_EXTENSION_SHOTS;
        if (SHOTS) await approvalPage.screenshot({ path: join(SHOTS, "approval.png") });
        await approvalPage
          .getByRole("button", { name: /approve|connect|allow/i })
          .first()
          .click();
        await frame.waitForFunction(
          () =>
            window
              .hostPeer()!
              .getState()
              .then((state) => state === "ready"),
          undefined,
          { polling: 500, timeout: 30_000 },
        );

        await page.evaluate(() => {
          const log: unknown[] = [];
          Object.assign(window, { peerLog: log });
          window.addEventListener("message", (event) => {
            const data = event.data as { type?: string };
            if (
              event.source === window &&
              typeof data?.type === "string" &&
              !data.type.startsWith("xochi:")
            )
              log.push(data);
          });
        });
        const captureWindow = context.waitForEvent("page");
        await frame.evaluate(() =>
          window.hostPeer()!.authenticate({
            platform: "wise",
            actionType: "transfer_wise",
            captureMode: "buyerTee",
            attestationServiceUrl: "https://attestation-service.zkp2p.xyz",
            callerAddress: "0x1111111111111111111111111111111111111111",
          }),
        );
        const capture = await captureWindow.catch(async (error: unknown) => {
          console.log(
            "[peer-ext] host saw:",
            JSON.stringify(
              await page.evaluate(() => (window as unknown as { peerLog: unknown }).peerLog),
            ).slice(0, 2000),
          );
          console.log(
            "[peer-ext] pages:",
            context.pages().map((p) => p.url()),
          );
          // The extension's own view of its tabs (evaluated in its service worker).
          const worker = context.serviceWorkers()[0];
          console.log(
            "[peer-ext] tabs:",
            await worker?.evaluate(
              "chrome.tabs.query({}).then((tabs) => tabs.map((t) => t.url ?? t.pendingUrl))",
            ),
          );
          throw error;
        });
        // The extension's own capture tab, on the payment app's site (Wise's template).
        await capture.waitForURL(/^https:\/\/wise\.com\//, { timeout: 30_000 });
        if (SHOTS) await capture.screenshot({ path: join(SHOTS, "capture.png") });
        console.log("[peer-ext] approval:", approvalPage.url(), "capture:", capture.url());
      } finally {
        await context.close();
      }
    },
    120_000,
  );

  for (const size of SIZES) {
    const label = `${String(size.width)}x${String(size.height)}`;

    it(`completes Buy in the frame through a first-party host's extension (${label})`, async () => {
      const { context, page, frame } = await open(size, true);
      try {
        await confirm(frame);
        // The mock answered through the host: not connected yet, so connect.
        await frame.getByRole("button", { name: "Connect Peer extension" }).click();
        await frame.getByRole("button", { name: "Connect Peer extension" }).waitFor({
          state: "detached",
        });
        expect(await frame.getByRole("link").count()).toBe(0);
        const accept = frame.getByRole("checkbox");
        if (!(await accept.isChecked())) await accept.check();
        await frame.getByRole("button", { name: "Confirm purchase" }).click();
        const capture = frame.getByRole("button", { name: "Capture payment in Peer" });
        await capture.waitFor();
        await fits(page, frame, size.width);
        await capture.click();
        await page.waitForFunction(
          () =>
            (window as unknown as { peerMock: { record: { authenticated: unknown[] } } }).peerMock
              .record.authenticated.length === 1,
        );
        const record = await page.evaluate(
          () => (window as unknown as { peerMock: { record: unknown } }).peerMock.record,
        );
        expect(record).toMatchObject({
          connects: 1,
          authenticated: [
            { platform: "wise", actionType: "transfer_wise", captureMode: "buyerTee" },
          ],
        });
        const message = await frame.evaluate(() => window.buy.goodCapture());
        await page.evaluate(
          (m) =>
            (window as unknown as { peerMock: { deliver(m: unknown): void } }).peerMock.deliver(m),
          message,
        );
        await frame.getByRole("button", { name: "Confirm payment" }).click();
        await frame.waitForFunction(() => window.buy.counts().fulfills === 1);
        expect(await frame.evaluate(() => window.buy.counts())).toEqual({
          signals: 1,
          fulfills: 1,
        });
        expect(await frame.getByRole("link", { name: "Open Buy" }).count()).toBe(0);
        await fits(page, frame, size.width);
      } finally {
        await context.close();
      }
    });

    it(`opens Buy in a new tab when the host lends no extension (${label})`, async () => {
      const { context, page, frame } = await open(size, false);
      try {
        await confirm(frame);
        const link = frame.getByRole("link", { name: "Open Buy" });
        await link.waitFor();
        expect(await link.getAttribute("target")).toBe("_blank");
        expect((await link.getAttribute("rel"))!.split(" ")).toContain("noopener");
        await fits(page, frame, size.width);
        const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
        await tab.waitForLoadState("domcontentloaded");
        const url = new URL(tab.url());
        expect(url.origin).toBe(frameOrigin);
        expect(url.pathname).toBe("/embed");
        expect(url.hash.startsWith("#peer-buy?")).toBe(true);
        expect(await tab.evaluate(() => window.opener)).toBeNull();
        // The host page stays where it was.
        expect(new URL(page.url()).origin).toBe(hostOrigin);
      } finally {
        await context.close();
      }
    });
  }
});
