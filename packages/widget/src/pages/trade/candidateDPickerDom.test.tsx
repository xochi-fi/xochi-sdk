// @vitest-environment jsdom

/**
 * The Candidate D token picker as the real SwapPanel opens it, kept in
 * `test/fixtures/candidate-d-picker-dom.json` for the Chromium layout suite
 * (candidateDPicker.browser.test.tsx), which cannot mount the widget. Fails
 * when the fixture is stale; `UPDATE_FIXTURES=1 npx vitest run
 * src/pages/trade/candidateDPickerDom.test.tsx` rewrites the states that ran
 * and keeps the others.
 *
 * States (connected, a USDC balance on every network): the From token step;
 * its USDC network step, also after a refused copy; the To USDC network step with Transfer possible on
 * Base; the network-only step with zk.money (TokenPicker in chain mode, as a
 * fixed token or zk.money opens it).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { SelectableChainId } from "@xochi/client";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { SwapPanelD } from "../../test/SwapPanelD.js";
import { TokenPicker } from "../../components/TokenPicker.js";
import { PreferencesContext } from "../../hooks/usePreferences.js";
import { findTokenBySymbol } from "./config.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 2 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/candidate-d-picker-dom.json");
type State = "from-token" | "from-network" | "to-network" | "chain" | "one-network" | "refused";
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Partial<Record<State, string>>;
const captured: Partial<Record<State, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

beforeEach(() => intentAPI.clearQuoteCache());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

const picker = (): string => {
  const element = document.querySelector(".cd-picker");
  if (!element) throw new Error("no picker");
  return element.outerHTML;
};
/**
 * React's generated ids renumbered by first appearance: they count every
 * useId in the tree, so an unrelated component gaining one shifts them all.
 */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

const check = (state: State): void => {
  captured[state] = picker();
  if (!update) expect(withIds(captured[state])).toBe(withIds(stored[state] ?? ""));
};

const open = async (button: string, title: string): Promise<HTMLElement> => {
  vi.stubGlobal("fetch", apiStub({}));
  await renderTrade(<SwapPanelD onTransfer={() => undefined} />, {
    connected: true,
    walletChainId: 8453,
    tokenBalance: 125_430_000n,
  });
  // Balances read, so the rows carry them.
  await screen.findAllByText(
    // The balance line's word is its own span (a phone shows the coin and the amount).
    (_, el) =>
      el?.matches(".cd-balance > span") === true && el.textContent === "Balance: 125.43 USDC",
    {},
    WAIT,
  );
  fireEvent.click(screen.getByRole("button", { name: button }));
  return screen.findByRole("dialog", { name: title }, WAIT);
};

describe("Candidate D picker fixture", () => {
  it("matches the From token step", async () => {
    await open("USDC on Base - Change token", "Select Token, From");
    check("from-token");
  });

  it("matches the From network step", async () => {
    const dialog = await open("USDC on Base - Change token", "Select Token, From");
    fireEvent.click(within(dialog).getByRole("gridcell", { name: /^USDC,/ }));
    await screen.findByRole("dialog", { name: "Select Network, From" }, WAIT);
    check("from-network");
  });

  it("matches the From network step after a refused copy", async () => {
    const dialog = await open("USDC on Base - Change token", "Select Token, From");
    vi.stubGlobal("navigator", {
      ...navigator,
      clipboard: { writeText: () => Promise.reject(new Error("refused")) },
    });
    fireEvent.click(within(dialog).getByRole("gridcell", { name: /^USDC,/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy address, USDC Base" }, WAIT));
    await within(dialog).findByText(/^Copy failed/, {}, WAIT);
    check("refused");
  });

  it("matches the To network step, with Transfer possible", async () => {
    const dialog = await open("USDC on Arbitrum - Change token", "Select Token, To");
    fireEvent.click(within(dialog).getByRole("gridcell", { name: /^USDC,/ }));
    within(dialog).getByRole("gridcell", { name: /^Base, Transfer possible/ });
    check("to-network");
  });

  it("matches the network-only step", () => {
    const chains = [1, 8453, 42161, 10] as SelectableChainId[];
    const tokensByChain = new Map(
      chains.map((chainId) => [chainId, [findTokenBySymbol(chainId, "USDC")!]] as const),
    );
    render(
      <TokenPicker
        open
        mode="chain"
        side="To"
        onClose={() => undefined}
        onSelect={() => undefined}
        onChainSelect={() => undefined}
        chainIds={chains}
        tokensByChain={tokensByChain}
        classify={() => ({ state: "available" })}
        chainBlockedReason={(chainId) =>
          chainId === 10 ? "Optimism is not available as a receive network." : null
        }
        selectedToken={findTokenBySymbol(42161, "USDC")}
      />,
    );
    check("chain");
  });

  it("matches a held token on one network, between one on two and one that can't be picked", () => {
    const [eth, base] = [1, 8453] as SelectableChainId[] as [SelectableChainId, SelectableChainId];
    const on = (chainId: SelectableChainId, symbol: string) => findTokenBySymbol(chainId, symbol)!;
    const live = (price: number) => ({ price, updatedAt: 0 });
    render(
      <PreferencesContext
        value={{
          preferences: { country: "CH", locale: "en-US", currency: "CHF" },
          lang: "en-US",
        }}
      >
        <TokenPicker
          open
          side="From"
          onClose={() => undefined}
          onSelect={() => undefined}
          chainIds={[eth, base]}
          tokensByChain={
            new Map([
              [eth, [on(eth, "USDC"), on(eth, "USDT"), on(eth, "DAI")]],
              [base, [on(base, "USDC")]],
            ])
          }
          classify={(token) =>
            token.symbol === "DAI"
              ? { state: "unsupported", reason: "No route." }
              : { state: "available" }
          }
          wallet={{
            readBalanceOf: (chainId, address) =>
              address === on(eth, "DAI").address
                ? 12n * 10n ** 18n
                : chainId === eth
                  ? 99_999_999_000_000n
                  : null,
            livePrices: { USDC: live(1), USDT: live(1), DAI: live(1), ZCHF: live(1.1) },
            isLoading: false,
            isError: false,
          }}
        />
      </PreferencesContext>,
    );
    check("one-network");
  });
});
