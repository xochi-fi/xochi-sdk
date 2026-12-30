/** The review's figure in Chromium: set smaller only where its line cannot hold it. */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function stylesheet(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/@import\s+"([^"]+)";/g, (_, path: string) => stylesheet(resolve(dirname(file), path)))
    .replace(/url\("([^"]+\.woff2)(?:\?[^"]*)?"\)/g, (_, path: string) => {
      const font = readFileSync(resolve(dirname(file), path)).toString("base64");
      return `url("data:font/woff2;base64,${font}")`;
    });
}

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the review amount suite");
}

describe.skipIf(!available)("the amount in Send's review", () => {
  let browser: Browser;
  let script = "";
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
    const built = await build({
      stdin: {
        contents: `
          import { createRoot } from "react-dom/client";
          import { ReviewAmount } from "./ReviewAmount.js";
          import { ReviewName } from "./ReviewName.js";
          import { AmountRevealToggle } from "../trade/AmountRevealToggle.js";
          import { useAmountFit } from "../trade/useAmountFit.js";
          import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
          import { QuoteDetails } from "../../components/QuoteDetails.js";
          import { HighFeeReviewCard } from "../trade/HighFeeReviewCard.js";
          function ShieldedReview() {
            const client = new QueryClient({defaultOptions:{queries:{enabled:false}}});
            const now = Math.floor(Date.now()/1000);
            client.setQueryData(["prices"], {
              prices: {USDC:1, DAI:0.996}, sources:{USDC:"defillama", DAI:"defillama"},
              updated_at: {USDC:now, DAI:now}
            });
            const tag = "coastal-harbour-northwest-trading-circle-regional-cooperative.zk.money";
            const signedOut = document.title === "sign-in";
            const review = {needsSignIn:signedOut, expiresAt:document.title === "expired" ? 0 : undefined};
            const payout = "4680118517760000000000";
            return <QueryClientProvider client={client}>
              <div className="widget-bar widget-bar--compact">
                <div className="order-type-toggle widget-tabs">
                  {["Trade","Transfer","Activity","Claims"].map(t=>
                    <button className="type-btn widget-tabs__tab" key={t}>{t}</button>)}
                </div>
                {document.title !== "host" && <button className="connect-wallet-btn connected account-chip"><i className="chain-icon"/>0xFCAd…377c</button>}
                {signedOut && <button className="prefs-pill prefs-pill--compact">Wallet preferences</button>}
              </div>
              <div className="widget-panel">
                <div className="widget-bar send-bar"><button className="send-bar__back">Back</button></div>
                <section className="send-quote"><div className="trade-card" data-stacked="">
                  <div className="widget-report"><button className="report__link">Report a bug</button></div>
                  <div className="trade-card__body">
                    <div className="trade-card__form">
                      <section className="stealth-payee-note" data-shielded="">
                        <span className="send-recipient"><i className="send-identicon"/><span><ReviewName name={tag}/></span></span>
                        <strong>Shielded</strong>
                        <p>Amounts and participants hidden inside zk.money.</p><p>Deposit is public on Ethereum.</p>
                      </section>
                    </div>
                    <div className="trade-card__receipt">
                      {signedOut || ["signed","expired"].includes(document.title) ? <HighFeeReviewCard classicSend signIn={async () => false} highFeeReview={review} reviewedTerms={{feeUsd:"$0.05",minimum:"1.94 USDC"}}/> :
                        <QuoteDetails look="classic" sendMode="Shielded" recipientTag={tag}
                          fromAmount="4875123456" fromSymbol="USDC" fromDecimals={6} fromChainId={8453}
                          toSymbol="DAI" toDecimals={18} toChainId={1} quoteExpiresIn={600}
                          approval="none" settlement="public" trustScore={0}
                          quote={{ success:true, canSolve:true, toAmount:payout, minToAmount:payout,
                            paymentMethod:"approval", costBps:20, feeDenomination:"origin",
                            feeBreakdown:{ tier:"standard", assetClass:"stable", gasFloor:{amount:"10000",usd:"0.01"},
                              solverFeeBps:6,solverFee:"2925074",venueFeeBps:6,venueFee:"2925074",
                              routingFeeBps:6,routingFee:"2925074",priceImpactBps:2,priceImpact:"975024",
                              totalBps:20,totalFee:"9750246",totalUsd:"9.75",surplusSharePct:15 }}}/>}
                    </div>
                    <div className="trade-card__actions"><button className="submit-btn">Send 4,875.123456 USDC with Shielded</button></div>
                  </div>
                </div></section>
              </div>
            </QueryClientProvider>;
          }
          function Quote() {
            const amount = "9".repeat(40);
            const fit = useAmountFit(amount);
            return <div className="widget-panel">
              <div className="widget-bar send-bar"><button className="send-bar__back">Back</button></div>
              <section className="send-quote">
                <div className="trade-card" data-stacked="">
                  <div className="widget-report"><button className="report__link">Report a bug</button></div>
                  <div className="trade-card__body"><div className="trade-card__form">
                    <section className="stealth-payee-note">
                      <span className="send-recipient"><i className="send-identicon"/><span><ReviewName name={document.title}/></span></span>
                    </section>
                    <div className="input-group">
                      <div className="input-header"><span className="input-header__lead">
                        <AmountRevealToggle fit={fit} controls="swap-receive-row"/>
                      </span></div>
                      <div id="swap-receive-row" className={"input-row" + (fit.expanded ? " input-row--expanded" : "")}>
                        <span className="amount-fit" style={fit.style}>
                          <input className="amount-input output" ref={fit.ref} readOnly value={amount}/>
                        </span>
                        <span className="token-symbol">DAI on zk.money</span>
                      </div>
                    </div>
                  </div><div className="trade-card__receipt"><div className="quote-headline">Refund</div></div></div>
                </div>
              </section>
            </div>;
          }
          createRoot(document.getElementById("root")).render(["host","chip","sign-in","signed","expired"].includes(document.title) ? <ShieldedReview/> : document.title.endsWith(".money") ? <Quote/> :
            <section className="send-review send-review--transfer">
              <div className="flow-line">
                <i style={{ width: 28, height: 28 }} />
                <ReviewAmount text={document.title} />
                <span className="mode-tag">Public</span>
              </div>
            </section>,
          );`,
        loader: "tsx",
        resolveDir: resolve(SRC, "pages/send"),
      },
      bundle: true,
      loader: { ".svg": "dataurl" },
      write: false,
      format: "iife",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    script = built.outputFiles[0]?.text ?? "";
  }, 120_000);
  afterAll(async () => browser?.close());

  const modes = ["chip", "host", "sign-in", "signed", "expired"] as const;
  it.each(modes)("fits the short classic quote with %s", async (mode) => {
    const page = await browser.newPage({ viewport: { width: 344, height: 542 } });
    try {
      await page.setContent(
        `<!doctype html><title>${mode}</title><style>${css}</style><main class="launch-screen launch-screen--full" id="root"></main>`,
      );
      await page.addScriptTag({ content: script });
      const chip = page.locator(".account-chip");
      const back = page.locator(".send-bar__back");
      await back.waitFor({ timeout: 3000 });
      await page.evaluate(() => document.fonts.ready);
      if (mode !== "chip" && mode !== "host") {
        const primary = {
          "sign-in": "Sign in to review high fees",
          signed: "I understand, continue",
          expired: "Get a new quote",
        }[mode];
        await expect
          .poll(() => page.locator(".high-fee-review__action").allInnerTexts())
          .toEqual([primary, "Not now"]);
        expect(await chip.evaluate((el) => getComputedStyle(el).position)).toBe("absolute");
        if (mode !== "sign-in") return;
        const primaryButton = page.locator("[data-sign-in]");
        const before = (await primaryButton.boundingBox())!;
        await primaryButton.click();
        const status = page.getByText("Sign-in failed. Try again.");
        await status.waitFor({ timeout: 3000 });
        await page.mouse.move(0, 0);
        expect(await status.getAttribute("role")).toBe("status");
        expect(await page.getByText("High fee for this small transfer").count()).toBe(0);
        await expect.poll(async () => (await primaryButton.boundingBox())!.y).toBe(before.y);
        const retry = (await primaryButton.boundingBox())!;
        const cancel = (await page.getByRole("button", { name: "Not now" }).boundingBox())!;
        expect(
          await page.locator(".send-review-name strong").evaluate((el) => el.clientHeight),
        ).toBe(32);
        expect((await status.boundingBox())!.width).toBeGreaterThanOrEqual(
          retry.width + cancel.width,
        );
        expect(retry.y).toBe(cancel.y);
        expect(retry.height).toBe(44);
        expect(await chip.evaluate((el) => getComputedStyle(el).position)).toBe("absolute");
        return;
      }
      const fee = page.locator(".quote-fee-toggle");
      await fee.focus();
      for (const expanded of [true, false]) {
        await page.keyboard.press("Enter");
        await expect.poll(() => fee.getAttribute("aria-expanded")).toBe(String(expanded));
        expect(
          await fee.evaluate(
            (el) => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle === "solid",
          ),
        ).toBe(true);
        if (expanded) {
          expect(await page.locator(".quote-headline").innerText()).toContain("4,680.11 DAI");
          expect(await page.locator(".quote-row--impact").isVisible()).toBe(true);
          expect(await page.locator(".quote-rate-flag").isVisible()).toBe(true);
          expect(await page.locator(".quote-payment").innerText()).toContain("Approve");
          expect(
            await page.evaluate(() => document.documentElement.scrollHeight),
          ).toBeLessThanOrEqual(542);
        }
        if (mode === "chip") {
          const y = (await back.boundingBox())!.y;
          for (const target of [back, chip, page.locator(".report__link")]) {
            expect(
              await target.evaluate((el, top) => {
                const box = el.getBoundingClientRect();
                return Array.from(
                  { length: 44 },
                  (_, i) =>
                    document
                      .elementFromPoint(box.x + box.width / 2, top + i + 0.5)
                      ?.closest("button") === el,
                ).every(Boolean);
              }, y),
            ).toBe(true);
          }
        }
      }
      if (mode === "chip") {
        await page.setViewportSize({ width: 344, height: 630 });
        expect((await chip.boundingBox())!.y).toBeLessThan((await back.boundingBox())!.y);
      }
    } finally {
      await page.close();
    }
  });

  it("keeps the name clear of Report and exposes both amount controls", async () => {
    const page = await browser.newPage({ viewport: { width: 344, height: 542 } });
    try {
      await page.setContent(
        `<!doctype html><title>coastal-harbour-northwest-trading-circle-regional-cooperative.zk.money</title>` +
          `<style>${css}</style><div class="launch-screen" id="root"></div>`,
      );
      await page.addScriptTag({ content: script });
      const name = page.locator(".send-identity");
      await name.waitFor({ timeout: 3000 });
      for (const button of [page.locator(".report__link"), name]) {
        expect(
          await button.evaluate((el) => {
            const { x, y, width } = el.getBoundingClientRect();
            return Array.from(
              { length: 44 },
              (_, i) =>
                document.elementFromPoint(x + width / 2, y + i + 0.5)?.closest("button") === el,
            ).every(Boolean);
          }),
        ).toBe(true);
      }
      await page.getByRole("button", { name: "Show all" }).click({ timeout: 3000 });
      const amount = (await page.locator(".amount-input").boundingBox())!;
      const refund = (await page.locator(".quote-headline").boundingBox())!;
      expect(amount.y + amount.height).toBeLessThanOrEqual(refund.y);
      await page.getByRole("button", { name: "Show less" }).click({ timeout: 3000 });
      await name.click();
      const dialog = page.getByRole("dialog");
      await page.keyboard.press("Escape");
      await expect.poll(() => name.evaluate((el) => el === document.activeElement)).toBe(true);
      await name.click();
      await page.setViewportSize({ width: 460, height: 629 });
      await expect.poll(() => name.count()).toBe(0);
      expect(await dialog.isVisible()).toBe(true);
      await dialog.getByRole("button", { name: "Back" }).click();
      await expect
        .poll(() =>
          page.locator(".send-review-name strong").evaluate((el) => el === document.activeElement),
        )
        .toBe(true);
    } finally {
      await page.close();
    }
  });

  // The line is this wide in frames of 344, 390 and 1280 px.
  it.each([
    ["10.123456789012345678", 298, false],
    ["10.123456789012345678", 344, false],
    ["10.123456789012345678", 418, false],
    ["9999999999.999999999999999999", 298, true],
    ["9999999999.999999999999999999", 344, true],
    ["9999999999.999999999999999999", 418, false],
  ])("sets %s on a %i px line smaller: %s", async (text, line, smaller) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 400 } });
    await page.setContent(
      `<!doctype html><title>${text}</title><style>${css}</style>` +
        `<div id="root" style="width:${line}px"></div>`,
    );
    await page.addScriptTag({ content: script });
    const read = () =>
      page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const figure = document.querySelector<HTMLElement>(".send-review__amount")!;
        const range = document.createRange();
        range.selectNodeContents(figure);
        const size = parseFloat(getComputedStyle(figure).fontSize);
        return { rows: range.getClientRects().length, smaller: size < 17 };
      });
    expect(await read()).toEqual({ rows: 1, smaller });
    // A frame resized under it is measured again.
    await page.locator("#root").evaluate((root, width) => (root.style.width = `${width}px`), 560);
    await expect.poll(read).toEqual({ rows: 1, smaller: false });
    await page.close();
  });
});
