/**
 * WalletConnect without Reown AppKit (`WALLETCONNECT_QR_WALLET_ID` in
 * `src/wagmi.ts`), in Playwright's Chromium on the real network: the widget's
 * own wallet tree (`src/test/walletConnectHarness.tsx`, built with Vite)
 * served over real HTTP and the real WalletConnect relay, nothing routed or
 * stubbed. The wallet in the signing case is a real WalletConnect client
 * (`@walletconnect/sign-client`, the one the widget ships) in this process.
 *
 * - Desktop: WalletConnect shows RainbowKit's QR code, with no "official
 *   WalletConnect modal" link; each added mobile wallet can be picked.
 * - Mobile (iPhone 13 and Pixel 7 emulation): the bare option opens a v2
 *   pairing URI (`wc:<topic>@2?relay-protocol=irn&symKey=…`), and each wallet
 *   AppKit's list led with opens its own app link around one, as RainbowKit's
 *   module for it defines (some hand Android the bare URI).
 * - After connecting through the bare option, a signing request never
 *   redirects to the malformed `wc:<topic>@2/wc?requestId=…`
 *   (`forgetBareWalletConnectDeepLink`).
 * - No page reaches a host other than this server, the relay and Verify.
 *
 * Real phones are out of reach here: what an OS does with each link is not
 * tested. `npm run test:browser`; needs Playwright's Chromium and the network.
 * Skips locally without Chromium; fails in CI.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { RollupOutput } from "rollup";
import { build } from "vite";
import SignClient from "@walletconnect/sign-client";
import { buildApprovedNamespaces } from "@walletconnect/utils";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
/** `WALLETCONNECT_SCREENSHOTS=<dir>` saves the desktop QR and each mobile sheet there. */
const SHOTS = process.env.WALLETCONNECT_SCREENSHOTS;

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

/** Every host a page here may reach: this server, the relay (transport) and Verify (origin check). */
const HOSTS = new Set(["127.0.0.1", "relay.walletconnect.org", "verify.walletconnect.org"]);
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
}, 120_000);

afterAll(async () => {
  if (!available) return;
  await browser.close();
  await new Promise<void>((done) => server.close(() => done()));
});

interface Session {
  page: Page;
  hosts: Set<string>;
  sockets: string[];
  /** Every navigation the page asked for, custom schemes included (CDP). */
  navigations: string[];
  /** Uncaught page errors. */
  errors: string[];
  close: () => Promise<void>;
}

async function open(options: BrowserContextOptions): Promise<Session> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const hosts = new Set<string>();
  const sockets: string[] = [];
  const navigations: string[] = [];
  page.on("request", (r) => {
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
  await page.getByRole("button", { name: "Open wallets" }).click();
  return { page, hosts, sockets, navigations, errors, close: () => context.close() };
}

type Device = "iPhone 13" | "Pixel 7";

/**
 * The wallets AppKit's mobile list led with, and the link RainbowKit's module
 * for each opens (`mobile.getUri`), on iOS and on Android; `wc:` is the bare
 * pairing URI, which Android hands to its app chooser.
 */
const MOBILE_WALLETS: { name: RegExp; link: Record<Device, string> }[] = [
  { name: /^Trust/, link: { "iPhone 13": "trust://wc?uri=", "Pixel 7": "trust://wc?uri=" } },
  { name: /^OKX/, link: { "iPhone 13": "okex://main/wc?uri=", "Pixel 7": "wc:" } },
  { name: /^Bitget/, link: { "iPhone 13": "bitkeep://wc?uri=", "Pixel 7": "wc:" } },
  {
    name: /^Binance/,
    link: { "iPhone 13": "bnc://app.binance.com/cedefi/wc?uri=", "Pixel 7": "wc:" },
  },
  { name: /^Uniswap/, link: { "iPhone 13": "uniswap://wc?uri=", "Pixel 7": "uniswap://wc?uri=" } },
  { name: /^Zerion/, link: { "iPhone 13": "zerion://wc?uri=", "Pixel 7": "wc:" } },
  {
    name: /^SafePal/,
    link: { "iPhone 13": "safepalwallet://wc?uri=", "Pixel 7": "safepalwallet://wc?uri=" },
  },
  {
    name: /^TokenPocket/,
    link: { "iPhone 13": "tpoutside://wc?uri=", "Pixel 7": "tpoutside://wc?uri=" },
  },
];

/** The pairing URI inside a wallet link (`<app>?uri=<encoded>`), or the link itself if bare. */
function pairingUri(link: string): string {
  return link.startsWith("wc:") ? link : (new URL(link).searchParams.get("uri") ?? "");
}

const offHosts = (s: Session) => [...s.hosts].filter((h) => !HOSTS.has(h));
/** Once connected, wagmi also reads chain state from the widget's default public RPCs (`src/wagmi.ts`). */
const RPC =
  /(^|\.)(publicnode\.com|drpc\.org|arbitrum\.io|optimism\.io|base\.org|robinhood\.com|gnosischain\.com|arc\.io)$/;

describe.skipIf(!available)("WalletConnect without AppKit", () => {
  it("shows RainbowKit's QR code on desktop, paired over the relay", async () => {
    const s = await open({ ...devices["Desktop Chrome"] });
    try {
      const modal = s.page.getByRole("dialog");
      await modal.getByRole("button", { name: /^WalletConnect/ }).click();
      await expect
        .poll(() => modal.getByText("Scan with your phone").isVisible(), { timeout: 45_000 })
        .toBe(true);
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
      // Each added wallet, picked on desktop, reaches nothing new.
      for (const { name } of MOBILE_WALLETS) {
        await modal.getByRole("button", { name }).click();
        await s.page.waitForTimeout(1_500);
      }
      await s.page.waitForTimeout(11_000); // past AppKit's 10 s flush, were it here
      expect(offHosts(s)).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  }, 180_000);

  for (const device of ["iPhone 13", "Pixel 7"] as const) {
    it(`opens a WalletConnect pairing URI on mobile (${device})`, async () => {
      const s = await open({ ...devices[device] });
      try {
        const modal = s.page.getByRole("dialog");
        for (const { name } of [{ name: /^MetaMask/ }, { name: /^Rainbow/ }, ...MOBILE_WALLETS])
          expect(await modal.getByRole("button", { name }).count(), String(name)).toBe(1);
        await modal.getByRole("button", { name: /^WalletConnect/ }).click();
        await expect
          .poll(() => s.navigations.find((u) => u.startsWith("wc:")) ?? "", { timeout: 45_000 })
          .toMatch(PAIRING_URI);
        if (SHOTS) await s.page.screenshot({ path: join(SHOTS, `walletconnect-${device}.png`) });
        // RainbowKit remembers the choice (the pairing URI without its key) until a connection.
        const choice = await s.page.evaluate(() =>
          localStorage.getItem("WALLETCONNECT_DEEPLINK_CHOICE"),
        );
        expect(JSON.parse(choice ?? "{}")).toMatchObject({
          name: "WalletConnect",
          href: expect.stringMatching(/^wc:[0-9a-f]{64}@2$/),
        });
        await s.page.waitForTimeout(11_000);
        expect(offHosts(s)).toEqual([]);
        expect(s.errors).toEqual([]);
      } finally {
        await s.close();
      }
    }, 120_000);

    for (const wallet of MOBILE_WALLETS) {
      const expected = wallet.link[device];
      it(`opens ${expected.split("?")[0]} for ${wallet.name.source.slice(1)} (${device})`, async () => {
        const s = await open({ ...devices[device] });
        try {
          await s.page.getByRole("dialog").getByRole("button", { name: wallet.name }).click();
          await expect
            .poll(() => s.navigations.find((u) => !u.startsWith("http")) ?? "", {
              timeout: 45_000,
            })
            .toContain(expected);
          const link = s.navigations.find((u) => !u.startsWith("http")) ?? "";
          expect(link.startsWith(expected)).toBe(true);
          expect(pairingUri(link)).toMatch(PAIRING_URI);
          expect(offHosts(s)).toEqual([]);
          expect(s.errors).toEqual([]);
        } finally {
          await s.close();
        }
      }, 90_000);
    }
  }

  it("never redirects a request to a malformed wc: URI after a bare-option connection", async () => {
    const account = privateKeyToAccount(
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    );
    const wallet = await SignClient.init({
      projectId: "a992784b090fa32d560ea6d4136d431f",
      metadata: {
        name: "Xochi test wallet",
        description: "walletConnectOption.browser.test.tsx",
        url: "https://xochi.fi",
        icons: [],
      },
      storageOptions: { database: ":memory:" },
    });
    const requests: string[] = [];
    wallet.on("session_proposal", ({ id, params }) => {
      const chains = [
        ...new Set([
          ...(params.requiredNamespaces.eip155?.chains ?? []),
          ...(params.optionalNamespaces.eip155?.chains ?? []),
        ]),
      ];
      const methods = [
        ...new Set([
          ...(params.requiredNamespaces.eip155?.methods ?? []),
          ...(params.optionalNamespaces.eip155?.methods ?? []),
        ]),
      ];
      void wallet.approve({
        id,
        namespaces: buildApprovedNamespaces({
          proposal: params,
          supportedNamespaces: {
            eip155: {
              chains,
              methods,
              events: ["accountsChanged", "chainChanged"],
              accounts: chains.map((chain) => `${chain}:${account.address}`),
            },
          },
        }),
      });
    });
    wallet.on("session_request", ({ id, topic, params }) => {
      requests.push(params.request.method);
      const [message] = params.request.params as [Hex, string];
      void account
        .signMessage({ message: { raw: message } })
        .then((result) => wallet.respond({ topic, response: { id, jsonrpc: "2.0", result } }));
    });
    const s = await open({ ...devices["iPhone 13"] });
    try {
      await s.page
        .getByRole("dialog")
        .getByRole("button", { name: /^WalletConnect/ })
        .click();
      await expect
        .poll(() => s.navigations.find((u) => u.startsWith("wc:")) ?? "", { timeout: 45_000 })
        .toMatch(PAIRING_URI);
      const uri = s.navigations.find((u) => u.startsWith("wc:")) ?? "";
      await wallet.pair({ uri });
      await expect
        .poll(() => s.page.getByTestId("account").textContent(), { timeout: 60_000 })
        .toBe(account.address);
      // Connected: the bare choice is forgotten, so the sign client has nothing to redirect to.
      await expect
        .poll(() => s.page.evaluate(() => localStorage.getItem("WALLETCONNECT_DEEPLINK_CHOICE")))
        .toBeNull();
      const before = s.navigations.length;
      await s.page.getByRole("button", { name: "Sign message" }).click();
      await expect
        .poll(() => s.page.getByTestId("signature").textContent(), { timeout: 60_000 })
        .toMatch(/^0x[0-9a-f]{130}$/);
      expect(requests).toEqual(["personal_sign"]);
      // Verify's attestation frame is an https navigation; an app redirect would not be.
      expect(s.navigations.slice(before).filter((u) => !u.startsWith("https://"))).toEqual([]);
      expect(offHosts(s).filter((h) => !RPC.test(h))).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
      await wallet.core.relayer.transportClose().catch(() => {});
    }
  }, 180_000);
});
