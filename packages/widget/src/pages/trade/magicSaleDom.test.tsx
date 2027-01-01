// @vitest-environment jsdom

/**
 * A quoted firm MAGIC sale in the Candidate D look, as Trade renders it, kept
 * in `test/fixtures/magic-sale-dom.json` for the phone fit check
 * (`test/phoneFit.browser.test.tsx`). Its own file: long-tail sales are a host
 * setting, and the sweep's other pages are recorded without it.
 * `UPDATE_FIXTURES=1 npx vitest run src/pages/trade/magicSaleDom.test.tsx`
 * rewrites it.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { configureWidget } from "../../config.js";
import { testBudget, WAIT } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { ARBITRUM, DEPLOYMENT, capabilities, sale } from "../../test/magicSaleFixture.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderAfterPublicSwitch } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/magic-sale-dom.json");

/** React's ids renumbered by first appearance (they count every useId). */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

it("matches a quoted MAGIC sale", async () => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    longTailOriginsLive: true,
    longTailDeployment: DEPLOYMENT,
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
  const answer = apiStub({
    "/api/capabilities": { body: capabilities },
    "/api/intent/quote": { answer: sale },
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await answer(input, init);
    // The client reads the quote contract's version off the answer's address.
    Object.defineProperty(response, "url", { value: String(input) });
    return response;
  });
  await renderAfterPublicSwitch(<Trade look={FULL_LOOK} />, {
    connected: true,
    walletChainId: ARBITRUM,
    tokenBalance: 1_000n * 10n ** 18n,
  });
  fireEvent.click(document.querySelector<HTMLButtonElement>("button.cd-token")!);
  const picker = await screen.findByRole("dialog", { name: /^Select Token/ }, WAIT);
  fireEvent.click(await within(picker).findByRole("gridcell", { name: /^MAGIC, / }, WAIT));
  fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "100" } });
  await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
  await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);

  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  const page = copy.innerHTML
    .replace(/New quote in \d+s/g, "New quote in 30s")
    .replace(/↻ \d+s/g, "↻ 30s")
    .replace(/<span aria-hidden="true">\d+s<\/span>/g, '<span aria-hidden="true">30s</span>')
    .replace(/New (quote|price) in \d+ seconds?/g, "New $1 in 30 seconds")
    .replace(/stroke-dasharray="[\d.]+ 28.3"/g, 'stroke-dasharray="20.00 28.3"');
  if (process.env.UPDATE_FIXTURES === "1")
    writeFileSync(FIXTURE, `${JSON.stringify({ quoted: page }, null, 2)}\n`);
  else expect(withIds(page)).toBe(withIds(JSON.parse(readFileSync(FIXTURE, "utf8")).quoted));
});
