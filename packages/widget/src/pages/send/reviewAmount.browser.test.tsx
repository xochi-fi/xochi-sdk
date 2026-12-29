/** The review's figure in Chromium: set smaller only where its line cannot hold it. */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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
          createRoot(document.getElementById("root")).render(document.title.endsWith(".money") ? <Quote/> :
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
      write: false,
      format: "iife",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    script = built.outputFiles[0]?.text ?? "";
  }, 120_000);
  afterAll(async () => browser?.close());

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
