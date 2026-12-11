/**
 * The classic token picker (TokenSearchModal) in Playwright Chromium with the
 * shipped stylesheet, in a frame taller than the part of it the host shows.
 * On Trade at 390x550 the frame is 713 px tall and the page is scrolled to
 * reach the To token, so a picker covering the whole frame put Close above
 * the screen. With the host's `--host-viewport-top/bottom` insets (widget-lib
 * `viewport` option) the picker covers only the visible part: Close, the
 * search and, after scrolling the list, the last row are all on screen, and
 * the frame's own document never scrolls. Without the insets it still covers
 * the whole frame. Candidate D's picker is checked by
 * candidateDPicker.browser.test.tsx.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SelectableChainId } from "@xochi/client";
import type { Token } from "../types/intent.js";
import { TokenSearchModal } from "./TokenSearchModal.js";

// Server rendering has no portal target; render the modal in place.
vi.mock("react-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-dom")>()),
  createPortal: (children: unknown) => children,
}));

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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
  throw new Error("Playwright's Chromium is missing; CI must run the classic picker suite");
}

const BASE = 8453;
const chainIds = [1, BASE, 42161, 10, 137] as const satisfies readonly SelectableChainId[];
const tokens: Token[] = Array.from({ length: 12 }, (_, index) => ({
  address: `0x${String(index + 1).padStart(40, "0")}`,
  symbol: `TK${index}`,
  name: `Token ${index}`,
  decimals: 18,
  chainId: BASE,
}));

const modal = (): string =>
  renderToStaticMarkup(
    <TokenSearchModal
      open
      onClose={() => {}}
      onSelect={() => {}}
      chainIds={chainIds}
      tokensByChain={new Map([[BASE, tokens]])}
      initialChainId={BASE}
      classify={() => ({ state: "available" })}
      portalTarget={{ ownerDocument: { body: {} } } as unknown as HTMLElement}
    />,
  );

/** Trade's frame at 390x550 (713 px tall) and a desktop frame (800x691). */
const FRAMES = [
  { name: "phone", width: 374, height: 713 },
  { name: "desktop", width: 800, height: 691 },
] as const;

/**
 * Visible parts of the frame: the page scrolled to the To token (171 px of
 * the frame above the screen, 44 px under the sticky header), the page at
 * the top (215 px below the screen), and the whole frame.
 */
const INSETS = [
  { top: 215, bottom: 0 },
  { top: 0, bottom: 215 },
  { top: 0, bottom: 0 },
] as const;

describe.skipIf(!available)("classic token picker in a partly visible frame", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));
  const html = modal();

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it("renders the modal markup", () => {
    expect(html).toContain('class="token-search-modal"');
    expect(html).toContain("token-search-close");
    expect(html).toContain("TK11");
  });

  it.each(FRAMES.flatMap((frame) => INSETS.map((inset) => ({ ...frame, ...inset }))))(
    "keeps Close, search and the last row in view ($name, top $top, bottom $bottom)",
    async ({ width, height, top, bottom }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        reducedMotion: "reduce",
      });
      const tab = await context.newPage();
      await tab.setContent(
        `<!doctype html><html style="--host-viewport-top:${top}px;--host-viewport-bottom:${bottom}px">` +
          `<head><style>${css}</style></head><body style="margin:0">` +
          `<main style="height:${height}px"></main>${html}</body></html>`,
      );
      const result = await tab.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const list = document.querySelector(".token-search-list") as HTMLElement;
        list.scrollTop = list.scrollHeight;
        const rows = document.querySelectorAll(".token-search-row");
        const last = rows[rows.length - 1]!.getBoundingClientRect();
        return {
          modal: { top: box(".token-search-modal").top, bottom: box(".token-search-modal").bottom },
          content: {
            top: box(".token-search-content").top,
            bottom: box(".token-search-content").bottom,
          },
          close: box(".token-search-close"),
          search: box(".token-search-tokens .token-search-input"),
          last: { top: last.top, bottom: last.bottom },
          listScrolls: list.scrollHeight > list.clientHeight,
          pageScroll: document.documentElement.scrollHeight - window.innerHeight,
        };
      });
      const visible = { top, bottom: height - bottom };
      const inView = (edge: { top: number; bottom: number }) =>
        edge.top >= visible.top - 0.5 && edge.bottom <= visible.bottom + 0.5;

      expect(result.modal.top).toBeCloseTo(visible.top, 0);
      expect(result.modal.bottom).toBeCloseTo(visible.bottom, 0);
      expect(inView(result.content)).toBe(true);
      expect(inView(result.close)).toBe(true);
      expect(inView(result.search)).toBe(true);
      expect(inView(result.last)).toBe(true);
      expect(result.pageScroll).toBeLessThanOrEqual(0);
      await context.close();
    },
  );
});
