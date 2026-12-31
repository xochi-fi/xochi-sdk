// @vitest-environment jsdom

// The expanded row prints a local date: one zone wherever this runs.
process.env.TZ = "UTC";

/**
 * The whole widget in the Candidate D look, page by page, as the real Trade
 * renders it (the section bar, the framed panel and anything portaled to
 * <body>), kept in `test/fixtures/candidate-d-sweep-dom.json` for the
 * hardening sweep (candidateDSweep.browser.test.tsx), which audits these
 * pages with the other Candidate D fixtures. Fails when the fixture is stale
 * (React ids canonicalised, the quote timer constant);
 * `UPDATE_FIXTURES=1 npx vitest run src/pages/trade/candidateDSweepDom.test.tsx`
 * rewrites the states that ran and keeps the others.
 *
 * Pages: Swap (disconnected; connected with a quote; its token picker open;
 * Stealth with its destination guidance; a wallet on an unsupported network
 * with Switch to Base), Ramp's Buy and Cash out (empty, and 25 USDC with its
 * payout rails and the unavailable apps), Transfer (empty; with a balance; at its
 * tallest) and its send quote, Claim, Activity with
 * twelve rows across the statuses and the first expanded, the Trust row in
 * each state beside the order type (valid, expiring with three signers'
 * marks, checking, Prove with a rate, Prove with no fee named), and the
 * Trust picker (no proof; a proof; World ID
 * connectable) over the page.
 */

import { expandUnavailableApps, openRampPicker } from "../../test/openRampPicker.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { encodeAbiParameters, parseAbiParameters } from "viem";
import { QuoteResponseSchema, SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import DEPLOYMENT from "../../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import { intentAPI } from "../../lib/intentAPI.js";
import {
  renderAfterPublicSwitch,
  renderTrade,
  apiStub,
  L1_STEALTH_CAPABILITIES,
  TEST_ACCOUNT,
} from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { STORAGE_KEYS } from "../../constants.js";
import type { SwapActivityItem } from "../../types/activity.js";
import type { IntentStatus } from "../../types/intent.js";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { OfframpPortContext } from "../../ramp/offramp/port.js";
import { memoryOfframpPort } from "../../test/offrampPort.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { parseCredentialProofSettings } from "../../credential/settings.js";
import { TrustPicker, TrustRowButton } from "../../credential/TrustRow.js";
import {
  pickTrust,
  trustRowView,
  unlocksScope,
  type StatusReading,
} from "../../credential/trustRowState.js";
import type { CredentialProofState } from "../../credential/useCredentialProof.js";
import type { WorldIdConnectState } from "../../credential/WorldIdConnect.js";
import { XOCHI_TYPES } from "@xochi/signer";
import { showHistory } from "../../test/history.js";

/** 54 characters: three times what a phone's To line shows. */
const { LONG_NAME } = vi.hoisted(() => ({
  LONG_NAME: "a-very-long-recipient-name.with-subdomain.mismatch.eth",
}));

/** Names and a failed lookup, as Transfer's recorded states read them. */
vi.mock("../../lib/recipient/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/recipient/index.js")>();
  const address = "0x2222222222222222222222222222222222222222" as const;
  const answers: Record<string, Awaited<ReturnType<typeof original.resolveRecipient>>> = {
    "other.eth": {
      status: "resolved",
      recipient: { kind: "ens", input: "other.eth", name: "other.eth", address },
      networkMismatch: true,
    },
    "plain.eth": {
      status: "resolved",
      recipient: { kind: "ens", input: "plain.eth", name: "plain.eth", address },
    },
    [LONG_NAME]: {
      status: "resolved",
      recipient: { kind: "ens", input: LONG_NAME, name: LONG_NAME, address },
      networkMismatch: true,
    },
    "mira.zk.money": {
      status: "resolved",
      recipient: {
        kind: "zkmoney",
        input: "mira.zk.money",
        name: "mira.zk.money",
        shieldedAlias: "mira",
      },
    },
    "mira.gwei": {
      status: "resolved",
      recipient: {
        kind: "gns",
        input: "mira.gwei",
        name: "mira.gwei",
        address,
        stealthMetaAddress: `st:eth:0x${"02".repeat(66)}`,
      },
    },
    [address]: { status: "resolved", recipient: { kind: "address", input: address, address } },
    "down.eth": { status: "unavailable", reason: "Lookup unavailable" },
  };
  return {
    ...original,
    resolveRecipient: async (...args: Parameters<typeof original.resolveRecipient>) =>
      answers[args[0]] ?? original.resolveRecipient(...args),
  };
});

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 4 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/candidate-d-sweep-dom.json");
const PAGES = [
  "swap",
  "walletPicker",
  "swapQuoted",
  "swapQuotedTall",
  "swapDeclined",
  "swapUnderMinimum",
  "swapShielded",
  "swapShieldedShort",
  "swapShieldedLoss",
  "tokenPicker",
  "buy",
  "cashout",
  "cashoutRails",
  "stealthGuidance",
  "wrongChain",
  "transfer",
  "transferBalance",
  "transferNotices",
  "transferAddressOnly",
  "transferStealthOffer",
  "transferUnavailable",
  "transferRecents",
  "transferLongName",
  "transferInvited",
  "transferNoRoute",
  "transferStealthPaste",
  "transferRetryAsk",
  "transferRetryAddress",
  "transferRetryInvited",
  "sendQuote",
  "sendShielded",
  "claim",
  "activity",
  "trustRows",
  "trustNone",
  "trustProof",
  "trustWorld",
] as const;
type Page = (typeof PAGES)[number];
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Partial<Record<Page, string>>;
const captured: Partial<Record<Page, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

const NOW = Date.parse("2026-06-01T12:00:00Z");

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
beforeEach(() => {
  clearWalletSession();
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

/** React's ids renumbered by first appearance (they count every useId). */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

/** The page as <body> holds it: hidden parts and image sources dropped. */
const check = (page: Page): void => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  for (const styled of Array.from(copy.querySelectorAll<HTMLElement>("[style]")))
    if (styled.getAttribute("style")?.includes("url(")) styled.removeAttribute("style");
  captured[page] = copy.innerHTML
    .replace(/New quote in \d+s/g, "New quote in 30s")
    // The short form beside the ring (the dollar value takes the line).
    .replace(/<span aria-hidden="true">\d+s<\/span>/g, '<span aria-hidden="true">30s</span>')
    .replace(/New quote in \d+ seconds?/g, "New quote in 30 seconds")
    .replace(/New price in \d+ seconds?/g, "New price in 30 seconds")
    .replace(/↻ \d+s/g, "↻ 30s")
    // Cash out's estimate follows the app on its own: its clock time is the run's.
    .replace(/Valid until \d{1,2}:\d{2} [AP]M/g, "Valid until 12:00 PM")
    .replace(/stroke-dasharray="[\d.]+ 28.3"/g, 'stroke-dasharray="20.00 28.3"');
  if (!update) expect(withIds(captured[page])).toBe(withIds(stored[page] ?? ""));
};

const bar = (): HTMLElement => screen.getByRole("tablist", { name: "Widget sections" });
const tab = async (name: string): Promise<void> => {
  await act(async () => {
    fireEvent.click(within(bar()).getByRole("tab", { name: new RegExp(`^${name}`) }));
  });
};

/** Send's own picker: USDC, then its network. */
const pickUsdcOn = (network: string): void => {
  fireEvent.click(screen.getByRole("button", { name: "USDC on Base - Change token" }));
  fireEvent.click(screen.getByRole("gridcell", { name: /^USDC, / }));
  fireEvent.click(screen.getByRole("gridcell", { name: new RegExp(`^${network}, `) }));
};

const quoted = (toAmount = "19900000") =>
  apiStub({
    "/api/intent/quote": {
      body: QuoteResponseSchema.parse(quoteWire({ to_amount: toAmount, cost_bps: 22 })),
    },
  });

/** Live capabilities with Stealth on every route: a destination to choose. */
const stealthOnEveryChain = () =>
  apiStub({
    "/api/capabilities": {
      body: JSON.parse(
        JSON.stringify(L1_STEALTH_CAPABILITIES.body).replaceAll(
          '"privacy_modes":["public"]',
          '"privacy_modes":["public","stealth"]',
        ),
      ),
    },
  });

/** An Activity row, Base to Arbitrum, `i + 1` hours old. */
const row = (
  i: number,
  status: SwapActivityItem["status"],
  intentStatus: IntentStatus,
): SwapActivityItem => ({
  id: `xi_sweep_${i}`,
  type: "swap",
  timestamp: NOW - (i + 1) * 3_600_000,
  status,
  intentStatus,
  data: {
    fromChainId: 8453,
    toChainId: 42161,
    fromToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    toToken: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    fromAmount: `${(i + 1) * 12_345_678}`,
    toAmount: `${(i + 1) * 12_300_000}`,
    tier: "Standard",
    feeRate: 0.22,
    txHash: `0x${String(i).padStart(2, "0").repeat(32)}`,
    isCrossChain: true,
  },
});

const META = `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`;

// The Trust picker from plain state, as TrustRow.test.tsx drives it.
const HOLDER = "0x7a3F00000000000000000000000000000000Bc21";
const HASH = `0x${"ab".repeat(32)}` as const;
const NOW_S = 1_800_000_000;
const NOW_MS = NOW_S * 1000;
const providerNames = {
  "1": { catalog: "human-passport", testSigner: true },
  "2": { catalog: "zkpassport", testSigner: true },
};
const trustSettings = parseCredentialProofSettings({
  live: true,
  chainId: 84532,
  rpcUrl: "https://sepolia.base.org",
  issuerUrl: "https://issuer.example.test/",
  deployment: DEPLOYMENT,
  proofTypes: [4, 9],
  jurisdictionIds: [0, 1],
  providerNames: {
    "84532": { ...providerNames, "3": { catalog: "world-id", testSigner: true } },
  },
});
const worldSettings = parseCredentialProofSettings(
  {
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    proofTypes: [4, 9],
    jurisdictionIds: [0, 1],
    worldId: {
      appId: "app_3125140908951847c7425cb7635f092e",
      rpId: "rp_a561e2d5635bc8a5",
      action: "xochi-personhood-84532",
      environment: "staging",
      issuerUrl: "https://issuer-world.example.test/",
    },
    providerNames: {
      "84532": { ...providerNames, "3": "Test signer C", "4": { catalog: "world-id" } },
    },
  },
  { staging: true },
);

function trustState(change: Partial<CredentialProofState> = {}): CredentialProofState {
  return {
    holder: HOLDER,
    refused: false,
    status: { state: "none" },
    statusError: null,
    phase: "idle",
    phaseStartedMs: NOW_MS,
    error: null,
    refusal: null,
    retryAtMs: null,
    waiting: false,
    nowMs: NOW_MS,
    lastProveMs: null,
    checkedAt: NOW_S,
    checkedAtMs: NOW_MS,
    refreshing: false,
    prove: async () => ({ kind: "skipped" }),
    refresh: () => undefined,
    pending: null,
    answerSubmit: () => undefined,
    unsent: null,
    lastCredential: null,
    lastSignals: null,
    record: null,
    recordError: false,
    retryRecord: () => undefined,
    refusalAt: () => ({ refusal: null, retryAtMs: null, waiting: false }),
    ...change,
  };
}

const worldIdle: WorldIdConnectState = {
  phase: { kind: "idle" },
  nowMs: NOW_MS,
  start: () => undefined,
  proceed: () => undefined,
  cancel: () => undefined,
  proveAgain: () => undefined,
};

/** The picker over an empty widget frame, portaled to <body> as it ships. */
const trust = (props: {
  settings: typeof trustSettings;
  state: CredentialProofState;
  world?: WorldIdConnectState;
}) =>
  render(
    <>
      <main className="launch-screen launch-screen--full" />
      <TrustPicker
        settings={props.settings}
        choice={{ proofType: 9, jurisdictionId: 1 }}
        onChoice={() => undefined}
        state={props.state}
        nowMs={NOW_MS}
        holder={HOLDER}
        unlocks={["0.15% fee on every swap"]}
        trustEconomicsLive
        onBack={() => undefined}
        world={props.world ?? null}
      />
    </>,
  );

/** A Stealth send of 25 USDC that failed, and Activity's "Try again" on it. */
const retrySend = async (label: string, retryInput?: string) => {
  const failed = row(0, "failed", "failed");
  window.localStorage.setItem(
    `${STORAGE_KEYS.localActivityPrefix}${TEST_ACCOUNT.toLowerCase()}`,
    JSON.stringify([
      {
        ...failed,
        timestamp: Date.now(),
        data: {
          ...failed.data,
          toChainId: 1,
          fromAmount: "25000000",
          substatus: "not_executed",
          settlementType: "stealth",
          sendRecipientDisplay: { mode: "Stealth", label, retryInput },
        },
      },
    ]),
  );
  await renderTrade(<Trade look={FULL_LOOK} />, {
    connected: true,
    walletChainId: 8453,
    tokenBalance: 125_430_000n,
  });
  await tab("Activity");
  showHistory();
  await waitFor(() => expect(document.querySelector("button.activity-line")).not.toBeNull(), WAIT);
  fireEvent.click(document.querySelector("button.activity-line") as HTMLElement);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  return within(await screen.findByRole("form", { name: "Send" }, WAIT));
};

describe("Candidate D sweep pages", () => {
  it("matches Swap, disconnected", async () => {
    await renderAfterPublicSwitch(<Trade look={FULL_LOOK} />);
    check("swap");
  });

  it("matches Candidate D's wallet handoff", async () => {
    await renderAfterPublicSwitch(<Trade look={FULL_LOOK} />);
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    await screen.findByRole("dialog", { name: "Connect wallet" }, WAIT);
    check("walletPicker");
  });

  it("matches Swap with a quote, and its token picker", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderAfterPublicSwitch(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    const pay = document.querySelector<HTMLInputElement>("#swap-pay-amount");
    expect(pay).not.toBeNull();
    fireEvent.change(pay as HTMLInputElement, { target: { value: "20" } });
    await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
    check("swapQuoted");
    const token = document.querySelector<HTMLButtonElement>("button.cd-token");
    expect(token).not.toBeNull();
    fireEvent.click(token as HTMLButtonElement);
    await screen.findByRole("dialog", { name: /^Select Token/ }, WAIT);
    check("tokenPicker");
  });

  // The tallest quote the card draws (review round 3 NIT 3), for the
  // 1280x720 fit test: USDC to USDT against a live feed, paid out 6% short,
  // so the graded gap line, Spread and Total vs market (the gap's fee rows),
  // Exchange Rate, Market and the stablecoin shortfall paragraph all show,
  // with the From side over its balance.
  it("matches Swap with the tallest quote", async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/prices": {
          body: {
            prices: { USDC: 0.9999, USDT: 1.0002 },
            live: true,
            sources: { USDC: "defillama", USDT: "defillama" },
            updated_at: { USDC: now - 30, USDT: now - 30 },
          },
        },
        "/api/intent/quote": {
          body: QuoteResponseSchema.parse(quoteWire({ to_amount: "18800000", cost_bps: 300 })),
        },
      }),
    );
    await renderAfterPublicSwitch(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 2_610_000n,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "USDC on Arbitrum - Change token" }, WAIT),
    );
    const picker = await screen.findByRole("dialog", { name: "Select Token, To" }, WAIT);
    fireEvent.click(within(picker).getByRole("gridcell", { name: /^USDT,/ }));
    const arbitrum = await within(picker).findByRole("gridcell", { name: /^Arbitrum/ }, WAIT);
    fireEvent.click(arbitrum);
    const pay = document.querySelector<HTMLInputElement>("#swap-pay-amount");
    expect(pay).not.toBeNull();
    fireEvent.change(pay as HTMLInputElement, { target: { value: "20" } });
    await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
    await waitFor(() => expect(document.querySelector(".cd-quote__warn")).not.toBeNull(), WAIT);
    await waitFor(() => expect(document.querySelector(".cd-note--warn")).not.toBeNull(), WAIT);
    // One line above two rows: the gap's parts, the rate, the market and the
    // shortfall advice are the line's (i) note, never more rows.
    const quote = document.querySelector(".cd-quote") as HTMLElement;
    expect(quote.querySelectorAll(".cd-quote__warn, .cd-quote__gap")).toHaveLength(1);
    expect(
      Array.from(quote.querySelectorAll(".cd-quote__rows > .cd-quote__row > dt"), (dt) =>
        dt.textContent?.trim(),
      ),
    ).toEqual(["Fee (incl. network)", "Payment"]);
    const about = within(quote).getByRole("button", { name: "About the gap to market" });
    fireEvent.click(about);
    const note = document.getElementById(about.getAttribute("aria-controls") ?? "");
    expect(Array.from(note?.querySelectorAll("dt") ?? [], (dt) => dt.textContent)).toEqual([
      "Fees",
      "Spread",
      "Total vs market",
      "Rate",
      "Market",
    ]);
    expect(note?.textContent).toMatch(/about 6\.0% less than you send/);
    fireEvent.click(about);
    check("swapQuotedTall");
  });

  // The tallest messages under Swap, and its tallest To card, for the fit test.
  it("matches Swap declined, under the minimum, and Shielded without a tag", async () => {
    const body = L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> };
    const open = async (routes: Parameters<typeof apiStub>[0], amount: string) => {
      intentAPI.clearQuoteCache();
      vi.stubGlobal("fetch", apiStub(routes));
      await renderAfterPublicSwitch(<Trade look={FULL_LOOK} />, {
        connected: true,
        walletChainId: 8453,
        tokenBalance: 125_430_000n,
      });
      const pay = document.querySelector("#swap-pay-amount") as HTMLInputElement;
      fireEvent.change(pay, { target: { value: amount } });
    };
    await open(
      {
        "/api/intent/quote": {
          body: {
            ...quoteWire({}),
            can_solve: false,
            to_amount: undefined,
            min_to_amount: undefined,
            error: "This route fills at most 15 USDC right now.",
            error_category: "amount_too_large",
            max_from_amount: "15000000",
            settlement_options: [],
          },
        },
      },
      "20",
    );
    await screen.findByRole("button", { name: /^Set to the most this route fills/ }, WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
    check("swapDeclined");
    cleanup();
    await open(
      {
        "/api/capabilities": {
          body: { ...body, capabilities: { ...body.capabilities, order_bounds_usd: { min: 5 } } },
        },
      },
      "1",
    );
    await screen.findByText("Minimum order is $5.", undefined, WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
    check("swapUnderMinimum");
    cleanup();
    await open({}, "20");
    fireEvent.click(await screen.findByRole("radio", { name: /Shielded/ }, WAIT));
    await screen.findByRole("button", { name: "Enter zk.money tag" }, WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(1), WAIT);
    check("swapShielded");
  }, 60_000);

  it.each([
    // 6% short after a 3% fee: every line a Shielded quote can have.
    ["swapShieldedShort", "18800000000000000000", 300, {}],
    // 60% to costs: stopped, its reason and its fee in one card.
    [
      "swapShieldedLoss",
      "8000000000000000000",
      6000,
      {
        prices: { USDC: 1, DAI: 1 },
        live: true,
        sources: { USDC: "defillama", DAI: "defillama" },
        updated_at: { USDC: Date.now() / 1000, DAI: Date.now() / 1000 },
      },
    ],
  ] as const)(
    "matches a Shielded quote at its tallest: %s",
    async (page, payout, costBps, prices) => {
      vi.stubGlobal(
        "fetch",
        apiStub({
          ...("live" in prices && { "/api/prices": { body: prices } }),
          "/api/intent/quote": {
            answer: (request) =>
              quoteWire({
                to_amount: payout,
                min_to_amount: payout,
                cost_bps: costBps,
                recipient_tag: (request as Record<string, unknown>).recipient_tag,
                recipient_address: "0x2222222222222222222222222222222222222222",
              }),
          },
        }),
      );
      const { config } = await renderTrade(<Trade look={FULL_LOOK} />, {
        connected: true,
        walletChainId: 8453,
        tokenBalance: 125_430_000n,
      });
      // zk.money's lookup, answered for any tag.
      const mainnet = config.getClient({ chainId: 1 });
      const request = mainnet.request;
      const owner = "0x2222222222222222222222222222222222222222";
      const answer = encodeAbiParameters(parseAbiParameters("bytes, address"), [
        encodeAbiParameters(parseAbiParameters("address"), [owner]),
        owner,
      ]);
      vi.spyOn(mainnet, "request").mockImplementation((args, options) => {
        const { params } = args as { params?: [{ to?: string }] };
        return params?.[0]?.to?.toLowerCase() === "0x64969fb44091a7e5fa1213d30d7a7e8488edf693"
          ? Promise.resolve(answer)
          : request(args, options);
      });
      const pay = document.querySelector("#swap-pay-amount") as HTMLInputElement;
      fireEvent.change(pay, { target: { value: "20" } });
      fireEvent.click(await screen.findByRole("radio", { name: /Shielded/ }, WAIT));
      fireEvent.change(await screen.findByLabelText("zk.money @tag or link", {}, WAIT), {
        target: { value: "mira" },
      });
      await waitFor(() => expect(document.querySelector(".cd-quote")).not.toBeNull(), WAIT);
      if (page === "swapShieldedLoss")
        await waitFor(() => expect(document.querySelector(".cd-quote__loss")).not.toBeNull(), WAIT);
      check(page);
    },
  );

  it("matches Ramp's Buy and Cash out", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />);
    await tab("Ramp");
    check("buy");
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("tablist", { name: "Ramp" })).getByRole("tab", {
          name: "Cash out",
        }),
      );
    });
    check("cashout");
  });

  it("matches Cash out with its payout rails", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    await renderTrade(
      <OfframpPortContext value={port}>
        <Trade look={FULL_LOOK} />
      </OfframpPortContext>,
      { connected: true },
    );
    await tab("Ramp");
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("tablist", { name: "Ramp" })).getByRole("tab", {
          name: "Cash out",
        }),
      );
    });
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    expandUnavailableApps(await openRampPicker("Payout app"));
    await screen.findByRole("button", { name: "Wise" }, WAIT);
    await screen.findByText("Not available yet", {}, WAIT);
    check("cashoutRails");
  });

  it("matches Swap with the Stealth destination guidance", async () => {
    window.history.replaceState(
      {},
      "",
      "/embed?fromChain=8453&sell=USDC&toChain=42161&buy=USDC&settlement=stealth",
    );
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true, walletChainId: 8453 });
    await waitFor(
      () =>
        expect(document.getElementById("stealth-destination-guidance")?.textContent ?? "").toMatch(
          /Stealth/,
        ),
      WAIT,
    );
    await waitFor(
      () =>
        expect(document.getElementById("stealth-destination-guidance")?.textContent).not.toMatch(
          /Checking/,
        ),
      WAIT,
    );
    check("stealthGuidance");
  });

  it("matches Swap with the wallet on an unsupported network", async () => {
    // 12% short: over the shortfall line's 2%, under the loss check's 50%.
    vi.stubGlobal("fetch", quoted("880000000"));
    await renderAfterPublicSwitch(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 31337,
      tokenBalance: 10_000_000_000n,
    });
    const pay = document.querySelector<HTMLInputElement>("#swap-pay-amount");
    expect(pay).not.toBeNull();
    fireEvent.change(pay as HTMLInputElement, { target: { value: "1000" } });
    await screen.findByRole("button", { name: "Switch to Base" }, WAIT);
    check("wrongChain");
  });

  it("matches Transfer", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true, walletChainId: 8453 });
    await tab("Transfer");
    await screen.findByRole("form", { name: "Send" }, WAIT);
    check("transfer");
  });

  it("matches Transfer with a balance to slide over", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
    await form.findByRole("slider", {}, WAIT);
    check("transferBalance");
  });

  it.each([
    ["transferNotices", "other.eth", "This name has a different address on Arbitrum"],
    ["transferStealthOffer", "mira.gwei", "Send with Stealth"],
    ["transferUnavailable", "down.eth", "Lookup unavailable"],
  ] as const)("matches Transfer at its tallest: %s", async (page, recipient, shown) => {
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
    await form.findByRole("slider", {}, WAIT);
    // The longest network name puts the mismatch on two lines.
    pickUsdcOn("Arbitrum");
    fireEvent.change(form.getByLabelText("To"), { target: { value: recipient } });
    await form.findByText(shown, {}, WAIT);
    check(page);
  });

  it("matches Transfer for a host that sends to addresses only, with recent recipients", async () => {
    localStorage.setItem(
      "xochi.swap.recentRecipients",
      JSON.stringify(["other.eth", "mira.gwei", "longer-name.eth"]),
    );
    await renderTrade(<Trade look={FULL_LOOK} embed={{ sendDestinations: ["address"] }} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    await form.findByRole("slider", {}, WAIT);
    check("transferAddressOnly");
  });

  it("matches Transfer with five recent recipients", async () => {
    localStorage.setItem(
      "xochi.swap.recentRecipients",
      JSON.stringify(
        [
          // As a sent payment stores them: a name keeps its address.
          ["contractor-invoices.studio.eth", "7"],
          [LONG_NAME, "6"],
          ["0x2222222222222222222222222222222222222222"],
          ["other.eth", "3"],
          ["mira.gwei", "4"],
        ].map(([input, digit]) =>
          digit ? { input, name: input, address: `0x${digit.repeat(40)}` } : { input },
        ),
      ),
    );
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    expect(form.getAllByRole("button", { name: /\.eth|\.gwei|0x2222/ })).toHaveLength(5);
    await form.findByRole("slider", {}, WAIT);
    check("transferRecents");
  });

  it("matches Transfer with a 54-character name and a long balance", async () => {
    // WETH: the longest symbol, 18 decimals.
    localStorage.setItem("xochi:send:last-asset", "0x4200000000000000000000000000000000000006");
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 12_034_567_890_123_456_789_012n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    await form.findByText("Balance 12,034.56 WETH", {}, WAIT);
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "2" } });
    fireEvent.change(form.getByLabelText("To"), { target: { value: LONG_NAME } });
    await form.findByText("This name has a different address on Base", {}, WAIT);
    check("transferLongName");
  });

  it("matches Transfer after an invite", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
    pickUsdcOn("Arbitrum");
    fireEvent.change(form.getByLabelText("To"), { target: { value: "plain.eth" } });
    fireEvent.click(await form.findByRole("button", { name: "Invite a friend" }, WAIT));
    await form.findByText("Could not copy invite", {}, WAIT);
    await form.findByRole("slider", {}, WAIT);
    check("transferInvited");
  });

  it("matches Transfer to zk.money with no route", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
    pickUsdcOn("Ethereum");
    fireEvent.change(form.getByLabelText("To"), { target: { value: "mira.zk.money" } });
    await form.findByText(/^No Shielded route/, {}, WAIT);
    await form.findByRole("slider", {}, WAIT);
    check("transferNoRoute");
  });

  it("matches Transfer with a Stealth destination to choose and a refused Paste", async () => {
    vi.stubGlobal("fetch", stealthOnEveryChain());
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
    fireEvent.change(form.getByLabelText("To"), { target: { value: META } });
    await form.findByRole("combobox", { name: "Destination network" }, WAIT);
    fireEvent.click(form.getByRole("button", { name: "Paste" }));
    await form.findByText("Paste into To directly", {}, WAIT);
    await form.findByRole("slider", {}, WAIT);
    check("transferStealthPaste");
  });

  // Through Activity's own "Try again": Trade leaves out Send's "Pay with" row there.
  it("matches Transfer's retried Stealth send, asking again and then answered", async () => {
    vi.stubGlobal("fetch", stealthOnEveryChain());
    localStorage.setItem(
      "xochi.swap.recentRecipients",
      JSON.stringify(["other.eth", "mira.gwei", "longer-name.eth"]),
    );
    const form = await retrySend("st:eth:0x0354…8912");
    await form.findByText("Paste the recipient again.", {}, WAIT);
    await form.findByRole("slider", {}, WAIT);
    check("transferRetryAsk");
    // A bare address has no Stealth: refused, with the network still to choose.
    fireEvent.change(form.getByLabelText("To"), {
      target: { value: "0x2222222222222222222222222222222222222222" },
    });
    await form.findByText("This recipient can't receive with Stealth", {}, WAIT);
    fireEvent.click(form.getByRole("button", { name: "Paste" }));
    await form.findByText("Paste into To directly", {}, WAIT);
    check("transferRetryAddress");
  });

  it("matches Transfer's retried Stealth send to a long name, invited, with a refused Paste", async () => {
    vi.stubGlobal("fetch", stealthOnEveryChain());
    const form = await retrySend(LONG_NAME, LONG_NAME);
    await form.findByText("This recipient can't receive with Stealth", {}, WAIT);
    fireEvent.click(form.getByRole("button", { name: "Invite a friend" }));
    await form.findByText("Could not copy invite", {}, WAIT);
    fireEvent.click(form.getByRole("button", { name: "Paste" }));
    await form.findByText("Paste into To directly", {}, WAIT);
    await form.findByRole("slider", {}, WAIT);
    check("transferRetryInvited");
  });

  it("matches Transfer's Shielded quote", async () => {
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/intent/quote": {
          answer: () =>
            quoteWire({
              to_amount: "4990000000000000000",
              min_to_amount: "4990000000000000000",
              cost_bps: 22,
              recipient_tag: "mira",
              recipient_address: "0x2222222222222222222222222222222222222222",
            }),
        },
      }),
    );
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 10_000_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "5" } });
    fireEvent.change(form.getByLabelText("To"), { target: { value: "mira.zk.money" } });
    await waitFor(() => expect(form.queryByText("Looking up…")).toBeNull(), WAIT);
    fireEvent.click(form.getByRole("button", { name: "Send" }));
    const card = await screen.findByRole("region", { name: "Send quote" }, WAIT);
    await waitFor(() => expect(card.querySelector(".cd-quote")).not.toBeNull(), WAIT);
    check("sendShielded");
  });

  it("matches Transfer's send quote", async () => {
    // A still clock: the quote's countdown reads the same every run.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/intent/quote": {
          answer: (request) => {
            const r = request as Record<string, unknown>;
            return quoteWire({
              to_amount: "4990000",
              min_to_amount: "4990000",
              claim_info: { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 },
              settlement_options: [{ type: "stealth", available: true }],
              eip712: {
                domain: { name: "Xochi", version: "3", chainId: r.from_chain_id },
                types: XOCHI_TYPES,
                primaryType: "XochiIntent",
                message: {
                  wallet: r.wallet,
                  fromChainId: r.from_chain_id,
                  toChainId: r.to_chain_id,
                  fromToken: r.from_token,
                  toToken: r.to_token,
                  fromAmount: r.from_amount,
                  toAmount: "4990000",
                  recipient: r.wallet,
                  settlementPreference: r.settlement_preference,
                  deadline: Math.floor(NOW / 1000) + 300,
                },
              },
            });
          },
        },
      }),
    );
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 10_000_000n,
    });
    await tab("Transfer");
    const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "5" } });
    fireEvent.change(form.getByLabelText("To"), { target: { value: META } });
    await waitFor(() => expect(form.queryByText("Looking up…")).toBeNull(), WAIT);
    fireEvent.click(form.getByRole("button", { name: "Send" }));
    const card = await screen.findByRole("region", { name: "Send quote" }, WAIT);
    await waitFor(() => expect(card.querySelector(".cd-quote")).not.toBeNull(), WAIT);
    check("sendQuote");
  });

  it("matches Claim", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    await tab("Claim");
    check("claim");
  });

  it("matches Activity with twelve rows, the first expanded", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const statuses: [SwapActivityItem["status"], IntentStatus][] = [
      ["pending", "settling"],
      ["completed", "completed"],
      ["failed", "failed"],
      ["expired", "expired"],
      ["completed", "refunded"],
      ["pending", "pending"],
      ["pending", "awaiting_deposit"],
      ["pending", "executing"],
      ["pending", "bridging"],
      ["failed", "failed"],
      ["completed", "completed"],
      ["pending", "settling"],
    ];
    window.localStorage.setItem(
      `${STORAGE_KEYS.localActivityPrefix}${TEST_ACCOUNT.toLowerCase()}`,
      JSON.stringify(statuses.map(([status, intent], i) => row(i, status, intent))),
    );
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    await tab("Activity");
    showHistory();
    await waitFor(
      () =>
        expect(document.querySelectorAll(".activity-feed button.activity-line")).toHaveLength(12),
      WAIT,
    );
    // The newest swap in flight resumes into its flow modal; close it, so the
    // page under it is the one audited (the flow modal has its own pages).
    const flow = screen.queryByRole("dialog", { name: "Settling" });
    if (flow) fireEvent.click(within(flow).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.querySelector('[aria-modal="true"]')).toBeNull(), WAIT);
    await act(async () => {
      document.querySelector<HTMLElement>(".activity-feed button.activity-line")?.click();
    });
    await waitFor(() => expect(document.querySelector(".activity-open")).not.toBeNull(), WAIT);
    check("activity");
  });

  it("matches the Trust row in each state", () => {
    const read = (status: StatusReading["status"]): StatusReading => ({
      proofType: 9,
      jurisdictionId: 1,
      status,
      checkedAt: status === undefined ? null : NOW_S,
      checkedAtMs: status === undefined ? null : NOW_MS,
      failed: false,
    });
    const valid = (left: number) =>
      read({
        state: "valid",
        recordedAt: NOW_S - 6 * 3600,
        expiresAt: NOW_S + left,
        publicInputsHash: HASH,
        proofHash: HASH,
        renewDue: left < 2 * 3600,
      });
    // The unlocks list describes a 0x04 on US rules; these rows hold 0x09s, so
    // a held row reads Valid, as it ships.
    const SCOPE = unlocksScope(1, true);
    const rows = [
      { reading: valid(18 * 3600), signers: [1n, 2n], saving: null },
      { reading: valid(3600 + 12 * 60), signers: [1n, 2n, 3n], saving: null },
      { reading: read(undefined), signers: [], saving: null },
      {
        reading: read({ state: "none" }),
        signers: [],
        saving: { fromBps: 22, toBps: 15, diffBps: 7 },
      },
      { reading: read({ state: "none" }), signers: [], saving: null },
    ].map(({ reading, signers, saving }) => {
      const pick = pickTrust([reading], NOW_MS, 60_000);
      return trustRowView({
        pick,
        record:
          pick.kind === "proof"
            ? { proofType: 9, txHash: `0x${"cd".repeat(32)}`, signers, thresholdM: 2 }
            : null,
        providers: trustSettings.signers,
        tier: { tier: saving === null && pick.kind === "none" ? null : "Verified", fee: "0.15%" },
        scope: SCOPE,
        offer: "two",
        saving,
      });
    });
    render(
      <main className="launch-screen launch-screen--full">
        <div className="widget-panel" role="tabpanel">
          <div className="trade-card">
            <div className="trade-card__body">
              <div className="trade-card__form">
                {/* One settlement block per state, as the card has one Trust row,
                    spaced as the card spaces its parts. */}
                {rows.map((view) => (
                  <div
                    key={view.state + view.tip}
                    className="trade-settlement"
                    style={{ marginBottom: "14px" }}
                  >
                    <div className="trust-order-row" role="group" aria-label="Order">
                      <span className="trust-order-row__type">Market</span>
                      <span className="trust-row-wrap" data-marks={view.badges.length}>
                        <TrustRowButton view={view} onOpen={() => undefined} />
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </main>,
    );
    expect(screen.getAllByRole("group", { name: "Signed by" })).toHaveLength(2);
    check("trustRows");
  });

  it("matches the Trust picker without a proof", () => {
    trust({ settings: trustSettings, state: trustState() });
    expect(screen.getByRole("dialog", { name: /^Trust/ })).toBeTruthy();
    check("trustNone");
  });

  it("matches the Trust picker with a proof, what it reveals open", () => {
    trust({
      settings: trustSettings,
      state: trustState({
        status: {
          state: "valid",
          recordedAt: NOW_S - 6 * 3600,
          expiresAt: NOW_S + 3600,
          publicInputsHash: HASH,
          proofHash: HASH,
          renewDue: true,
        },
        record: {
          proofType: 9,
          txHash: `0x${"cd".repeat(32)}`,
          signers: [1n, 2n],
          thresholdM: 2,
        },
      }),
    });
    // The record's (i) is there; its note floats over the page, not in it.
    expect(screen.getByRole("button", { name: "What the record reveals" })).toBeTruthy();
    check("trustProof");
  });

  it("matches the Trust picker with World ID connectable", () => {
    trust({ settings: worldSettings, state: trustState(), world: worldIdle });
    check("trustWorld");
  });
});
