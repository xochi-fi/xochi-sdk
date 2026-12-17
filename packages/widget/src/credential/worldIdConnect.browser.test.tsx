/**
 * World ID as a connectable provider, in Playwright's Chromium with the
 * shipped stylesheet: the real connect row and request code (bundled with
 * esbuild from `src/test/worldIdHarness.tsx`), a fake World ID issuer over
 * real HTTP (it also serves the page), and an IDKit double that implements
 * IDKit's launcher contract. No module is mocked.
 *
 * Covers each state (connecting, verifying, verified, failed with retry,
 * already used without retry, World unavailable with `Retry-After`), the
 * disclosure before anything starts, a wallet switch mid-session, focus as
 * states replace each other, and the row's layout at 440 and 360 px. With
 * `CREDENTIAL_SCREENSHOTS=<dir>` each state is saved there at both widths.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build, type Plugin } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { bytesToHex, hexToBytes, keccak256, numberToBytes, verifyTypedData, type Hex } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import {
  IdkitResultSchema,
  WORLD_ORB_CREDENTIAL_ATTRIBUTE,
  WorldIdCredentialRequestSchema,
  credentialRefusalBody,
  worldIdCredentialRequestTypedData,
  type CredentialRefusalCode,
} from "./request.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the World ID connect suite");
}

// Anvil's first two dev keys: test wallets only.
const KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a7412f4603b6b78690d",
] as const;
const APP_ID = "app_staging_harness";
const ACTION = "xochi-personhood-84532";

/** `?no-inline` asset imports (Vite) as data URLs; the prover and IDKit stay out. */
const assets: Plugin = {
  name: "harness-assets",
  setup(builder) {
    builder.onResolve({ filter: /\?no-inline$/ }, (args) => ({
      path: resolve(args.resolveDir, args.path.replace(/\?no-inline$/, "")),
      namespace: "file",
    }));
    builder.onResolve(
      { filter: /^(@xochi\/sdk$|@xochi\/sdk\/circuits\/|@worldcoin\/)/ },
      (args) => ({
        path: args.path,
        external: true,
      }),
    );
  },
};

async function bundle(): Promise<string> {
  const result = await build({
    entryPoints: [resolve(SRC, "test/worldIdHarness.tsx")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    jsx: "automatic",
    loader: { ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl", ".json": "json" },
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [assets],
    logLevel: "silent",
  });
  const [file] = result.outputFiles;
  if (file === undefined) throw new Error("no bundle");
  return file.text;
}

type Mode = "issue" | "used" | "unavailable" | "invalid" | "busy" | "limited";

interface FakeIssuer {
  url: string;
  mode: Mode;
  /** Requests by path, with their bodies. */
  requests: { path: string; body: unknown }[];
  close: () => Promise<void>;
}

const send = (res: ServerResponse, status: number, body: unknown, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const refuse = (res: ServerResponse, status: number, code: CredentialRefusalCode, retry?: number) =>
  send(
    res,
    status,
    credentialRefusalBody(code, code.toLowerCase(), retry),
    retry === undefined ? {} : { "retry-after": String(retry) },
  );

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

function signalHash(holder: string): bigint {
  return BigInt(keccak256(hexToBytes(holder as Hex))) >> 8n;
}

/** World ID's issuer in miniature: the two World ID endpoints and renewals, checked as the issuer checks them. */
async function startIssuer(page: () => string): Promise<FakeIssuer> {
  const state: Omit<FakeIssuer, "url" | "close"> = { mode: "issue", requests: [] };
  let origin = "";
  const credential = (holder: string) => ({
    providerId: "4",
    submitter: holder,
    credentialType: 1,
    credentialAttribute: WORLD_ORB_CREDENTIAL_ATTRIBUTE,
    expiryTimestamp: String(Math.floor(Date.now() / 1000) + 72 * 3600),
    credentialRoot: `0x${"77".repeat(32)}`,
    merkleIndex: "0",
    merklePath: Array.from({ length: 20 }, () => `0x${"00".repeat(32)}`),
  });
  const server: Server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? "/", origin).pathname;
      if (req.method === "GET") {
        res.writeHead(200, {
          "content-type": path === "/bundle.js" ? "text/javascript" : "text/html",
        });
        res.end(path === "/bundle.js" ? harnessBundle : page());
        return;
      }
      const body = await readBody(req);
      state.requests.push({ path, body });
      if (path === "/world-id/rp-context") {
        const now = Math.floor(Date.now() / 1000);
        const nonce = bytesToHex(
          numberToBytes(BigInt(keccak256(crypto.getRandomValues(new Uint8Array(32)))) >> 8n, {
            size: 32,
          }),
        );
        send(res, 200, {
          app_id: APP_ID,
          action: ACTION,
          environment: "staging",
          rp_context: {
            rp_id: "rp_a561e2d5635bc8a5",
            nonce,
            created_at: now,
            expires_at: now + 300,
            signature: `0x${"ab".repeat(65)}`,
          },
        });
        return;
      }
      if (path === "/world-id/credentials") {
        const request = WorldIdCredentialRequestSchema.parse(body);
        const result = IdkitResultSchema.parse(request.idkitResult);
        const signed =
          request.format === "eip712" &&
          (await verifyTypedData({
            address: request.holder,
            ...worldIdCredentialRequestTypedData({
              ...request,
              worldIdAction: result.action,
              worldIdNonce: result.nonce,
            }),
            signature: request.signature,
          }));
        const [response] = result.responses;
        if (!signed) return refuse(res, 403, "BAD_SIGNATURE");
        if (request.issuer !== origin) return refuse(res, 403, "WRONG_ISSUER");
        if (response === undefined || BigInt(response.signal_hash) !== signalHash(request.holder))
          return refuse(res, 403, "WORLD_ID_INVALID");
        if (state.mode === "used") return refuse(res, 409, "WORLD_ID_ALREADY_USED");
        if (state.mode === "unavailable") return refuse(res, 503, "WORLD_ID_UNAVAILABLE", 600);
        if (state.mode === "invalid") return refuse(res, 403, "WORLD_ID_INVALID");
        if (state.mode === "busy") return refuse(res, 503, "ISSUER_BUSY", 5);
        if (state.mode === "limited") return refuse(res, 429, "RATE_LIMITED_IP", 600);
        send(res, 200, credential(request.holder));
        return;
      }
      if (path === "/credentials") {
        const holder = (body as { holder: string }).holder;
        send(res, 200, credential(holder));
        return;
      }
      refuse(res, 404, "NOT_FOUND");
    })().catch((error: unknown) => {
      console.error("[fake World ID issuer]", error);
      refuse(res, 400, "MALFORMED");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return Object.assign(state, {
    url: `${origin}/`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  }) as FakeIssuer;
}

let harnessBundle = "";

describe.skipIf(!available)("World ID connect row", () => {
  let browser: Browser;
  let issuer: FakeIssuer;
  let width = 440;
  const css = stylesheet(resolve(SRC, "index.css"));

  const pageHtml = () =>
    `<!doctype html><html data-theme="dark" data-look="candidate-d"><head><meta charset="utf-8"><style>${css}</style></head>` +
    `<body style="margin:0;padding:20px 0;background:#0b0b0f"><div id="root"></div>` +
    `<script>window.harnessConfig=${JSON.stringify({
      width: width - 40,
      keys: KEYS,
      settings: {
        live: true,
        chainId: 84532,
        rpcUrl: "http://127.0.0.1:8545",
        issuerUrl: "http://127.0.0.1:1/",
        deployment: DEPLOYMENT,
        worldId: {
          appId: APP_ID,
          rpId: "rp_a561e2d5635bc8a5",
          action: ACTION,
          environment: "staging",
          issuerUrl: issuer.url,
        },
        providerNames: {
          "84532": {
            "1": { catalog: "human-passport", testSigner: true },
            "2": { catalog: "zkpassport", testSigner: true },
            "4": { catalog: "world-id" },
          },
        },
      },
    })}</script><script type="module" src="/bundle.js"></script></body></html>`;

  beforeAll(async () => {
    harnessBundle = await bundle();
    browser = await chromium.launch();
    issuer = await startIssuer(pageHtml);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await issuer?.close();
  });
  beforeEach(() => {
    issuer.mode = "issue";
    issuer.requests.length = 0;
    width = 440;
  });

  async function open(viewport = 440): Promise<Page> {
    width = viewport;
    const page = await browser.newPage({ viewport: { width: viewport, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(issuer.url);
    await page
      .getByRole("button", { name: "Connect World ID" })
      .waitFor({ timeout: 10_000 })
      .catch((error: unknown) => {
        throw new Error(`the harness did not render: ${errors.join("; ")}`, { cause: error });
      });
    expect(errors).toEqual([]);
    return page;
  }

  const focused = (page: Page) =>
    page.evaluate(() => {
      const active = document.activeElement;
      return active === null || active === document.body ? "body" : (active.textContent ?? "");
    });

  /** A state's visible line (the status region repeats it for screen readers). */
  const line = (page: Page, text: string | RegExp) =>
    page.locator(".trust-world__line", { hasText: text });

  const idkit = (page: Page, next: string | { failed: string }) =>
    page.evaluate((value) => window.harness.idkit(value as never), next);

  /** The row fits its panel: nothing overflows sideways and every control keeps 44 px. */
  async function fits(page: Page) {
    const box = await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>(".trust-picker__panel");
      if (panel === null) throw new Error("no panel");
      const controls = Array.from(
        document.querySelectorAll<HTMLElement>(".trust-world button, .trust-world a"),
      );
      const panelRect = panel.getBoundingClientRect();
      return {
        overflow: Array.from(panel.querySelectorAll<HTMLElement>("*"))
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return (
              rect.width > 0 &&
              (rect.right > panelRect.right + 0.5 || rect.left < panelRect.left - 0.5)
            );
          })
          .map((element) => element.className),
        scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        // An (i)'s visible mark takes its 44 px tap through its ::after strip.
        small: controls
          .filter(
            (element) =>
              element.getBoundingClientRect().height +
                (element.classList.contains("cd-info") ? 20 : 0) <
              44,
          )
          .map((element) => element.textContent),
      };
    });
    expect(box.overflow).toEqual([]);
    expect(box.scroll).toBeLessThanOrEqual(0);
    expect(box.small).toEqual([]);
  }

  async function shot(page: Page, name: string) {
    await fits(page);
    if (SHOTS === undefined) return;
    mkdirSync(SHOTS, { recursive: true });
    await page
      .locator(".trust-picker")
      .screenshot({ path: join(SHOTS, `world-id-${name}-${String(width)}.png`) });
  }

  it.each([440, 360])(
    "names who checks and who signs, then discloses before starting (%i px)",
    async (viewport) => {
      const page = await open(viewport);
      const row = page.locator(".trust-world");
      // One line: who checks and who signs is the name's (i).
      await page.getByRole("button", { name: "About World ID" }).click();
      await expect(page.locator(".cd-info-note").textContent()).resolves.toBe(
        "Human verified by World ID; credential signed by Xochi's issuer (staging, simulator)",
      );
      await page.keyboard.press("Escape");
      await shot(page, "idle");
      await page.getByRole("button", { name: "Connect World ID" }).click();
      // The disclosure: one line, its detail behind its own (i).
      expect(await row.textContent()).toContain("Adds a permanent public record on Base Sepolia.");
      // Nothing is asked of the issuer before the holder continues.
      expect(issuer.requests).toEqual([]);
      expect(await focused(page)).toBe("Continue");
      await page.getByRole("button", { name: "What the World ID record reveals" }).click();
      expect(await page.locator(".cd-info-note").textContent()).toContain(
        "this wallet belongs to a verified human",
      );
      await page.keyboard.press("Escape");
      await shot(page, "disclosure");
      await page.getByRole("button", { name: "Cancel" }).click();
      expect(await focused(page)).toBe("Connect");
      await page.close();
    },
  );

  it.each([440, 360])("connects, verifies and is verified (%i px)", async (viewport) => {
    const page = await open(viewport);
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    const link = page.getByRole("link", { name: "Open simulator" });
    await link.waitFor();
    expect(await focused(page)).toBe("Open simulator");
    const destination = new URL((await link.getAttribute("href")) ?? "");
    expect(destination.origin).toBe("https://simulator.worldcoin.org");
    expect(destination.searchParams.get("connect_url")).toMatch(
      /^https:\/\/world\.org\/verify\?t=wld&i=/,
    );
    await expect(page.getByRole("img", { name: /QR code/ }).isVisible()).resolves.toBe(true);
    expect(await page.locator(".trust-world__state").textContent()).toBe("connecting");
    await shot(page, "connecting");

    const launches = await page.evaluate(() => window.harness.launches);
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({ appId: APP_ID, action: ACTION, environment: "staging" });
    expect(launches[0]?.holder.toLowerCase()).toBe("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266");

    await idkit(page, "awaiting_confirmation");
    await line(page, "Approve in the simulator.").waitFor();
    expect(await page.locator(".trust-world__state").textContent()).toBe("verifying");
    await shot(page, "verifying");

    await idkit(page, "confirmed");
    await line(page, "Verified by World ID.").waitFor();
    expect(await page.locator(".trust-world__state").textContent()).toBe("verified");
    expect(await focused(page)).toContain("Verified by World ID.");
    await shot(page, "verified");

    const paths = issuer.requests.map((request) => request.path);
    expect(paths).toEqual(["/world-id/rp-context", "/world-id/credentials"]);
    expect(await page.evaluate(() => window.harness.outcomes)).toEqual([{ kind: "sent" }]);

    // Declined at the confirm step: prove again from World ID's issuer, no second World round trip.
    await page.getByRole("button", { name: "Prove with World ID" }).click();
    await expect
      .poll(() => issuer.requests.map((request) => request.path))
      .toContain("/credentials");
    expect(await page.evaluate(() => window.harness.launches.length)).toBe(1);
    await page.close();
  });

  it.each([440, 360])("fails with a retry when World App declines (%i px)", async (viewport) => {
    const page = await open(viewport);
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, { failed: "user_rejected" });
    await line(page, "Declined in the simulator. Try again.").waitFor();
    expect(await focused(page)).toBe("Try again");
    await shot(page, "failed");
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    expect(await page.evaluate(() => window.harness.launches.length)).toBe(2);
    await page.close();
  });

  it("sends simulator timeouts back to the simulator, not World App", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, { failed: "timeout" });
    await line(page, "No answer. Scan in the simulator, not World App.").waitFor();
    await page.close();
  });

  it("explains the simulator's dummy schema answer without signing it", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, "confirmed_dummy");
    await line(page, "Simulator test answer. Scan again.").waitFor();
    expect(await page.evaluate(() => window.harness.signatures())).toBe(0);
    await page.close();
  });

  it("fails with a retry when the issuer finds the proof invalid", async () => {
    issuer.mode = "invalid";
    const page = await open();
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, "confirmed");
    await line(page, "World ID did not accept this proof.").waitFor();
    await expect(page.getByRole("button", { name: "Try again" }).isEnabled()).resolves.toBe(true);
    await page.close();
  });

  it.each([440, 360])(
    "explains an already used World ID and offers no retry (%i px)",
    async (viewport) => {
      issuer.mode = "used";
      const page = await open(viewport);
      await page.getByRole("button", { name: "Connect World ID" }).click();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByRole("link", { name: "Open simulator" }).waitFor();
      await idkit(page, "confirmed");
      await line(page, "This World ID already verified a wallet here.").waitFor();
      expect(await page.locator(".trust-world__state").textContent()).toBe("already used");
      // No retry: Close is the only control, and it takes focus.
      const buttons = page.locator(".trust-world button:not(.cd-info)");
      expect(await buttons.allTextContents()).toEqual(["Close"]);
      expect(await focused(page)).toBe("Close");
      await shot(page, "used");
      await buttons.click();
      await page.getByRole("button", { name: "Connect World ID" }).waitFor();
      expect(await focused(page)).toBe("Connect");
      await page.close();
    },
  );

  it.each([440, 360])("waits out World being unavailable (%i px)", async (viewport) => {
    issuer.mode = "unavailable";
    const page = await open(viewport);
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, "confirmed");
    await line(page, /World ID is not answering\. Try again after /).waitFor();
    const retry = page.getByRole("button", { name: /^Try again after / });
    await expect(retry.isDisabled()).resolves.toBe(true);
    expect(await page.locator(".trust-world__state").textContent()).toBe("unavailable");
    expect(await focused(page)).toMatch(/^World ID is not answering\. Try again after /);
    await shot(page, "unavailable");
    await page.close();
  });

  it("says a busy issuer is busy and holds Try again for the seconds it gave", async () => {
    issuer.mode = "busy";
    const page = await open();
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, "confirmed");
    await line(page, "The credential service is busy; try again in a few seconds.").waitFor();
    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry.isDisabled()).resolves.toBe(true);
    // Retry-After: 5, so Try again comes back on its own.
    await expect.poll(() => retry.isEnabled(), { timeout: 10_000 }).toBe(true);
    await page.close();
  });

  it("says a rate limit is a rate limit, with the time to retry", async () => {
    issuer.mode = "limited";
    const page = await open();
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, "confirmed");
    await line(page, /^Limit reached on your network\. Try again at /).waitFor();
    await expect(page.getByRole("button", { name: "Try again" }).isDisabled()).resolves.toBe(true);
    expect(await page.locator(".trust-world__state").textContent()).toBe("failed");
    await shot(page, "limited");
    await page.close();
  });

  it("resets on a wallet switch and stops asking World", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, "awaiting_confirmation");
    await line(page, "Approve in the simulator.").waitFor();
    await page.locator(".trust-world").getByRole("button", { name: "Cancel" }).focus();
    await page.evaluate(() => window.harness.wallet(1));
    await page.getByRole("button", { name: "Connect World ID" }).waitFor();
    expect(await focused(page)).toBe("Connect");
    const polls = await page.evaluate(() => window.harness.polls());
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.harness.polls())).toBe(polls);
    // A confirmation landing after the switch is never sent for either wallet.
    await idkit(page, "confirmed");
    await page.waitForTimeout(200);
    expect(issuer.requests.map((request) => request.path)).toEqual(["/world-id/rp-context"]);
    await page.close();
  });

  it("says another proof is running instead of dropping World's approval", async () => {
    const page = await open();
    await page.evaluate(() => {
      window.harness.busy = true;
    });
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await idkit(page, "confirmed");
    await line(page, "Another proof is running.").waitFor();
    expect(await page.locator(".trust-world__state").textContent()).toBe("failed");
    expect(await page.evaluate(() => window.harness.outcomes)).toEqual([{ kind: "skipped" }]);
    await page.close();
  });

  it("never signs nor posts a proof when the wallet changes after World approves", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Connect World ID" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("link", { name: "Open simulator" }).waitFor();
    await page.evaluate(() => {
      window.harness.switchOnConfirm = 1;
    });
    await idkit(page, "confirmed");
    await page.getByRole("button", { name: "Connect World ID" }).waitFor();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.harness.signatures())).toBe(0);
    expect(issuer.requests.map((request) => request.path)).toEqual(["/world-id/rp-context"]);
    await page.close();
  });
});
