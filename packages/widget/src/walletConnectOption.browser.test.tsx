/**
 * The generic WalletConnect option without Reown AppKit (`WALLETCONNECT_QR_WALLET_ID`
 * in `src/wagmi.ts`), in Playwright's Chromium on the real network: the
 * widget's own wallet tree (`src/test/walletConnectHarness.tsx`, bundled with
 * esbuild) served over real HTTP, the real WalletConnect relay, nothing routed
 * or stubbed.
 *
 * - Desktop: picking WalletConnect shows RainbowKit's QR code for a pairing
 *   over the relay, with no "official WalletConnect modal" link.
 * - Mobile (iPhone and Pixel emulation): picking WalletConnect opens a
 *   WalletConnect v2 pairing URI (`wc:<topic>@2?relay-protocol=irn&symKey=…`),
 *   which the OS hands to an installed wallet; the modal still lists the
 *   deep-link wallets.
 * - Neither reaches a telemetry host (pulse.walletconnect.org,
 *   api.web3modal.org).
 *
 * `npm run test:browser`; needs Playwright's Chromium and the network. Skips
 * locally without Chromium; fails in CI.
 */

import { createServer, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { RollupOutput } from "rollup";
import { build } from "vite";
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
/** `WALLETCONNECT_SCREENSHOTS=<dir>` saves the desktop QR and each mobile sheet there. */
const SHOTS = process.env.WALLETCONNECT_SCREENSHOTS;
const EVIDENCE = process.env.WALLETCONNECT_EVIDENCE;

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the WalletConnect option suite");
}

const TELEMETRY = ["pulse.walletconnect.org", "pulse.walletconnect.com", "api.web3modal.org"];
const PAIRING_URI = /^wc:[0-9a-f]{64}@2\?(?=.*relay-protocol=irn)(?=.*symKey=[0-9a-f]{64})/;

let server: Server;
let origin = "";
let browser: Browser;

beforeAll(async () => {
  if (!available) return;
  // Vite, as a consuming app builds the widget (esbuild's single bundle orders
  // wagmi's chain modules wrongly for this tree). Production JSX, as shipped.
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
      cssCodeSplit: false,
      rollupOptions: {
        input: resolve(SRC, "test/walletConnectHarness.tsx"),
        output: { format: "es", entryFileNames: "bundle.js" },
      },
    },
  }).finally(() => {
    process.env.NODE_ENV = nodeEnv;
  })) as RollupOutput | RollupOutput[];
  const files = new Map<string, [string, string | Uint8Array]>();
  let css = "";
  for (const f of (Array.isArray(out) ? out : [out]).flatMap((o) => o.output)) {
    if (f.type === "chunk") files.set(`/${f.fileName}`, ["text/javascript", f.code]);
    else if (f.fileName.endsWith(".css")) css += String(f.source);
    else files.set(`/${f.fileName}`, ["application/octet-stream", f.source]);
  }
  files.set("/bundle.css", ["text/css", css]);
  files.set("/", [
    "text/html",
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>`,
  ]);
  server = createServer((req, res) => {
    const file = files.get(new URL(req.url ?? "/", "http://x").pathname);
    res.writeHead(file ? 200 : 404, { "content-type": file?.[0] ?? "text/plain" });
    res.end(file?.[1] ?? "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 300_000);

afterAll(async () => {
  if (!available) return;
  if (browser) await browser.close();
  if (server) await new Promise<void>((done) => server.close(() => done()));
});

interface Session {
  page: Page;
  hosts: Set<string>;
  sockets: string[];
  /** Every navigation the page asked for, custom schemes included (CDP). */
  navigations: string[];
  /** Uncaught page errors. */
  errors: string[];
  requests: string[];
  beforeConnect: { requestCount: number; decodedJsCssBytes: number; hosts: string[] };
  close: () => Promise<void>;
}

async function open(options: BrowserContextOptions): Promise<Session> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const hosts = new Set<string>();
  const sockets: string[] = [];
  const navigations: string[] = [];
  const requests: string[] = [];
  page.on("request", (r) => {
    requests.push(r.url());
    const url = new URL(r.url());
    if (url.protocol.startsWith("http")) hosts.add(url.hostname);
  });
  page.on("websocket", (ws) => {
    sockets.push(ws.url());
    hosts.add(new URL(ws.url()).hostname);
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  cdp.on("Page.frameRequestedNavigation", ({ url }) => navigations.push(url));
  // Uncaught errors only: a render error (cuer 0.0.3 on qr >=0.6 threw `invalid border=0`
  // and unmounted the tree) surfaces here. Console noise (Verify's fetch on 127.0.0.1) does not.
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(origin);
  await page
    .getByRole("button", { name: "Open wallets" })
    .waitFor({ timeout: 30_000 })
    .catch(() => {
      throw new Error(`harness did not render: ${errors.join("; ")}`);
    });
  // Explicit intent is the boundary: no WalletConnect/Reown request may occur
  // while the disconnected shell is merely sitting on screen.
  await page.waitForTimeout(1_000);
  const beforeConnect = {
    requestCount: requests.length,
    decodedJsCssBytes: await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((entry) => /\.(?:js|css)(?:\?|$)/.test(entry.name))
        .reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).decodedBodySize, 0),
    ),
    hosts: [...hosts],
  };
  expect(
    beforeConnect.hosts.filter((host) => /(?:walletconnect|web3modal|reown)/i.test(host)),
  ).toEqual([]);
  await page.getByRole("button", { name: "Open wallets" }).click();
  return {
    page,
    hosts,
    sockets,
    navigations,
    errors,
    requests,
    beforeConnect,
    close: () => context.close(),
  };
}

describe.skipIf(!available)("generic WalletConnect option, no AppKit", () => {
  it("shows RainbowKit's QR code on desktop, paired over the relay", async () => {
    const s = await open({ ...devices["Desktop Chrome"] });
    try {
      const modal = s.page.getByRole("dialog");
      await modal.getByRole("button", { name: /^WalletConnect/ }).click();
      const qrReady = await expect
        .poll(() => modal.getByText("Scan with your phone").isVisible(), { timeout: 45_000 })
        .toBe(true)
        .then(
          () => true,
          () => false,
        );
      if (!qrReady) {
        throw new Error(
          `WalletConnect QR did not resolve: ${JSON.stringify({
            modal: await modal.innerText().catch(() => "missing"),
            errors: s.errors,
            hosts: [...s.hosts],
            requests: s.requests,
          })}`,
        );
      }
      // The QR's modules are drawn (as SVG path data) once the relay hands back a pairing URI.
      await expect
        .poll(
          () =>
            modal
              .locator("svg path")
              .evaluateAll((paths) =>
                paths.reduce((n, p) => n + (p.getAttribute("d")?.length ?? 0), 0),
              ),
          { timeout: 45_000 },
        )
        .toBeGreaterThan(2_000);
      expect(await modal.getByText(/official WalletConnect modal/i).count()).toBe(0);
      if (SHOTS) await s.page.screenshot({ path: join(SHOTS, "walletconnect-desktop.png") });
      expect(s.sockets.some((u) => new URL(u).hostname === "relay.walletconnect.org")).toBe(true);
      expect(s.requests.length).toBeGreaterThan(s.beforeConnect.requestCount);
      expect(s.beforeConnect.decodedJsCssBytes).toBeGreaterThan(0);
      const afterDecodedJsCssBytes = await s.page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .filter((entry) => /\.(?:js|css)(?:\?|$)/.test(entry.name))
          .reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).decodedBodySize, 0),
      );
      const evidence = {
        beforeConnect: s.beforeConnect,
        afterConnect: {
          requestCount: s.requests.length,
          decodedJsCssBytes: afterDecodedJsCssBytes,
          telemetryRequests: s.requests.filter((url) =>
            TELEMETRY.some((host) => url.includes(host)),
          ).length,
        },
      };
      console.info("wallet-connect-network-evidence", JSON.stringify(evidence));
      if (EVIDENCE) writeFileSync(EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
      await s.page.waitForTimeout(11_000); // past AppKit's 10 s flush, were it here
      expect([...s.hosts].filter((h) => TELEMETRY.includes(h))).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  }, 120_000);

  for (const device of ["iPhone 13", "Pixel 7"] as const) {
    it(`opens a WalletConnect pairing URI on mobile (${device})`, async () => {
      const s = await open({ ...devices[device] });
      try {
        const modal = s.page.getByRole("dialog");
        // The mobile sheet still lists the deep-link wallets beside WalletConnect.
        for (const name of ["MetaMask", "Rainbow", "WalletConnect"])
          expect(await modal.getByRole("button", { name: new RegExp(`^${name}`) }).count()).toBe(1);
        await modal.getByRole("button", { name: /^WalletConnect/ }).click();
        await expect
          .poll(() => s.navigations.find((u) => u.startsWith("wc:")) ?? "", { timeout: 45_000 })
          .toMatch(PAIRING_URI);
        if (SHOTS) await s.page.screenshot({ path: join(SHOTS, `walletconnect-${device}.png`) });
        // RainbowKit remembers the choice (the pairing URI without its key) for the return trip.
        const choice = await s.page.evaluate(() =>
          localStorage.getItem("WALLETCONNECT_DEEPLINK_CHOICE"),
        );
        expect(JSON.parse(choice ?? "{}")).toMatchObject({
          name: "WalletConnect",
          href: expect.stringMatching(/^wc:[0-9a-f]{64}@2$/),
        });
        expect(s.sockets.some((u) => new URL(u).hostname === "relay.walletconnect.org")).toBe(true);
        await s.page.waitForTimeout(11_000);
        expect([...s.hosts].filter((h) => TELEMETRY.includes(h))).toEqual([]);
        expect(s.errors).toEqual([]);
      } finally {
        await s.close();
      }
    }, 120_000);
  }
});
