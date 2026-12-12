// @vitest-environment jsdom

/**
 * Classic's wallet modal, RainbowKit's Connect dialog, kept in
 * `test/fixtures/classic-wallet-modal-dom.json` for embedFrame.browser.test.tsx,
 * which cannot mount the widget itself: with the host's ground, its
 * full-frame backdrop must not bring back the frame's rectangle. RainbowKit's
 * portal root (`[data-rk]`) after its theme variables' <style>, image sources
 * dropped. Classic's Connect wallet calls RainbowKit's `openConnectModal`
 * (SwapPanel's `connectWallet`); this calls the same inside the trade
 * harness's providers, so nothing reads the API and nothing is stubbed.
 * Fails when the fixture is stale; `UPDATE_FIXTURES=1` rewrites it.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { renderTrade } from "./harness.js";
import { configureWidget, WIDGET_LOOK } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 1 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/classic-wallet-modal-dom.json");
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as { connect: string };
const update = process.env.UPDATE_FIXTURES === "1";
let captured = "";

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  clearWalletSession();
});
afterAll(() => {
  if (update && captured !== "")
    writeFileSync(FIXTURE, `${JSON.stringify({ connect: captured })}\n`);
});

/** RainbowKit's portal root as the fixture keeps it: no image sources. */
function portal(): string {
  const dialog = screen.getByRole("dialog", { name: /connect a wallet/i });
  // RainbowKit portals its modal into a [data-rk] root of its own on <body>.
  const root =
    dialog.closest("body > [data-rk], body > div > [data-rk]") ?? dialog.closest("[data-rk]");
  if (!root || root.querySelector(".launch-screen")) throw new Error("no RainbowKit portal");
  const copy = root.cloneNode(true) as HTMLElement;
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  for (const styled of Array.from(copy.querySelectorAll<HTMLElement>("[style]")))
    if (styled.getAttribute("style")?.includes("url(")) styled.removeAttribute("style");
  // Its theme variables (the backdrop's colour among them) live in a <style>
  // in RainbowKit's provider root, around the app: kept beside the portal.
  const theme = document.querySelector("[data-rk] > style");
  if (!theme) throw new Error("no RainbowKit theme");
  return `${theme.outerHTML}${copy.outerHTML}`;
}

/** React's generated ids, renumbered by first appearance. */
const canonical = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_|:r[0-9a-z]+:/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

/** Classic's Connect wallet, as SwapPanel wires it. */
function ConnectWallet() {
  const { openConnectModal } = useConnectModal();
  return (
    <button type="button" onClick={openConnectModal}>
      Connect wallet
    </button>
  );
}

describe("classic wallet modal fixture", () => {
  it("matches the Connect dialog classic opens", async () => {
    expect(WIDGET_LOOK).toBe("classic");
    await renderTrade(<ConnectWallet />);
    const connect = await screen.findByRole("button", { name: "Connect wallet" }, WAIT);
    await act(async () => {
      fireEvent.click(connect);
    });
    await screen.findByRole("dialog", { name: /connect a wallet/i }, WAIT);
    captured = portal();
    if (!update) expect(canonical(captured)).toBe(canonical(stored.connect));
  });
});
