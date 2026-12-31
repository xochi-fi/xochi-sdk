/** Send's first line, under a finger: Send or Receive, what pays, and the names that open over them. */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const stylesheet = (file: string): string =>
  readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_, path: string) =>
    stylesheet(resolve(dirname(file), path)),
  );
const recorded = (name: string) =>
  JSON.parse(readFileSync(resolve(SRC, `test/fixtures/${name}.json`), "utf8")) as Record<
    string,
    string
  >;
const { transfer, sendQuote } = recorded("candidate-d-sweep-dom");
const { receiveStealth } = recorded("flow-states-dom");
const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) throw new Error("Playwright's Chromium is missing");

describe.skipIf(!available)("Send's first line", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser.close());

  const open = async (look: string, width: number, body = "") => {
    const page = await browser.newPage({ viewport: { width, height: 629 }, hasTouch: true });
    const attr = look === "classic" ? "" : ` data-look="${look}"`;
    await page.setContent(
      `<!doctype html><html${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0">${body}</body></html>`,
    );
    return page;
  };
  it("keeps Wallet named at 423 px without shrinking the word to zero", async () => {
    const page = await open("candidate-d", 423, transfer);
    const wallet = page.getByRole("button", { name: "Wallet", exact: true });
    const size = await wallet.evaluate(
      (el) => getComputedStyle(el.lastChild!.parentElement!).fontSize,
    );
    await page.close();
    expect(parseFloat(size)).toBeGreaterThan(0);
  });

  const frames = ["classic", "candidate-d"].flatMap((look) =>
    [344, 402, 460, 1280].map((width) => [look, width] as const),
  );

  it.each(frames)("takes 44 px of taps, none of the tabs', in %s at %i", async (look, width) => {
    const rows = [];
    for (const body of [transfer, receiveStealth, sendQuote]) {
      const page = await open(look, width, body);
      rows.push(
        await page.evaluate(() => {
          const hit = (x: number, y: number) =>
            document.elementFromPoint(x, y)?.closest("button, [role=tab]");
          return Array.from(document.querySelectorAll(".send-bar button")).map((button) => {
            const { x, y, width: across, height } = button.getBoundingClientRect();
            const [middle, centre] = [x + across / 2, y + height / 2];
            const reach = (step: number) => {
              let far = 0;
              while (hit(middle, centre + step * (far + 1)) === button) far++;
              return far;
            };
            const [up, down] = [reach(-1), reach(1)];
            const tabs = document.querySelector(".launch-screen > .widget-bar [role=tablist]")!;
            return {
              name: button.textContent!.trim(),
              tall: up + down + 1 >= 44,
              wide:
                across >= 44 &&
                hit(middle - 21.5, centre) === button &&
                hit(middle + 21.5, centre) === button,
              iconWidth: button.querySelector("svg")?.getBoundingClientRect().width,
              underTabs: centre - up >= tabs.getBoundingClientRect().bottom,
              box: [x, y, across, height],
            };
          });
        }),
      );
      await page.close();
    }
    const [send, receive, quote] = rows;
    expect(rows.flat().filter(({ tall, wide, underTabs }) => !tall || !wide || !underTabs)).toEqual(
      [],
    );
    // Neither word moves or grows when Receive is chosen.
    expect(send!.slice(0, 2).map(({ name }) => name)).toEqual(["Send", "Receive"]);
    expect(receive).toEqual(send!.slice(0, 2));
    const funding = send!.slice(2);
    expect(funding.map(({ name }) => name)).toEqual(["Wallet", "Stealth funds"]);
    expect(funding.map(({ box }) => box.slice(2))).toEqual([
      [width < 424 ? 44 : 86, 44],
      [123, 44],
    ]);
    expect(funding[0]!.iconWidth).toBe(18);
    expect(quote!.map(({ name }) => name)).toEqual(["Back to Send"]);
  });

  it.each([
    ["classic", 344],
    ["classic", 1280],
    ["candidate-d", 344],
    ["candidate-d", 1280],
  ])("lets no tap through the names in %s at %i", async (look, width) => {
    const page = await open(look, width, transfer);
    await page.evaluate(() =>
      document.addEventListener("click", ({ target }) => {
        document.title += (target as Element).closest("button")?.textContent ?? "";
      }),
    );
    const note = page.locator(".send-names__note");
    const names = note.locator(":scope > span");
    expect(await names.count()).toBe(5);
    // Each name, then the note's own upper edge, which may lie over a tab.
    for (const name of [...(await names.all()), null]) {
      await page.locator(".send-to > input").focus();
      await expect.poll(() => note.isVisible()).toBe(true);
      const { x, y, width, height } = (await (name ?? note).boundingBox())!;
      await page.touchscreen.tap(x + width / 2, name ? y + height / 2 : y + 3);
      await expect.poll(() => note.isVisible()).toBe(false);
      expect(await page.title()).toBe("");
    }
    const receive = (await page.getByRole("button", { name: "Receive" }).boundingBox())!;
    await page.touchscreen.tap(receive.x + receive.width / 2, receive.y + receive.height / 2);
    await expect.poll(() => page.title()).toBe("Receive");
    // A mouse on a mark still opens them.
    await page.locator(".send-names > .send-name").first().hover();
    expect(await note.isVisible()).toBe(true);
    await page.close();
  });
});
