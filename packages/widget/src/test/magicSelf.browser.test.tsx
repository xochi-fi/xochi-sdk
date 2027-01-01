// @vitest-environment jsdom

/** Render Trade with the same providers as the Public sale, then measure that
 * render in Chromium with the shipped phone styles and fonts. No saved DOM. */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { fireEvent, screen, within, waitFor } from "@testing-library/react";
import { QuoteResponseSchema, SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { configureWidget } from "../config.js";
import { STORAGE_KEYS } from "../constants.js";
import vectors from "../lib/reverse-stealth-vectors.json";
import { Trade } from "../pages/Trade.js";
import { FULL_LOOK } from "../pages/trade/embedParams.js";
import { apiStub, makeTestConfig, renderTrade, TEST_ACCOUNT } from "../pages/trade/harness.js";
import { ARBITRUM, BASE, DEPLOYMENT, MAGIC, capabilities, sale } from "./magicSaleFixture.js";
import { WAIT } from "./waitBudget.js";

const amount = "47862381600000006";
const from = 950n * 10n ** 18n;
const fee = (bps: bigint) => String((from * bps) / 10_000n);

// Synthetic $74.10 at $0.078 per MAGIC. The 40 bp fee and route cost are distinct.
function selfSale(input: unknown) {
  return QuoteResponseSchema.parse({
    ...sale(input, { amount, least: "48054600000000007", bps: 40, routeBps: 187, impact: 48 }),
    from_amount: String(from),
    min_to_amount: amount,
    claim_info: { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 },
    settlement_options: [
      { type: "public", available: true },
      { type: "stealth", available: true },
      { type: "shielded", available: false },
    ],
    fee_denomination: "origin",
    fee_breakdown: {
      tier: "standard",
      asset_class: "volatile",
      gas_floor: { usd: "0.02", amount: "256410256410256411" },
      solver_fee_bps: 18,
      solver_fee: fee(18n),
      venue_fee_bps: 10,
      venue_fee: fee(10n),
      routing_fee_bps: 12,
      routing_fee: fee(12n),
      price_impact_bps: 0,
      price_impact: "0",
      total_bps: 40,
      total_fee: fee(40n),
      total_usd: "0.2964",
      surplus_share_pct: 0,
    },
  });
}

async function renderSelf() {
  const local = "http://127.0.0.1";
  const oracle = local + "/oracle";
  configureWidget({
    apiUrl: local,
    peerEnvironment: "staging",
    look: "candidate-d",
    longTailOriginsLive: true,
    longTailDeployment: DEPLOYMENT,
    depositAttestationSigner: "",
    credentialProof: {
      live: true,
      chainId: 84532,
      rpcUrl: oracle,
      issuerUrl: local,
      proofTypes: [4, 9],
      jurisdictionIds: [0, 1],
    },
  });
  history.replaceState(
    {},
    "",
    "/embed?fromChain=42161&toChain=8453&sell=MAGIC&buy=WETH&settlement=stealth",
  );
  const { spending_pub, viewing_pub } = vectors[1];
  for (const chainId of [ARBITRUM, BASE])
    localStorage.setItem(
      STORAGE_KEYS.stealthPrefix + TEST_ACCOUNT.toLowerCase() + ":" + chainId,
      JSON.stringify({ chainId, spendingPubKey: spending_pub, viewingPubKey: viewing_pub }),
    );
  const caps = structuredClone(capabilities);
  const route = caps.capabilities.routes.find((r) => r.settlement === "liquidate_then_pay")!;
  Object.assign(route, { privacy_modes: ["public", "stealth"], max_order_usd: 75 });
  let request: unknown;
  const stub = apiStub({
    "/api/capabilities": { body: caps },
    "/api/prices": {
      body: {
        prices: { WETH: 1519.3 },
        live: true,
        sources: { WETH: "defillama" },
        updated_at: { WETH: Math.floor(Date.now() / 1000) },
      },
    },
    "/api/intent/quote": {
      answer: (input) => {
        request = input;
        return selfSale(input);
      },
    },
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    // Leave the Trust status read pending at Checking.
    if (String(input) === oracle) return new Promise<Response>(() => {});
    const response = await stub(input, init);
    return Object.defineProperty(response, "url", { value: String(input) });
  });
  // Keep the allowance unknown, so the longer conditional Payment line is real.
  const config = makeTestConfig(1300n * 10n ** 18n);
  const rpc = config.getClient({ chainId: ARBITRUM });
  const send = rpc.request;
  vi.spyOn(rpc, "request").mockImplementation((args, options) => {
    const { params } = args as { params?: [{ data?: string }] };
    return params?.[0]?.data?.startsWith("0xdd62ed3e")
      ? new Promise(() => {})
      : send(args, options);
  });
  await renderTrade(<Trade look={FULL_LOOK} />, {
    connected: true,
    walletChainId: ARBITRUM,
    config,
  });
  fireEvent.click(document.querySelector("button.cd-token")!);
  const picker = await screen.findByRole("dialog", { name: /^Select Token/ }, WAIT);
  fireEvent.click(
    await within(picker).findByRole("gridcell", { name: /^MAGIC, MAGIC, on Arbitrum/ }, WAIT),
  );
  fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "950" } });
  await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
  await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
  expect(request).toMatchObject({
    preview: false,
    wallet: TEST_ACCOUNT,
    from_chain_id: ARBITRUM,
    to_chain_id: BASE,
    from_token: MAGIC,
    to_token: "0x4200000000000000000000000000000000000006",
    from_amount: String(from),
    settlement_preference: "stealth",
    stealth_meta_address: {
      chain_id: BASE,
      spending_pub_key: spending_pub,
      viewing_pub_key: viewing_pub,
    },
  });
  expect(request).not.toHaveProperty("recipient_address");
  return document.body.innerHTML;
}

function stylesheet(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/@import\s+"([^"]+)";/g, (_, path: string) => stylesheet(resolve(dirname(file), path)))
    .replace(
      /url\("([^"]+\.woff2)(?:\?[^"]*)?"\)/g,
      (_, path: string) =>
        'url("data:font/woff2;base64,' +
        readFileSync(resolve(dirname(file), path), "base64") +
        '")',
    );
}

it("fits a MAGIC sale to your own Stealth address with Trust at 344×542", async (ctx) => {
  const browser = await chromium.launch().catch((error) => {
    if (process.env.CI || !String(error).includes("Executable doesn't exist")) throw error;
    return null;
  });
  if (!browser) return ctx.skip("Chromium unavailable");
  try {
    const body = await renderSelf();
    const css = stylesheet(resolve("src/index.css"));
    const tab = await browser.newPage({ viewport: { width: 344, height: 542 } });
    await tab.route("**/*", (route) => route.abort());
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d" data-embedded><head><style>${css}</style></head><body><div id="root">${body}</div></body></html>`,
    );
    const fit = await tab.evaluate(async () => {
      await document.fonts.ready;
      for (const animation of document.getAnimations())
        if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
      const visible = (selector: string) => {
        const el = document.querySelector<HTMLElement>(selector);
        if (
          !el?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
          !el.offsetHeight ||
          !el.offsetWidth
        )
          throw Error("Missing " + selector);
        const box = el.getBoundingClientRect();
        if (box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight)
          throw Error(selector + " outside frame: " + JSON.stringify(box));
        return el;
      };
      const payment = visible(".cd-quote__row--payment dt");
      const word = document.createRange();
      word.selectNodeContents(payment);
      const lines = new Set(Array.from(word.getClientRects(), (r) => Math.round(r.top)));
      if (lines.size !== 1) throw Error(`Payment occupies ${lines.size} lines`);
      visible("#root");
      const action = visible("button.submit-btn[data-state=quoted]:enabled");
      const report = visible(".report__link");
      const info = Array.from(document.querySelectorAll(".cd-quote .cd-info")).at(-1);
      if (info !== visible('button.cd-info[aria-label="Fee breakdown"]'))
        throw Error("Missing final Fee breakdown");
      // Same vertical centre line as phoneFit. This does not test the picker's edges.
      const r = info.getBoundingClientRect();
      const middle = r.top + r.height / 2;
      let taps = 0;
      for (let y = middle - 40; y < middle + 40; y += 0.25)
        if (info.contains(document.elementFromPoint(r.left + r.width / 2, y))) taps += 0.25;
      const tokens = [visible(".cd-token"), visible(".input-group .cd-token")];
      const values = ["pay", "receive"].map(
        (id) => visible("#swap-" + id + "-amount") as HTMLInputElement,
      );
      return {
        viewport: [innerWidth, innerHeight],
        scroll: [scrollX, scrollY],
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        clipped: [action, report, payment, ...tokens, ...values]
          .filter((e) => e.scrollWidth > e.clientWidth)
          .map((e) => e.className),
        fonts: Array.from(document.fonts).some((f) => f.status === "loaded"),
        trust: visible('button.trust-row[data-state="checking"]').innerText,
        mode: visible(".cd-segment[aria-checked=true]").dataset.option,
        to: visible(".cd-recipient").innerText,
        tokens: tokens.map((e) => e.textContent),
        values: values.map((input) => input.value),
        fee: visible(".cd-quote__row--fee dd").innerText,
        action: action.innerText,
        report: report.innerText,
        payment: payment.innerText,
        terms: visible(".cd-quote__row--payment dd").innerText,
        taps,
      };
    });
    expect(fit).toMatchObject({
      viewport: [344, 542],
      scroll: [0, 0],
      width: 344,
      height: 542,
      clipped: [],
      fonts: true,
      mode: "stealth",
      trust: expect.stringContaining("Checking"),
      to: expect.stringContaining("New Stealth address"),
      tokens: ["MAGICArbitrum", "WETHBase"],
      values: ["950", "0.047862"],
      fee: "~$0.30 (0.40%)",
      action: "Swap MAGIC → WETH",
      report: "Report a bug",
      payment: "Payment",
      terms: "Gas only if an approval is needed · 2 signatures",
    });
    expect(fit.taps).toBeGreaterThanOrEqual(43.75);
  } finally {
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await browser.close();
  }
});
