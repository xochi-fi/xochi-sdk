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
 * - Candidate D's own picker (`#candidate-d`, `CandidateDWalletPicker`): one
 *   row per wallet with its icon (Coinbase Wallet, MetaMask and WalletConnect
 *   recommended, Rainbow and Ledger behind More wallets, no Safe outside the
 *   Safe app and no bare Injected), Tab never leaves the dialog, the
 *   WalletConnect row draws its own QR code on desktop (a new one when chosen
 *   again after Back or a reopen) and opens the `wc:` pairing URI on mobile,
 *   and the panel fits 440/360/320/288 px.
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

async function open(options: BrowserContextOptions, hash = ""): Promise<Session> {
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
  await page.goto(`${origin}/${hash}`);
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

describe.skipIf(!available)("Candidate D wallet picker", () => {
  const picker = (s: Session) => s.page.getByRole("dialog", { name: "Connect wallet" });
  const rowNames = (s: Session, scope: string) =>
    picker(s)
      .locator(`${scope} > .cd-wallet-picker__row`)
      .evaluateAll((rows) => rows.map((row) => row.querySelector("span")?.textContent ?? ""));

  it("lists each wallet once with its icon, and keeps Tab inside the dialog", async () => {
    const s = await open({ ...devices["Desktop Chrome"] }, "#candidate-d");
    try {
      const dialog = picker(s);
      await dialog.waitFor();
      expect(await rowNames(s, "section > .cd-wallet-picker__rows")).toEqual([
        "Coinbase Wallet",
        "MetaMask",
        "WalletConnect",
      ]);
      const more = await rowNames(s, ".cd-wallet-picker__more .cd-wallet-picker__rows");
      expect(more).toEqual(expect.arrayContaining(["Rainbow", "Ledger", "Base Account"]));
      expect(more).not.toContain("Safe");
      expect(more).not.toContain("Injected");
      // Every row draws the wallet's own icon, not the generic glyph.
      await expect
        .poll(() =>
          dialog.locator(".cd-wallet-picker__row").evaluateAll((rows) =>
            rows.every((row) => {
              const img = row.querySelector("img");
              return img !== null && img.complete && img.naturalWidth > 0;
            }),
          ),
        )
        .toBe(true);

      // Tab and Shift+Tab around the whole dialog, details closed and open.
      const inside = () =>
        s.page.evaluate(
          () =>
            document.querySelector('[role="dialog"]')?.contains(document.activeElement) ?? false,
        );
      for (const key of ["Tab", "Shift+Tab"]) {
        for (let i = 0; i < 8; i++) {
          await s.page.keyboard.press(key);
          expect(await inside()).toBe(true);
        }
      }
      await dialog.getByText("More wallets").click();
      for (let i = 0; i < 14; i++) {
        await s.page.keyboard.press("Tab");
        expect(await inside()).toBe(true);
      }
      await s.page.keyboard.press("Escape");
      expect(await dialog.count()).toBe(0);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  }, 120_000);

  it("draws the WalletConnect QR code on desktop, and frees the rows on Back", async () => {
    const s = await open({ ...devices["Desktop Chrome"] }, "#candidate-d");
    try {
      const dialog = picker(s);
      await dialog.getByRole("button", { name: "WalletConnect" }).click();
      const qr = dialog.getByRole("img", { name: "QR code to connect WalletConnect" });
      await qr.waitFor({ timeout: 45_000 });
      expect(
        await qr.locator("path").evaluate((path) => path.getAttribute("d")?.length ?? 0),
      ).toBeGreaterThan(2_000);
      expect(s.sockets.some((u) => new URL(u).hostname === "relay.walletconnect.org")).toBe(true);
      // Focus stays in the dialog (on Back), so Escape still reaches it.
      expect(await s.page.evaluate(() => document.activeElement?.textContent ?? "")).toBe(
        "Back to wallets",
      );
      await dialog.getByRole("button", { name: "Back to wallets" }).click();
      const rows = dialog.locator(".cd-wallet-picker__row");
      expect(
        await rows.evaluateAll((all) => all.some((row) => row.getAttribute("aria-disabled"))),
      ).toBe(false);
      await s.page.waitForTimeout(11_000);
      expect([...s.hosts].filter((h) => TELEMETRY.includes(h))).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  }, 120_000);

  it("pairs again after Back, and after closing and reopening", async () => {
    // The first connect() is still waiting for a session when the user picks
    // WalletConnect again: the new attempt must draw its own QR, with no error.
    const s = await open({ ...devices["Desktop Chrome"] }, "#candidate-d");
    try {
      const dialog = picker(s);
      const qrPath = async () => {
        const qr = dialog.getByRole("img", { name: "QR code to connect WalletConnect" });
        await qr.waitFor({ timeout: 45_000 });
        return qr.locator("path").evaluate((path) => path.getAttribute("d") ?? "");
      };
      await dialog.getByRole("button", { name: "WalletConnect" }).click();
      const first = await qrPath();
      expect(first.length).toBeGreaterThan(2_000);

      await dialog.getByRole("button", { name: "Back to wallets" }).click();
      await dialog.getByRole("button", { name: "WalletConnect" }).click();
      const second = await qrPath();
      expect(second.length).toBeGreaterThan(2_000);
      expect(second).not.toBe(first);

      await dialog.getByRole("button", { name: "Close" }).click();
      await s.page.getByRole("button", { name: "Open wallets" }).click();
      await dialog.getByRole("button", { name: "WalletConnect" }).click();
      const third = await qrPath();
      expect(third.length).toBeGreaterThan(2_000);
      expect(third).not.toBe(second);

      // Let any abandoned attempt settle: it must not end the live one.
      await s.page.waitForTimeout(5_000);
      expect(await dialog.getByRole("img", { name: /QR code/ }).count()).toBe(1);
      expect(await dialog.getByRole("alert").count()).toBe(0);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  }, 180_000);

  for (const device of ["iPhone 13", "Pixel 7"] as const) {
    it(`opens the WalletConnect pairing URI on mobile (${device})`, async () => {
      const s = await open({ ...devices[device] }, "#candidate-d");
      try {
        await picker(s).getByRole("button", { name: "WalletConnect" }).click();
        await expect
          .poll(() => s.navigations.find((u) => u.startsWith("wc:")) ?? "", { timeout: 45_000 })
          .toMatch(PAIRING_URI);
        expect(
          await picker(s).getByRole("link", { name: "Open WalletConnect" }).getAttribute("href"),
        ).toMatch(PAIRING_URI);
        expect(s.errors).toEqual([]);
      } finally {
        await s.close();
      }
    }, 120_000);
  }

  for (const width of [440, 360, 320, 288]) {
    it(`fits ${width} px with 44 px rows`, async () => {
      const s = await open({ viewport: { width, height: 640 } }, "#candidate-d");
      try {
        const dialog = picker(s);
        await dialog.getByText("More wallets").click();
        const result = await dialog.evaluate((element) => {
          const panel = element.querySelector(".cd-wallet-picker__panel") as HTMLElement;
          const box = panel.getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth - innerWidth,
            inside: box.left >= 0 && box.right <= innerWidth,
            scrolls:
              panel.scrollHeight <= panel.clientHeight ||
              getComputedStyle(panel).overflowY === "auto",
            rows: Array.from(element.querySelectorAll(".cd-wallet-picker__row")).map(
              (row) => row.getBoundingClientRect().height,
            ),
          };
        });
        expect(result.overflow).toBeLessThanOrEqual(0);
        expect(result.inside).toBe(true);
        expect(result.scrolls).toBe(true);
        for (const height of result.rows) expect(height).toBeGreaterThanOrEqual(44);
      } finally {
        await s.close();
      }
    }, 120_000);
  }
});
