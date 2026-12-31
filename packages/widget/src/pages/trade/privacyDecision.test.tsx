// @vitest-environment jsdom

/**
 * Privacy at the decision point (trade-widget-mvp.md, Phase 4).
 *
 * These were source-text assertions -- `readFileSync("./SwapPanel.tsx")` plus
 * `toContain('shieldedPreLive ? <span className="destination-tag--soon">Soon</span>')`
 * and friends. Every one of them broke under the notice-union refactor while the
 * behaviour was identical, and every one passed today even if the control were
 * wired to nothing. They are replaced here by renders that click the actual
 * controls, so what is pinned is the contract a user meets:
 *
 *   - three settlement modes, presented as peers, each with exactly one line:
 *     what it does, or the one fix when it is unavailable;
 *   - the user's selection is never switched without a user action;
 *   - Shielded enters zk.money through a public Ethereum deposit;
 *     direct Aztec settlement remains gated (#142);
 *   - Stealth discovery stays available before wallet setup or a supported pair;
 *     live exact routes still gate private quoting and execution;
 *   - AT MOST ONE guidance line is on screen. That invariant used to be three
 *     independent booleans and a comment asking the reader to clear the other
 *     two; it is now a single nullable union, and this is the test that says so;
 *   - the standalone privacy section renders only for a wallet that can use it;
 *   - first-use education is a collapsed drawer, never a blocking surface.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { renderTrade, apiStub } from "./harness.js";
import { FALLBACK_CAPABILITIES } from "../../lib/capabilities.js";
import { SwapPanel } from "./SwapPanel.js";
import { Trade } from "../Trade.js";
import { useCapabilities } from "../../hooks/useCapabilities.js";
import { FULL_LOOK } from "./embedParams.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { findTokenBySymbol } from "./config.js";
import {
  candidateD,
  changeNetwork,
  connectCta,
  legNetworkButton,
  zkMoneyReceiveLeg,
  settlementChosen,
  settlementGroup,
  settlementOption,
  settlementOptions,
} from "../../test/look.js";
import { STEALTH_SIGN_WARNING } from "./settlementCopy.js";
import { SETTLEMENT_ICONS } from "./CandidateDSwap.js";
import { renderToStaticMarkup } from "react-dom/server";

// Longest test: "keeps Stealth selected when the destination leaves Ethereum,
// showing its fix" -- 1 render, 4 waits (the solver's stealth chains landing,
// Stealth commits, the chain option is offered, the fix line appears).
vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 4 }) });

const BASE = 8453;
const ARBITRUM = 42161;
const ETHEREUM = 1;
const CAPABILITY_CHAIN_IDS = [ETHEREUM, BASE, ARBITRUM] as const;
const capabilityToken = (symbol: string) => {
  const deployments = CAPABILITY_CHAIN_IDS.flatMap((chainId) => {
    const token = findTokenBySymbol(chainId, symbol);
    return token ? [[chainId, token] as const] : [];
  });
  const first = deployments[0]?.[1];
  if (!first) throw new Error(`${symbol} has no configured deployment`);
  return {
    symbol,
    roles: ["origin", "destination"],
    decimals: first.decimals,
    addresses: Object.fromEntries(deployments.map(([chainId, token]) => [chainId, token.address])),
  };
};
const PUBLIC_ROUTE = {
  origin: { chain_id: BASE, token: "USDC" },
  destination: { kind: "chain", chain_id: ARBITRUM, token: "USDC" },
  privacy_modes: ["public"],
};
const ETHEREUM_STEALTH_ROUTE = {
  origin: { chain_id: BASE, token: "USDC" },
  destination: { kind: "chain", chain_id: ETHEREUM, token: "USDC" },
  privacy_modes: ["public", "stealth"],
};
const ZK_MONEY_ROUTE = {
  origin: { chain_id: BASE, token: "USDC" },
  destination: { kind: "zk_money", token: "DAI" },
  privacy_modes: ["public"],
};
const fallbackRaw = FALLBACK_CAPABILITIES.raw as {
  chains: readonly Record<string, unknown>[];
};
const capabilityBody = (
  source: "live" | "stale" = "live",
  routes: readonly Record<string, unknown>[] = [
    PUBLIC_ROUTE,
    ETHEREUM_STEALTH_ROUTE,
    ZK_MONEY_ROUTE,
  ],
) => ({
  source,
  capabilities: {
    ...FALLBACK_CAPABILITIES.raw,
    tokens: [capabilityToken("USDC"), capabilityToken("DAI")],
    stealth_chains: [ETHEREUM],
    chains: fallbackRaw.chains.map((chain) =>
      chain.chain_id === ETHEREUM
        ? { ...chain, stealth_factory_address: SIMPLE_ACCOUNT_FACTORY }
        : chain,
    ),
    routes,
  },
});

const LIVE_ROUTE_CAPABILITIES = { body: capabilityBody() };
const PUBLIC_ONLY_CAPABILITIES = {
  body: capabilityBody("live", [PUBLIC_ROUTE, ZK_MONEY_ROUTE]),
};
const NO_STEALTH_CAPABILITIES = {
  body: capabilityBody("live", [
    PUBLIC_ROUTE,
    { ...ETHEREUM_STEALTH_ROUTE, privacy_modes: ["public"] },
    ZK_MONEY_ROUTE,
  ]),
};
const NO_ZK_MONEY_CAPABILITIES = {
  body: capabilityBody("live", [PUBLIC_ROUTE, ETHEREUM_STEALTH_ROUTE]),
};

beforeEach(() => {
  // Typed exact routes, not token metadata or the legacy stealth list, grant
  // privacy. The default route is public-only and Ethereum is its Stealth fix.
  vi.stubGlobal("fetch", apiStub({ "/api/capabilities": LIVE_ROUTE_CAPABILITIES }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

/** The three settlement options, by their visible label (either look). */
const mode = (name: "Public" | "Stealth" | "Shielded"): HTMLElement =>
  settlementOption(new RegExp(`^${name}`));

const selected = (): string[] =>
  (["Public", "Stealth", "Shielded"] as const).filter(
    (name) => settlementChosen(new RegExp(`^${name}`)) === "true",
  );

/** Wait for route guidance, not merely the always-browsable Stealth control. */
const stealthOffered = (): Promise<void> =>
  waitFor(() => {
    expect((mode("Stealth") as HTMLButtonElement).disabled).toBe(false);
    expect(mode("Stealth").getAttribute("title")).not.toBe("Loading Stealth routes");
  }, WAIT);

/** The pay-amount field. Queried by id: its placeholder is a bare "0". */
const payAmount = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!input) throw new Error("pay amount field not rendered");
  return input;
};

/** The tap notice the live caption is answering, if any. Other guidance shares its class. */
const captionNotice = (): string | null =>
  document.querySelector(".settlement-caption[aria-live]")?.getAttribute("data-notice") ?? null;

/** Every guidance line currently on screen: the caption notice and the alert. */
const notices = (): string[] =>
  [captionNotice(), document.querySelector('[role="alert"]') ? "alert" : null].filter(
    (s): s is string => s !== null,
  );

/** The selected mode's single caption, referenced by the segment group. */
const modeCaption = (): HTMLElement | null => {
  const group = settlementGroup();
  return document.getElementById(group.getAttribute("aria-describedby") ?? "");
};

function RefreshCapabilities() {
  const { retry } = useCapabilities();
  return <button onClick={retry}>Refresh capabilities</button>;
}

async function chooseEthereumDestination(): Promise<void> {
  await changeNetwork("Arbitrum", "Ethereum");
}

describe("peer options with non-color cues", () => {
  it("offers three compact choices and one caption for the selected mode", async () => {
    await renderTrade(<SwapPanel />);
    const group = settlementGroup();
    const options = settlementOptions(group);
    expect(
      options.map((button) =>
        candidateD()
          ? button.querySelector(".cd-segment__copy > span")?.textContent
          : button.textContent?.trim(),
      ),
    ).toEqual(["Public", "Stealth", "Shielded"]);
    if (candidateD()) {
      expect(
        options.map((button) => button.querySelector(".cd-segment__hint")?.textContent),
      ).toEqual(["Visible", "Recipient", "Balance"]);
    }
    expect(group.querySelector(".type-btn__meta")).toBeNull();
    expect(modeCaption()?.textContent).toBe("Recipient and amount visible");
  });

  it("marks each mode with its icon (eye, mask, shield) in both looks, never bars", async () => {
    await renderTrade(<SwapPanel />);
    const options = settlementOptions(settlementGroup());
    const icons = (["public", "stealth", "shielded"] as const).map((id) =>
      renderToStaticMarkup(<>{SETTLEMENT_ICONS[id]()}</>),
    );
    expect(options.map((button) => button.querySelector("svg")?.outerHTML)).toEqual(icons);
    for (const button of options) expect(button.querySelectorAll("svg")).toHaveLength(1);
  });

  it("reads the settled mode when capabilities answer a few ticks late", async () => {
    // CI flake: one macrotask after render did not always cover the capability
    // read, so Candidate D's provisional Stealth frame was asserted as the
    // settled one. A late answer reproduces that deterministically.
    const stub = apiStub({ "/api/capabilities": LIVE_ROUTE_CAPABILITIES });
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).includes("/api/capabilities")
        ? new Promise<Response>((resolve) => setTimeout(() => resolve(stub(input, init)), 5))
        : stub(input, init),
    );
    await renderTrade(<SwapPanel />);
    expect(selected()).toEqual(["Public"]);
    expect(modeCaption()?.textContent).toBe("Recipient and amount visible");
  });
});

describe("zk.money privacy shortcut", () => {
  it("enters zk.money directly from explicit Stealth discovery", async () => {
    await renderTrade(<SwapPanel />);
    await stealthOffered();
    fireEvent.click(mode("Stealth"));
    expect(selected()).toEqual(["Stealth"]);

    fireEvent.click(mode("Shielded"));
    expect(zkMoneyReceiveLeg().textContent).toContain("DAI");
    expect(screen.getByLabelText("zk.money @tag or link")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^To:/ })).toBeNull();
    expect(selected()).toEqual(["Shielded"]);
    expect(modeCaption()?.textContent).toContain(
      "Amounts and participants hidden inside zk.money.",
    );
    // The caption is that one sentence (item 545): no deposit line under the segment.
    expect(modeCaption()?.textContent).toBe("Amounts and participants hidden inside zk.money.");
    expect(document.body.textContent).not.toContain("Deposit is public on Ethereum.");
    // The tag rail stays Public internally; Stealth is still navigation out.
    expect((mode("Stealth") as HTMLButtonElement).disabled).toBe(false);
    expect(settlementChosen(/^Stealth/)).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notices()).toEqual([]);
  });
  it("shows the reason when zk.money is unavailable", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": NO_ZK_MONEY_CAPABILITIES }));
    await renderTrade(<SwapPanel />);

    const shielded = mode("Shielded") as HTMLButtonElement;
    await waitFor(() => expect(shielded.disabled).toBe(true), WAIT);
    const reasonId = shielded.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = reasonId ? document.getElementById(reasonId) : null;
    expect(reason?.textContent).toBe("zk.money is unavailable.");
    expect(modeCaption()?.textContent).toBe("Recipient and amount visible");
  });
});

describe("stealth blockers are triaged, not collapsed", () => {
  it("selects Stealth anonymously and offers discovery without wallet setup", async () => {
    const walletMethods: string[] = [];
    const quoteRequests: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      apiStub(
        {
          "/api/capabilities": LIVE_ROUTE_CAPABILITIES,
          "/api/intent/quote": {
            answer: (request) => {
              quoteRequests.push(request);
              throw new Error("Stealth discovery must not request a quote");
            },
          },
        },
        { onWalletRpc: (method) => walletMethods.push(method) },
      ),
    );
    await renderTrade(<SwapPanel />);
    await stealthOffered();
    expect(modeCaption()?.textContent).toBe("Recipient and amount visible");
    expect(document.querySelector("#stealth-destinations")?.textContent).toBe(
      "Stealth destinations: Ethereum only.",
    );
    expect(mode("Stealth").getAttribute("aria-describedby")).toBe("stealth-destinations");
    fireEvent.click(mode("Stealth"));
    expect(captionNotice()).toBeNull();
    expect(document.querySelector(".settlement-caption[aria-live]")?.textContent).toBe("");
    // The picker's exact-route guidance replaces the network hint, never stacks on it.
    expect(document.querySelector("#stealth-destinations")).toBeNull();
    expect(mode("Stealth").hasAttribute("aria-describedby")).toBe(false);
    expect(selected()).toEqual(["Stealth"]);
    expect(payAmount().value).toBe("");
    expect(document.querySelector("#stealth-destination-guidance")?.textContent).toContain(
      "No Stealth on this pair",
    );
    const connect = connectCta();
    expect(connect.disabled).toBe(false);
    fireEvent.click(connect);
    expect(await screen.findByRole("dialog", undefined, WAIT)).toBeTruthy();
    expect(quoteRequests).toEqual([]);
    expect(walletMethods).not.toContain("personal_sign");
    expect(walletMethods).not.toContain("eth_sign");
  });

  it("keeps the unsupported pair visible until a live destination is explicitly chosen", async () => {
    await renderTrade(<SwapPanel />, { connected: true });
    await stealthOffered();
    fireEvent.click(mode("Stealth"));

    expect(selected()).toEqual(["Stealth"]);
    expect(legNetworkButton("Arbitrum")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send to Ethereum instead" })).toBeNull();
    expect(document.querySelector("#stealth-destination-guidance")?.textContent).toContain(
      "Ethereum",
    );
    fireEvent.click(mode("Public"));
    expect(document.querySelector("#stealth-destination-guidance")).toBeNull();
    expect(selected()).toEqual(["Public"]);
  });

  it("selects the destination only after a separate explicit receive choice", async () => {
    await renderTrade(<SwapPanel />, { connected: true });
    await stealthOffered();
    fireEvent.click(mode("Stealth"));
    await chooseEthereumDestination();

    // The destination now carries Stealth; keys still require an explicit setup.
    await waitFor(() => expect(selected()).toEqual(["Stealth"]), WAIT);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("allows Stealth discovery without inventing choices from a public-only route", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": PUBLIC_ONLY_CAPABILITIES }));
    await renderTrade(<SwapPanel />, { connected: true });

    expect((mode("Stealth") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(mode("Stealth"));
    expect(selected()).toEqual(["Stealth"]);
    await waitFor(
      () =>
        expect(document.querySelector("#stealth-destination-guidance")?.textContent).toContain(
          "No Stealth routes for USDC here.",
        ),
      WAIT,
    );
    expect(document.querySelector<HTMLButtonElement>(".submit-btn")?.disabled).toBe(true);
  });

  it("folds Stealth key setup into the swap action: no setup step or pre-prompt", async () => {
    await renderTrade(<SwapPanel />, {
      connected: true,
      walletChainId: BASE,
      tokenBalance: 10n ** 12n,
    });
    await stealthOffered();
    fireEvent.click(mode("Stealth"));
    await chooseEthereumDestination();
    fireEvent.change(payAmount(), { target: { value: "5" } });

    const submit = () => document.querySelector<HTMLButtonElement>(".submit-btn");
    await waitFor(() => expect(submit()?.disabled).toBe(false), WAIT);
    expect(submit()?.textContent).toMatch(/^(Bridge|Swap) USDC/);
    // The set-up click asks for the key signature: the caption warns first.
    expect(modeCaption()?.textContent).toBe(STEALTH_SIGN_WARNING);
    expect(screen.queryByText(/Set up Stealth/)).toBeNull();
    expect(screen.queryByText(/Sign once/)).toBeNull();
  });

  it("refuses Stealth key setup through a third-party wallet relay", async () => {
    const walletMethods: string[] = [];
    vi.stubGlobal(
      "fetch",
      apiStub(
        { "/api/capabilities": LIVE_ROUTE_CAPABILITIES },
        { onWalletRpc: (method) => walletMethods.push(method) },
      ),
    );
    await renderTrade(<SwapPanel />, {
      connected: true,
      hostWallet: true,
      walletChainId: 8453,
      tokenBalance: 10n ** 12n,
    });
    await stealthOffered();
    fireEvent.click(mode("Stealth"));
    await chooseEthereumDestination();
    fireEvent.change(payAmount(), { target: { value: "5" } });

    await waitFor(() => expect(selected()).toEqual(["Stealth"]), WAIT);
    // The relay is refused before any prompt, so no key-signature warning.
    expect(modeCaption()?.textContent).toBe("Recipient hidden, amount visible");
    expect(walletMethods).not.toContain("personal_sign");
    expect(walletMethods).not.toContain("eth_sign");
    const submit = document.querySelector<HTMLButtonElement>(".submit-btn");
    await waitFor(() => expect(submit?.disabled).toBe(false), WAIT);
    fireEvent.click(submit as HTMLButtonElement);
    await screen.findByText("Connect a wallet in the widget to set up Stealth.", {}, WAIT);
    expect(modeCaption()?.textContent).toBe("Recipient hidden, amount visible");
    expect(walletMethods).not.toContain("personal_sign");
    expect(walletMethods).not.toContain("eth_sign");
  });

  it("keeps Stealth selected but blocks it when a refresh removes route support", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": LIVE_ROUTE_CAPABILITIES }));
    await renderTrade(
      <>
        <SwapPanel />
        <RefreshCapabilities />
      </>,
      { connected: true },
    );
    await stealthOffered();
    fireEvent.click(mode("Stealth"));
    await chooseEthereumDestination();
    await waitFor(() => expect(selected()).toEqual(["Stealth"]), WAIT);

    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": NO_STEALTH_CAPABILITIES }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh capabilities" }));

    await waitFor(
      () =>
        expect(document.querySelector("#stealth-destination-guidance")?.textContent).toContain(
          "No Stealth routes for USDC here.",
        ),
      WAIT,
    );
    expect((mode("Stealth") as HTMLButtonElement).disabled).toBe(false);
    expect(selected()).toEqual(["Stealth"]);
    expect(modeCaption()?.textContent).toBe("Try another route");
    expect(screen.queryByText(/Stealth pays out on/)).toBeNull();
    expect(document.querySelector<HTMLButtonElement>(".submit-btn")?.disabled).toBe(true);
  });

  it("keeps a confirmed Stealth choice when an early amount leaves the pair public-only", async () => {
    const held = Promise.withResolvers<void>();
    const body = capabilityBody("live", [
      PUBLIC_ROUTE,
      ETHEREUM_STEALTH_ROUTE,
      { ...ETHEREUM_STEALTH_ROUTE, destination: { kind: "chain", chain_id: BASE, token: "DAI" } },
    ]);
    const capabilities = {
      ...body.capabilities,
      cross_chain_only: false,
      stealth_chains: [BASE, ETHEREUM],
      // The destination hint follows the advertised chain order.
      chains: [
        {
          chain_id: BASE,
          chain_name: "Base",
          vm_type: "evm",
          stealth_factory_address: SIMPLE_ACCOUNT_FACTORY,
        },
        ...body.capabilities.chains.filter((chain) => chain.chain_id !== BASE),
      ],
    };
    const quote = vi.fn();
    const api = apiStub({
      "/api/capabilities": { body: { ...body, capabilities } },
      "/api/intent/quote": { answer: quote },
    });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/capabilities")) await held.promise;
      return api(input, init);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await renderTrade(<SwapPanel />, {
        connected: true,
        automaticRoute: true,
        awaitCapabilities: false,
      });
      if (!candidateD()) fireEvent.click(mode("Stealth"));
      expect(selected()).toEqual(["Stealth"]);
      fireEvent.click(mode("Stealth"));
      fireEvent.change(payAmount(), { target: { value: "25" } });
      held.resolve();
      const guidance = await screen.findByText(/No Stealth on this pair/, {}, WAIT);
      expect(guidance.textContent).toBe("No Stealth on this pair. Choose Base or Ethereum.");
      // Let the quote debounce elapse before checking for a leaked request.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(selected()).toEqual(["Stealth"]);
      expect(payAmount().value).toBe("25");
      expect(quote).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("distinguishes loading routes from a failed capability read", async () => {
    // Executor form: the project's TS lib predates Promise.withResolvers.
    let finishLoad!: (response: Response) => void;
    const pendingLoad = new Promise<Response>((resolve) => {
      finishLoad = resolve;
    });
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return url.includes("/api/capabilities")
        ? pendingLoad
        : Promise.reject(new Error(`privacy test: unstubbed fetch ${url}`));
    });
    await renderTrade(<SwapPanel />, { awaitCapabilities: false });

    if (!candidateD()) {
      const status = document.querySelector(".trade-card__actions [role=status]");
      expect(status?.textContent).toContain("Loading routes");
      expect(status?.classList.contains("sr-only")).toBe(true);
    }
    expect(mode("Stealth").getAttribute("title")).toBe("Loading Stealth routes");
    fireEvent.click(mode("Stealth"));
    const guidance = document.getElementById("stealth-destination-guidance");
    expect(guidance?.textContent).toContain("Checking Stealth routes");
    expect(guidance?.getAttribute("role")).toBe("status");
    expect(document.getElementById("swap-receive-amount")?.getAttribute("aria-describedby")).toBe(
      guidance?.id,
    );
    expect(guidance?.classList.contains("sr-only")).toBe(true);

    finishLoad(
      new Response(JSON.stringify(capabilityBody()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await waitFor(
      () => expect(modeCaption()?.textContent).toBe("Recipient hidden, amount visible"),
      WAIT,
    );
  });

  // No solver matrix (every capability read fails): neither Public nor Stealth
  // can quote from static display-only metadata.
  it("keeps discovery available on failed route data without guessing a chain", async () => {
    vi.stubGlobal("fetch", apiStub({}, { serveDefaultCapabilities: false }));
    await renderTrade(<SwapPanel />, { connected: true });

    await waitFor(
      () =>
        expect(mode("Stealth").getAttribute("title")).toBe(
          "Stealth route data could not be loaded",
        ),
      WAIT,
    );
    expect(screen.getByText("Route list unavailable").closest(".sr-only")).toBeNull();
    const retry = screen.getByRole("button", { name: candidateD() ? "Retry route data" : "Retry" });
    expect(retry.hasAttribute("disabled")).toBe(false);
    expect((mode("Stealth") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(mode("Stealth"));
    expect(selected()).toEqual(["Stealth"]);
    expect(document.querySelector("#stealth-destination-guidance")?.textContent).toContain(
      "Stealth routes unavailable.",
    );
    expect(document.getElementById("stealth-destination-guidance")?.className).toBe(
      "settlement-caption",
    );
    expect(document.body.textContent).not.toMatch(/temporarily unavailable/i);
    expect(screen.queryByText(/Stealth pays out on/)).toBeNull();
  });

  it("never reads stealth chains off the worker's fallback envelope", async () => {
    // Even a fallback body that lists a chain is not the solver's answer.
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/capabilities": {
          body: {
            source: "fallback",
            capabilities: { ...FALLBACK_CAPABILITIES.raw, stealth_chains: [1] },
          },
        },
      }),
    );
    await renderTrade(<SwapPanel />, { connected: true });

    await waitFor(
      () =>
        expect(mode("Stealth").getAttribute("title")).toBe(
          "Stealth route data could not be loaded",
        ),
      WAIT,
    );
    expect((mode("Stealth") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(mode("Stealth"));
    expect(document.querySelector("#stealth-destination-guidance")?.textContent).toContain(
      "Stealth routes unavailable.",
    );
  });

  it("fails closed on a stale route matrix without requesting a wallet signature", async () => {
    const walletMethods: string[] = [];
    vi.stubGlobal(
      "fetch",
      apiStub(
        { "/api/capabilities": { body: capabilityBody("stale") } },
        { onWalletRpc: (method) => walletMethods.push(method) },
      ),
    );
    await renderTrade(<SwapPanel />, { connected: true });

    await waitFor(
      () =>
        expect(mode("Stealth").getAttribute("title")).toBe(
          "Stealth route data could not be loaded",
        ),
      WAIT,
    );
    fireEvent.click(mode("Stealth"));
    expect(selected()).toEqual(["Stealth"]);
    // Candidate D's main button asks for the routes again; it never submits.
    const submit = document.querySelector<HTMLButtonElement>(".submit-btn");
    expect(submit?.disabled).toBe(!candidateD());
    expect(document.querySelector("#stealth-destination-guidance")?.textContent).toContain(
      "Stealth routes unavailable.",
    );
    fireEvent.click(submit as HTMLButtonElement);
    expect(walletMethods).not.toContain("personal_sign");
    expect(walletMethods).not.toContain("eth_sign");
  });
});

describe("the selection is never switched for the user", () => {
  it("limits the Stealth picker to live routes and restores the public catalog explicitly", async () => {
    await renderTrade(<SwapPanel />, { connected: true });
    await stealthOffered();
    fireEvent.click(mode("Stealth"));
    await chooseEthereumDestination();
    await waitFor(() => expect(selected()).toEqual(["Stealth"]), WAIT);

    if (candidateD()) {
      // Candidate D's token step names each symbol's live networks in its row.
      fireEvent.click(legNetworkButton("Ethereum"));
      const tokens = await screen.findByRole("dialog", { name: /^Select Token, / }, WAIT);
      expect(
        within(tokens)
          .getByRole("gridcell", { name: /^USDC, / })
          .getAttribute("aria-label"),
      ).not.toMatch(/Arbitrum/);
      fireEvent.keyDown(tokens, { key: "Escape" });
      expect(selected()).toEqual(["Stealth"]);
      fireEvent.click(mode("Public"));
      await changeNetwork("Ethereum", "Arbitrum");
    } else {
      fireEvent.click(legNetworkButton("Ethereum"));
      const stealthDialog = await screen.findByRole(
        "dialog",
        { name: /^Select network for (Pay|Receive)$/ },
        WAIT,
      );
      expect(within(stealthDialog).queryByRole("button", { name: /^Arbitrum/ })).toBeNull();
      fireEvent.keyDown(stealthDialog, { key: "Escape" });
      expect(selected()).toEqual(["Stealth"]);

      fireEvent.click(mode("Public"));
      fireEvent.click(legNetworkButton("Ethereum"));
      const publicDialog = await screen.findByRole(
        "dialog",
        { name: /^Select network for (Pay|Receive)$/ },
        WAIT,
      );
      fireEvent.click(within(publicDialog).getByRole("button", { name: /^Arbitrum/ }));
    }
    expect(legNetworkButton("Arbitrum")).toBeTruthy();
    expect(selected()).toEqual(["Public"]);
  });
});

describe("the guidance slot holds at most one notice", () => {
  it("replaces, never stacks, as the user taps between modes", async () => {
    await renderTrade(<SwapPanel />);
    await stealthOffered();

    fireEvent.click(mode("Stealth"));
    expect(selected()).toEqual(["Stealth"]);
    expect(captionNotice()).toBeNull();

    // Picking a real mode clears the slot entirely.
    fireEvent.click(mode("Public"));
    expect(notices()).toEqual([]);
  });

  it("keeps explicit Stealth and its destination guidance when the amount is edited", async () => {
    await renderTrade(<SwapPanel />);
    await stealthOffered();
    fireEvent.click(mode("Stealth"));
    fireEvent.change(payAmount(), { target: { value: "5" } });
    expect(selected()).toEqual(["Stealth"]);
    expect(captionNotice()).toBeNull();
    expect(document.querySelector("#stealth-destination-guidance")).toBeTruthy();
  });
});

describe("standalone privacy UI only when relevant", () => {
  it("gates the private receiving section on a connected wallet", async () => {
    const anonymous = await renderTrade(<Trade look={FULL_LOOK} />);
    expect(anonymous.container.querySelector('[aria-label="Stealth receiving"]')).toBeNull();
    cleanup();

    const connected = await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    if (candidateD()) {
      // Candidate D leaves inactive top-level surfaces unmounted until intent.
      expect(connected.container.querySelector('[aria-label="Stealth receiving"]')).toBeNull();
      fireEvent.click(screen.getByRole("tab", { name: /^Claim/ }));
      expect(await screen.findByRole("region", { name: "Stealth receiving" }, WAIT)).toBeTruthy();
    } else {
      expect(connected.container.querySelector('[aria-label="Stealth receiving"]')).toBeTruthy();
    }
  });
});

describe("education never blocks the form", () => {
  it("keeps the explainer collapsed until asked", async () => {
    await renderTrade(<SwapPanel />);
    const toggle = screen.getByRole("button", { name: /How it works/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Skips the public mempool.")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Skips the public mempool.")).toBeTruthy();
  });
});
