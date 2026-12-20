// @vitest-environment jsdom

/**
 * The frame opens on its URL parameters (xochi-widget#21).
 *
 * Rendered through the real panel and provider stack: the parameters are read
 * from `window.location` at mount, exactly as on /embed. What must stay true:
 *   - valid parameters set the opening chains, tokens, amount and settlement;
 *   - parameters the frame cannot honour are ignored, with no error on screen;
 *   - a pair the fallback matrix could not judge, refused once the live matrix
 *     answers, goes back to the default route instead of opening on a refusal.
 * The parsing and resolution rules themselves are pinned in embedParams.test.ts.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { connect, disconnect } from "@wagmi/core";
import { renderTrade, apiStub } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { STEALTH_SETUP_CONFIRM } from "./settlementCopy.js";
import { TIMEOUTS } from "../../config.js";
import { WALLET_DECLINED } from "../../lib/signFailure.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { SIMPLE_ACCOUNT_FACTORY, TRON_CHAIN_ID, type SelectableChainId } from "@xochi/client";
import { findTokenBySymbol } from "./config.js";
import { quoteWire } from "../../test/intentHarness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

/** The worker's `/api/capabilities` envelope for a live matrix. */
const LIVE_CHAIN_IDS = [1, 10, 8453, 42161] as const;
const capabilityToken = (
  symbol: string,
  chainIds: readonly SelectableChainId[] = LIVE_CHAIN_IDS,
  roles: readonly string[] = ["origin", "destination"],
) => {
  const deployments = chainIds.flatMap((chainId) => {
    const token = findTokenBySymbol(chainId, symbol);
    return token ? [[chainId, token] as const] : [];
  });
  const first = deployments[0]?.[1];
  if (!first) throw new Error(`${symbol} has no configured deployment`);
  return {
    symbol,
    roles,
    decimals: first.decimals,
    addresses: Object.fromEntries(deployments.map(([chainId, token]) => [chainId, token.address])),
  };
};

const liveCapabilities = (pairs: { from: string; to: string }[]) => {
  const tokenPairs = [{ from: "USDC", to: "USDC" }, ...pairs];
  return {
    source: "live",
    capabilities: {
      cross_chain_only: true,
      chains: LIVE_CHAIN_IDS.map((chain_id) => ({
        chain_id,
        chain_name:
          chain_id === 1
            ? "Ethereum"
            : chain_id === 10
              ? "Optimism"
              : chain_id === 8453
                ? "Base"
                : "Arbitrum",
        vm_type: "evm",
        ...(chain_id === 1 || chain_id === 8453
          ? { stealth_factory_address: SIMPLE_ACCOUNT_FACTORY }
          : {}),
      })),
      tokens: [capabilityToken("USDC"), capabilityToken("USDT")],
      routes: tokenPairs.flatMap(({ from, to }) =>
        LIVE_CHAIN_IDS.flatMap((fromChainId) =>
          LIVE_CHAIN_IDS.filter((toChainId) => toChainId !== fromChainId).map((toChainId) => ({
            origin: { chain_id: fromChainId, token: from },
            destination: { kind: "chain", chain_id: toChainId, token: to },
            privacy_modes:
              toChainId === 1 || toChainId === 8453 ? ["public", "stealth"] : ["public"],
          })),
        ),
      ),
      stealth_chains: [8453, 1],
    },
  };
};

const SELECTOR_CAPABILITIES = {
  source: "live",
  capabilities: {
    cross_chain_only: true,
    chains: [
      { chain_id: 1, chain_name: "Ethereum", vm_type: "evm" },
      { chain_id: 8453, chain_name: "Base", vm_type: "evm" },
      { chain_id: 42161, chain_name: "Arbitrum", vm_type: "evm" },
      { chain_id: TRON_CHAIN_ID, chain_name: "Tron", vm_type: "tvm" },
    ],
    tokens: [
      capabilityToken("USDC", [8453, 42161]),
      capabilityToken("DAI", [1], ["destination"]),
      capabilityToken("USDT", [TRON_CHAIN_ID], ["destination"]),
      capabilityToken("WETH", [8453, 42161], ["destination"]),
    ],
    routes: [
      {
        origin: { chain_id: 8453, token: "USDC" },
        destination: { kind: "chain", chain_id: 42161, token: "USDC" },
        privacy_modes: ["public"],
      },
      {
        origin: { chain_id: 8453, token: "USDC" },
        destination: { kind: "chain", chain_id: 1, token: "DAI" },
        privacy_modes: ["public"],
      },
      {
        origin: { chain_id: 8453, token: "USDC" },
        destination: { kind: "chain", chain_id: TRON_CHAIN_ID, token: "USDT" },
        privacy_modes: ["public"],
      },
    ],
  },
};

/** Load the frame URL the way a host would, then mount the panel. */
async function openFrame(
  search: string,
  pairs: { from: string; to: string }[],
  connected = false,
  onWalletRpc?: (method: string) => void,
) {
  window.history.replaceState({}, "", `/embed${search}`);
  vi.stubGlobal(
    "fetch",
    apiStub({ "/api/capabilities": { body: liveCapabilities(pairs) } }, { onWalletRpc }),
  );
  return renderTrade(<SwapPanel />, {
    connected,
    automaticRoute: true,
    walletChainId: connected ? 8453 : undefined,
    tokenBalance: connected ? 10n ** 12n : undefined,
  });
}

const submitButton = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(".submit-btn");
  if (!button) throw new Error("submit button not rendered");
  return button;
};

/** [send, receive] token symbols, read off the selector buttons. */
const tokens = (): string[] =>
  screen
    .getAllByRole("button", { name: / - Change token$/ })
    .map((b) => b.getAttribute("aria-label")?.replace(" - Change token", "") ?? "");

/** [send, receive] chain names, read off the chain badges. */
const chains = (): string[] =>
  screen
    .getAllByRole("button", { name: /^On .* - Change network$/ })
    .map((b) => b.getAttribute("aria-label")?.replace(/^On (.*) - Change network$/, "$1") ?? "");

const payAmount = (): string =>
  (document.getElementById("swap-pay-amount") as HTMLInputElement | null)?.value ?? "";

const pressed = (name: RegExp): string | null =>
  screen.getByRole("button", { name }).getAttribute("aria-pressed");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
  window.history.replaceState({}, "", "/");
});

describe("route liquidity ceiling (Riddler#1601)", () => {
  /** Quotes decline with `hint` until the amount is at or under `ceilingUnits`. */
  const ceilingStub = (hint: string, ceilingUnits: bigint, quoted: string[]) => {
    const fallbackFetch = apiStub({ "/api/capabilities": { body: liveCapabilities([]) } });
    return (input: string, init?: RequestInit) => {
      if (!input.includes("/api/intent/quote")) return fallbackFetch(input, init);
      const body = JSON.parse(String(init?.body)) as { from_amount: string };
      quoted.push(body.from_amount);
      if (BigInt(body.from_amount) <= ceilingUnits) {
        return Promise.resolve(Response.json(quoteWire({ from_amount: body.from_amount })));
      }
      return Promise.resolve(
        Response.json(
          quoteWire({
            can_solve: false,
            error: "Not enough liquidity. Up to ~$250 on this route.",
            error_category: "no_liquidity",
          }),
          { headers: { "X-Xochi-Liquidity-Hint-USD": hint } },
        ),
      );
    };
  };

  it("Use $X re-quotes at what the route takes", async () => {
    const quoted: string[] = [];
    vi.stubGlobal("fetch", ceilingStub("250", 250_000_000n, quoted));
    window.history.replaceState({}, "", "/embed?toChain=42161&settlement=public&amount=400");
    await renderTrade(<SwapPanel />, { automaticRoute: true });

    const use = await screen.findByRole("button", { name: "Use $250" }, WAIT);
    expect(screen.getByText("Up to ~$250 on this route.")).toBeTruthy();
    // One short line, and never a privacy-mode switch.
    const notice = use.closest(".error-display");
    expect(notice?.textContent).not.toMatch(/public|stealth|private|try a smaller/i);

    fireEvent.click(use);
    await waitFor(() => expect(payAmount()).toBe("250"), WAIT);
    await waitFor(() => expect(quoted.at(-1)).toBe("250000000"), WAIT);
    await waitFor(() => expect(screen.queryByText(/on this route\./)).toBeNull(), WAIT);
  });

  it("at 0 says the route takes nothing, with no button", async () => {
    vi.stubGlobal("fetch", ceilingStub("0", 0n, []));
    window.history.replaceState({}, "", "/embed?toChain=42161&settlement=public&amount=25");
    await renderTrade(<SwapPanel />, { automaticRoute: true });
    await screen.findByText("No liquidity on this route. Try later.", {}, WAIT);
    expect(screen.queryByRole("button", { name: /^Use \$/ })).toBeNull();
  });
});

describe("frame URL parameters", () => {
  it("offers the current quote failure code and clears it on retry or replacement", async () => {
    const code = "0123456789abcdef0123456789abcdef";
    const replacementCode = "ffeeddccbbaa00998877665544332211";
    const retry = Promise.withResolvers<Response>();
    const staleStarted = Promise.withResolvers<void>();
    const stale = Promise.withResolvers<Response>();
    const fallbackFetch = apiStub({ "/api/capabilities": { body: liveCapabilities([]) } });
    let answer = Promise.resolve(
      Response.json(
        { error: "Quote failed" },
        {
          status: 500,
          headers: { "X-Xochi-Support-Code": code },
        },
      ),
    );
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
      if (!input.includes("/api/intent/quote")) return fallbackFetch(input, init);
      if (JSON.parse(String(init?.body)).from_amount === "28000000") {
        staleStarted.resolve();
        return stale.promise;
      }
      return answer;
    });
    window.history.replaceState({}, "", "/embed?toChain=42161&settlement=public&amount=25");
    await renderTrade(<SwapPanel />, { automaticRoute: true });

    const field = await screen.findByRole<HTMLInputElement>(
      "textbox",
      { name: "Support code" },
      WAIT,
    );
    expect(field.value).toBe(code);
    const reports: RequestInit[] = [];
    const quoteFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (!url.endsWith("/api/bug-reports")) return quoteFetch(url, init);
      reports.push(init!);
      return Promise.resolve(new Response(null, { status: reports.length === 1 ? 503 : 201 }));
    });
    // Two steps (item 531): the first click only opens the sheet.
    const report = screen.getByRole("button", { name: "Report a bug" });
    fireEvent.click(report);
    expect(reports).toHaveLength(0);
    const send = within(screen.getByRole("dialog", { name: "Report a bug" })).getByRole("button", {
      name: "Send",
    });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(reports).toHaveLength(1);
    fireEvent.click(await screen.findByRole("button", { name: "Retry report" }));
    await screen.findByText("Report received.");
    expect(reports[1]).toEqual(
      expect.objectContaining({
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        body: reports[0].body,
      }),
    );
    expect(JSON.parse(String(reports[0].body))).toEqual({
      submission_id: expect.any(String),
      widget: { screen: "quote_failed", look: "classic", viewport: "regular" },
      support_code: code,
    });
    const copyButton = () => screen.getByRole("button", { name: "Copy support code" });
    fireEvent.click(copyButton());
    await screen.findByText("Support code selected. Copy it manually.", {}, WAIT);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(code.length);

    answer = retry.promise;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("textbox", { name: "Support code" })).toBeNull();
    const decline = quoteWire({
      can_solve: false,
      error: "No fill",
      error_category: "no_liquidity",
      max_order_usd: 263.18,
    });
    await act(async () => {
      retry.resolve(
        Response.json(decline, {
          headers: {
            "X-Xochi-Support-Code": replacementCode,
            "X-Xochi-Liquidity-Hint-USD": "250",
          },
        }),
      );
    });
    const replacement = await screen.findByRole<HTMLInputElement>(
      "textbox",
      { name: "Support code" },
      WAIT,
    );
    expect(replacement.value).toBe(replacementCode);
    expect(screen.getByText("Up to ~$250 on this route.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use $250" })).toBeTruthy();

    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      fireEvent.click(copyButton());
      await screen.findByText("Support code copied.", {}, WAIT);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(replacementCode);
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }

    // Older servers omit the header; invalid headers also leave the decline usable.
    const amount = document.getElementById("swap-pay-amount") as HTMLInputElement;
    const headersByAmount: HeadersInit[] = [{ "X-Xochi-Support-Code": code.toUpperCase() }, {}];
    for (const [index, headers] of headersByAmount.entries()) {
      const response = Response.json(decline, { headers });
      answer = Promise.resolve(response);
      fireEvent.change(amount, { target: { value: String(26 + index) } });
      expect(screen.queryByRole("button", { name: "Copy support code" })).toBeNull();
      await waitFor(() => expect(response.bodyUsed).toBe(true), WAIT);
      await screen.findByText("Not enough liquidity for this route", {}, WAIT);
      expect(screen.queryByRole("textbox", { name: "Support code" })).toBeNull();
      expect(screen.queryByText(/on this route\./)).toBeNull();
      expect(screen.queryByRole("button", { name: /^Use \$/ })).toBeNull();
      expect(screen.queryByText(/263\.18/)).toBeNull();
    }
    fireEvent.change(amount, { target: { value: "28" } });
    await staleStarted.promise;
    const latest = Response.json(decline);
    answer = Promise.resolve(latest);
    fireEvent.change(amount, { target: { value: "29" } });
    await waitFor(() => expect(latest.bodyUsed).toBe(true), WAIT);
    await act(async () => {
      stale.resolve(Response.json(decline, { headers: { "X-Xochi-Support-Code": code } }));
    });
    expect(screen.queryByRole("button", { name: "Copy support code" })).toBeNull();
    expect(window.location.href).not.toContain(code);
    expect(window.location.href).not.toContain(replacementCode);
  });

  it("open the panel on the requested route, amount and settlement", async () => {
    await openFrame("?fromChain=10&toChain=1&sell=usdt&amount=250&settlement=stealth", [
      { from: "USDT", to: "USDC" },
    ]);

    await waitFor(() => expect(tokens()).toEqual(["USDT", "USDC"]), WAIT);
    expect(chains()).toEqual(["Optimism", "Ethereum"]);
    expect(payAmount()).toBe("250");
    // Explicit Stealth remains selected while capability/setup fixes are pending.
    await waitFor(() => expect(pressed(/^Stealth/)).toBe("true"), WAIT);
    expect(pressed(/^Public/)).toBe("false");
  });

  it("opens Base stealth once the live matrix answers", async () => {
    await openFrame("?fromChain=1&toChain=8453&settlement=stealth", []);

    await waitFor(() => expect(pressed(/^Stealth/)).toBe("true"), WAIT);
    expect(chains()).toEqual(["Ethereum", "Base"]);
    expect(pressed(/^Public/)).toBe("false");
  });

  it("ignores invalid route fields without downgrading explicit Stealth", async () => {
    await openFrame("?fromChain=999&toChain=10&sell=DOGE&amount=abc&settlement=stealth", []);

    await waitFor(() => expect(tokens()).toEqual(["USDC", "USDC"]), WAIT);
    // The destination is kept and Stealth stays selected with its destination fix.
    expect(chains()).toEqual(["Base", "Optimism"]);
    expect(payAmount()).toBe("");
    expect(pressed(/^Stealth/)).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drop a pair the live matrix refuses once it answers", async () => {
    // The static fallback carries no typed routes, so USDT -> USDC cannot be
    // judged at mount; the live route list then omits it.
    await openFrame("?sell=USDT&amount=40", []);

    await waitFor(() => expect(tokens()).toEqual(["USDC", "USDC"]), WAIT);
    expect(chains()).toEqual(["Base", "Arbitrum"]);
    // The amount was 40 USDT; it does not carry over to a different coin.
    expect(payAmount()).toBe("");
    expect(screen.queryByText("Route not supported")).toBeNull();
  });

  it("honors a cold-load buy preset when the fallback route offers different privacy", async () => {
    window.history.replaceState({}, "", "/embed?toChain=1&buy=DAI");
    const live = liveCapabilities([]);
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/capabilities": {
          body: {
            ...live,
            capabilities: {
              ...live.capabilities,
              tokens: [...live.capabilities.tokens, capabilityToken("DAI", [1], ["destination"])],
              routes: [
                ...live.capabilities.routes,
                {
                  origin: { chain_id: 8453, token: "USDC" },
                  destination: { kind: "chain", chain_id: 1, token: "DAI" },
                  privacy_modes: ["public"],
                },
              ],
            },
          },
        },
      }),
    );
    await renderTrade(<SwapPanel />, { automaticRoute: true });
    await waitFor(() => expect(tokens()[1]).toBe("DAI"), WAIT);
    expect(pressed(/^Public/)).toBe("true");
  });

  it.each([false, true])(
    "defaults an eligible route based on wallet connection (connected: %s)",
    async (connected) => {
      const prompts: string[] = [];
      await openFrame("", [], connected, (method) => prompts.push(method));
      await waitFor(() => expect(pressed(connected ? /^Stealth/ : /^Public/)).toBe("true"), WAIT);
      expect(window.location.search).toBe("");
      await waitFor(() => expect(chains()).toEqual(["Base", "Ethereum"]), WAIT);
      expect(
        prompts.filter((method) => method === "personal_sign" || method === "eth_sign"),
      ).toEqual([]);
      // Key setup waits for the swap action itself: no setup button of its own.
      expect(screen.queryByRole("button", { name: /Set up Stealth/ })).toBeNull();
    },
  );

  it("preserves an explicit Public preference on an eligible route", async () => {
    const { config } = await openFrame("?toChain=1&settlement=public", []);
    await waitFor(
      () =>
        expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Stealth/ }).disabled).toBe(
          false,
        ),
      WAIT,
    );
    expect(pressed(/^Public/)).toBe("true");
    expect(chains()).toEqual(["Base", "Ethereum"]);
    await act(async () => {
      await connect(config, { connector: config.connectors[0] });
    });
    expect(pressed(/^Public/)).toBe("true");
    await act(async () => {
      await disconnect(config);
    });
    expect(pressed(/^Public/)).toBe("true");
  });

  it("defaults a newly selected eligible route to Stealth until Public is chosen", async () => {
    await openFrame("?toChain=42161", [], true);
    const chooseDestination = async (current: string, next: string): Promise<void> => {
      fireEvent.click(screen.getByRole("button", { name: `On ${current} - Change network` }));
      const dialog = await screen.findByRole(
        "dialog",
        { name: /^Select network for (Pay|Receive)$/ },
        WAIT,
      );
      const option = await waitFor(() => {
        const row = within(dialog).getByRole("button", { name: new RegExp(`^${next}\\b`) });
        expect(row.getAttribute("aria-disabled")).not.toBe("true");
        return row;
      }, WAIT);
      fireEvent.click(option);
    };
    await chooseDestination("Arbitrum", "Ethereum");
    await waitFor(() => expect(pressed(/^Stealth/)).toBe("true"), WAIT);
    fireEvent.click(screen.getByRole("button", { name: /^Public/ }));
    await chooseDestination("Ethereum", "Arbitrum");
    await chooseDestination("Arbitrum", "Ethereum");
    expect(pressed(/^Public/)).toBe("true");
  });

  it("opens connected on Stealth, untouched, with no setup step or pre-prompt", async () => {
    window.history.replaceState({}, "", "/embed?toChain=1");
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": { body: liveCapabilities([]) } }));
    await renderTrade(<SwapPanel />, { connected: true, walletChainId: 8453 });
    // No click: Stealth is the frame's own default on a route that serves it.
    await waitFor(() => expect(pressed(/^Stealth/)).toBe("true"), WAIT);
    await waitFor(() => expect(submitButton().textContent).toBe("Enter amount"), WAIT);
    expect(screen.getByText("Recipient hidden, amount visible")).toBeTruthy();
    expect(screen.queryByText(/Set up Stealth/)).toBeNull();
    expect(screen.queryByText(/Sign once/)).toBeNull();
  });

  it("switches to the origin chain before asking for Stealth key setup", async () => {
    window.history.replaceState({}, "", "/embed?toChain=1");
    const prompts: string[] = [];
    vi.stubGlobal(
      "fetch",
      apiStub(
        { "/api/capabilities": { body: liveCapabilities([]) } },
        { onWalletRpc: (method) => prompts.push(method) },
      ),
    );
    await renderTrade(<SwapPanel />, {
      connected: true,
      walletChainId: 1,
      tokenBalance: 10n ** 12n,
    });
    fireEvent.change(document.getElementById("swap-pay-amount") as HTMLInputElement, {
      target: { value: "25" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Switch to Base" }, WAIT));
    await waitFor(() => expect(submitButton().textContent).toMatch(/^(Bridge|Swap) USDC/), WAIT);
    expect(submitButton().disabled).toBe(false);
    expect(pressed(/^Stealth/)).toBe("true");
    expect(prompts.filter((method) => method === "personal_sign" || method === "eth_sign")).toEqual(
      [],
    );
  });

  it("keeps Stealth after rejected setup and quotes only after an explicit retry provides keys", async () => {
    window.history.replaceState({}, "", "/embed?toChain=1");
    const bodies: Record<string, unknown>[] = [];
    let rejectSetup = true;
    vi.stubGlobal(
      "fetch",
      apiStub(
        {
          "/api/capabilities": { body: liveCapabilities([]) },
          "/api/intent/quote": {
            answer: (request) => {
              if (typeof request !== "object" || request === null)
                throw new Error("quote body missing");
              bodies.push({ ...request });
              return quoteWire({
                can_solve: false,
                error: "No fill available",
                error_category: "no_liquidity",
              });
            },
          },
        },
        {
          walletError: (method) =>
            rejectSetup && (method === "personal_sign" || method === "eth_sign")
              ? { code: 4001, message: "User rejected the request." }
              : undefined,
        },
      ),
    );
    await renderTrade(<SwapPanel />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 10n ** 12n,
    });
    await waitFor(() => expect(pressed(/^Stealth/)).toBe("true"), WAIT);
    fireEvent.change(document.getElementById("swap-pay-amount") as HTMLInputElement, {
      target: { value: "25" },
    });
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    expect(bodies).toEqual([]);
    // The first click arms the setup; only the confirm asks the wallet.
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    // Past the confirm delay: a deliberate second click.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.stealthSetupConfirmDelay + 50));
    });
    fireEvent.click(submitButton());
    // The decline reads as the user's own no: no library text or version.
    await screen.findByText(WALLET_DECLINED, {}, WAIT);
    expect(screen.queryByText(/viem|Version:|Details:/)).toBeNull();
    const retry = submitButton();
    await waitFor(() => expect(retry.disabled).toBe(false), WAIT);
    expect(retry.textContent).toMatch(/^(Bridge|Swap) USDC/);
    expect(pressed(/^Stealth/)).toBe("true");
    expect(bodies).toEqual([]);
    rejectSetup = false;
    fireEvent.click(retry);
    await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    // Past the confirm delay: a deliberate second click.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.stealthSetupConfirmDelay + 50));
    });
    fireEvent.click(submitButton());
    await waitFor(
      () =>
        expect(
          bodies.some(
            (body) =>
              body.settlement_preference === "stealth" && body.stealth_meta_address !== undefined,
          ),
        ).toBe(true),
      WAIT,
    );
    expect(pressed(/^Stealth/)).toBe("true");
    expect(bodies.every((body) => body.settlement_preference === "stealth")).toBe(true);
  });
});

describe("capability-driven trade selectors", () => {
  it("selects DAI and Tron from typed routes without inventing WETH or duplicate trade UI", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": { body: SELECTOR_CAPABILITIES } }));
    await renderTrade(<SwapPanel />);
    await waitFor(() => expect(tokens()).toEqual(["USDC", "USDC"]), WAIT);

    fireEvent.click(screen.getAllByRole("button", { name: "USDC - Change token" })[1]!);
    const tokenDialog = await screen.findByRole("dialog", { name: "Select token" }, WAIT);
    await within(tokenDialog).findByRole("button", { name: "Tron" }, WAIT);
    await waitFor(() => {
      const currentToken = within(tokenDialog)
        .getAllByRole("button", { name: /^USDC/ })
        .find((button) => button.hasAttribute("aria-disabled"));
      expect(currentToken?.getAttribute("aria-disabled")).toBe("false");
    }, WAIT);
    expect(tokenDialog.textContent).not.toContain("WETH");
    const allChains = Array.from(tokenDialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "All",
    );
    if (!allChains) throw new Error("All networks option missing");
    fireEvent.click(allChains);
    const daiButtons = await within(tokenDialog).findAllByRole("button", { name: /^DAI/ }, WAIT);
    fireEvent.click(daiButtons[0]!);

    await waitFor(() => expect(tokens()).toEqual(["USDC", "DAI"]), WAIT);
    expect(chains()).toEqual(["Base", "Ethereum"]);

    fireEvent.click(screen.getByRole("button", { name: "On Ethereum - Change network" }));
    const chainDialog = await screen.findByRole(
      "dialog",
      { name: /^Select network for (Pay|Receive)$/ },
      WAIT,
    );
    const tron = Array.from(chainDialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Tron",
    );
    if (!tron) throw new Error("Tron option missing");
    fireEvent.click(tron);

    await waitFor(() => expect(tokens()).toEqual(["USDC", "USDT"]), WAIT);
    expect(chains()).toEqual(["Base", "Tron"]);
    expect(screen.getAllByRole("group", { name: "Settlement privacy" })).toHaveLength(1);
    expect(document.querySelectorAll("#swap-pay-amount")).toHaveLength(1);
    expect(document.querySelectorAll("#swap-receive-amount")).toHaveLength(1);
  });
});
