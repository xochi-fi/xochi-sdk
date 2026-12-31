// @vitest-environment jsdom

/**
 * The real classic Trade tree that candidateDShell.browser.test.tsx holds to
 * computed-style parity (`test/fixtures/classic-trade-dom.json`), kept equal
 * to what Trade renders now: the widget's <main>, classic look in a staging
 * build, disconnected, on Swap and on Activity, image sources dropped. Fails
 * when the fixture is stale; `UPDATE_FIXTURES=1` rewrites the states that ran
 * and keeps the others.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderTrade, apiStub } from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget, WIDGET_LOOK } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 1 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/classic-trade-dom.json");
type State = "swap" | "activity";
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<State, string>;
const captured: Partial<Record<State, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    // Admitting the other look changes nothing for a frame that does not ask for it.
    embedPresentations: ["candidate-d"],
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
afterEach(() => {
  window.history.replaceState(null, "", previous);
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured })}\n`);
});

/**
 * The widget's <main> as the fixture keeps it: no image sources and no
 * inline style that loads one (the rail logos).
 */
const main = (): string => {
  const element = document.querySelector("main");
  if (!element) throw new Error("no <main>");
  const copy = element.cloneNode(true) as HTMLElement;
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  for (const styled of Array.from(copy.querySelectorAll<HTMLElement>("[style]")))
    if (styled.getAttribute("style")?.includes("url(")) styled.removeAttribute("style");
  return copy.outerHTML;
};

/**
 * What the comparison ignores, as the parity suite does not read it: React's
 * generated ids (renumbered by first appearance; they count across renders),
 * the order of a link's query parameters (the frame URL's own) and of a
 * tag's attributes (Chromium, which took the fixture, writes `style` before
 * the attributes React set after it; jsdom does not).
 */
const canonical = (html: string): string => {
  const ids = new Map<string, string>();
  return html
    .replace(/_r_[0-9a-z]+_/g, (id) => {
      if (!ids.has(id)) ids.set(id, `id${ids.size}`);
      return ids.get(id) ?? id;
    })
    .replace(/href="\?([^"]*)"/g, (_, query: string) => {
      const sorted = query.split("&amp;").sort().join("&amp;");
      return `href="?${sorted}"`;
    })
    .replace(/<([a-z][\w-]*)((?:\s[\w:-]+(?:="[^"]*")?)*)>/g, (_, tag: string, attrs: string) => {
      const sorted = (attrs.match(/\s[\w:-]+(?:="[^"]*")?/g) ?? []).sort().join("");
      return `<${tag}${sorted}>`;
    });
};

/** The frame URL the fixture was captured under (its links carry it). */
const FRAME = "/embed?look=classic&theme=dim&layout=full";
let previous = "";
beforeEach(() => {
  previous = window.location.href;
  window.history.replaceState(null, "", FRAME);
});

const check = (state: State): void => {
  captured[state] = main();
  if (!update) expect(canonical(captured[state])).toBe(canonical(stored[state]));
};

describe("classic Trade tree fixture", () => {
  it("matches Swap", async () => {
    expect(WIDGET_LOOK).toBe("classic");
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<Trade look={FULL_LOOK} />, { awaitOpening: false });
    check("swap");
  });

  it("mounts every surface in the first frame, with no lazy chunk behind it", async () => {
    // Classic and production keep static imports: Send and Activity are in
    // the tree, hidden, the moment Trade renders. Only Candidate D defers them.
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<Trade look={FULL_LOOK} />, { awaitOpening: false });
    const transfer = screen.getByRole("tab", { name: "Transfer" });
    const panel = document.getElementById(transfer.getAttribute("aria-controls") ?? "");
    expect(panel?.hasAttribute("hidden")).toBe(true);
    expect(panel?.querySelector('form[aria-label="Send"]')).not.toBeNull();
    expect(document.querySelector('.launch-txlog[aria-label="Transaction log"]')).not.toBeNull();
  });

  it("imports every top-level surface statically, so no build splits them", () => {
    // A dynamic import here ships as `import("./SwapPanel.js")` in dist
    // (preserveModules): a second chunk waterfall for every consumer, classic
    // included. Trade.tsx itself, since the test harness cannot see chunks.
    const source = readFileSync(join(process.cwd(), "src/pages/Trade.tsx"), "utf8");
    const surfaces = [
      "trade/SwapPanel",
      "send/SendPanel",
      "trade/BuyPanel",
      "offramp/PaymentAppSend",
      "components/AssetsStrip",
      "components/ActivityFeed",
      "components/PrivacyPanel",
      "components/StealthClaims",
    ];
    for (const surface of surfaces) {
      expect(source).toMatch(new RegExp(`^import \\{[^}]*\\} from "[^"]*${surface}\\.js";$`, "m"));
      expect(source).not.toMatch(new RegExp(`import\\(\\s*"[^"]*${surface}\\.js"`));
    }
  });

  it("matches Activity", async () => {
    // Captured while the route list had failed to load: the Swap panel behind
    // Activity shows the "Routes could not be loaded" state.
    vi.stubGlobal("fetch", apiStub({}, { serveDefaultCapabilities: false }));
    await renderTrade(<Trade look={FULL_LOOK} />, { awaitOpening: false });
    const bar = screen.getByRole("tablist", { name: "Widget sections" });
    await act(async () => {
      fireEvent.click(within(bar).getByRole("tab", { name: "Activity" }));
    });
    check("activity");
  });
});
