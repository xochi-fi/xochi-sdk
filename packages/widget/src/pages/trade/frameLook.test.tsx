// @vitest-environment jsdom

/**
 * A frame that asks for Candidate D on a classic deployment (xochi.fi) draws
 * what a Candidate D deployment (staging) draws, on every screen. Each
 * deployment is its own copy of the widget: a document is configured once.
 */

import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import type { WidgetSettings } from "../../config.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { quoteWire } from "../../test/intentHarness.js";
import { showHistoryWhenReady } from "../../test/history.js";
import { openRampPicker } from "../../test/openRampPicker.js";
import { RECORDED_AT } from "../../test/rampPort.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

/** The registry reads a chain; here an address is only an address. */
vi.mock("../../lib/recipient/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/recipient/index.js")>();
  return {
    ...original,
    resolveRecipient: async (...args: Parameters<typeof original.resolveRecipient>) =>
      args[0].startsWith("0x")
        ? { status: "resolved", recipient: { kind: "address", address: args[0], input: args[0] } }
        : original.resolveRecipient(...args),
  };
});

vi.setConfig({ testTimeout: testBudget({ renders: 2, waits: 4 }), hookTimeout: 60_000 });

async function deploy(settings: Partial<WidgetSettings>, frame: string) {
  vi.resetModules();
  const { configureWidget } = await import("../../config.js");
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "production",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
    ...settings,
  });
  const { Trade } = await import("../Trade.js");
  const { FULL_LOOK, embedLook } = await import("./embedParams.js");
  const harness = await import("./harness.js");
  const { OfframpPortContext } = await import("../../ramp/offramp/port.js");
  const { memoryOfframpPort } = await import("../../test/offrampPort.js");
  const { RampDiscoveryContext } = await import("../../ramp/availability/useRampDiscovery.js");
  const { recordedPort } = await import("../../test/rampPort.js");
  const { clearWalletSession } = await import("../../lib/walletSession.js");
  const { intentAPI } = await import("../../lib/intentAPI.js");
  const account = harness.TEST_ACCOUNT;
  return {
    reset() {
      cleanup();
      window.localStorage.clear();
      clearWalletSession();
      intentAPI.clearQuoteCache();
    },
    async open({ connected = true, search = "", tabs = true } = {}) {
      window.history.replaceState({}, "", `/embed?toChain=42161${search}${frame}`);
      vi.stubGlobal(
        "fetch",
        harness.apiStub({
          "/api/intent/quote": {
            body: QuoteResponseSchema.parse(quoteWire({ to_amount: "19900000", cost_bps: 22 })),
          },
        }),
      );
      await harness.renderTrade(
        <RampDiscoveryContext
          value={{
            ...recordedPort({ account, clock: { t: RECORDED_AT } }),
            onrampCanaryCap: () => "500000000",
          }}
        >
          <OfframpPortContext
            value={Object.assign(
              memoryOfframpPort({ account, makerRails: ["revolut", "wise", "venmo"] }),
              { spendable: async () => 125_430_000n },
            )}
          >
            <Trade look={tabs ? FULL_LOOK : embedLook({ layout: "swap" })} />
          </OfframpPortContext>
        </RampDiscoveryContext>,
        { connected, tokenBalance: 125_430_000n, ...(connected && { walletChainId: 8453 }) },
      );
    },
  };
}

let staging: Awaited<ReturnType<typeof deploy>>;
let xochi: typeof staging;
beforeAll(async () => {
  staging = await deploy({ deployment: "staging", look: "candidate-d" }, "");
  xochi = await deploy(
    { deployment: "production", embedPresentations: ["candidate-d"] },
    "&presentation=candidate-d",
  );
});
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: RECORDED_AT }));
afterEach(() => {
  staging.reset();
  xochi.reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

/** The whole page, sheets included; React's ids renumbered by first appearance. */
const page = (): string => {
  const ids = new Map<string, string>();
  return document.documentElement.outerHTML
    .replace(
      /_r_[0-9a-z]+_/g,
      (id) => ids.get(id) ?? (ids.set(id, `id${ids.size}`), `id${ids.size - 1}`),
    )
    .replace(/&amp;presentation=candidate-d|presentation=candidate-d&amp;/g, "")
    .replace(/></g, ">\n<");
};

type Snap = () => void;
const same = (
  screenName: string,
  steps: (open: typeof staging.open, snap: Snap) => Promise<void>,
) =>
  it(`draws ${screenName} as a Candidate D deployment does`, async () => {
    const run = async (deployment: typeof staging) => {
      const pages: string[] = [];
      await steps(deployment.open, () => void pages.push(page()));
      deployment.reset();
      return pages;
    };
    const wanted = await run(staging);
    expect(wanted[0]).toContain('data-look="candidate-d"');
    expect(await run(xochi)).toEqual(wanted);
  });

const click = async (element: HTMLElement) => act(async () => void fireEvent.click(element));
const tab = (name: string) => click(screen.getByRole("tab", { name: new RegExp(`^${name}`) }));
const type = (label: string, value: string, at: Pick<typeof screen, "getByLabelText"> = screen) =>
  act(async () => void fireEvent.change(at.getByLabelText(label), { target: { value } }));
const sendForm = () => within(screen.getByRole("form", { name: "Send" }));
const shown = (selector: string) =>
  waitFor(() => expect(document.querySelector(selector)).not.toBeNull(), WAIT);
const META = `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`;

same("Swap, its picker, Shielded and its quote", async (open, snap) => {
  await open();
  snap();
  await click(document.querySelector<HTMLElement>("button.cd-token")!);
  await screen.findByRole("dialog", { name: /^Select Token/ }, WAIT);
  snap();
  await click(screen.getByRole("button", { name: /^(Close|Back)/ }));
  await act(async () => {
    fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "20" } });
  });
  await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
  snap();
  await click(screen.getByRole("radio", { name: /Shielded/ }));
  await screen.findByRole("button", { name: "Enter zk.money tag" }, WAIT);
  snap();
});

same("a frame without tabs", async (open, snap) => {
  await open({ tabs: false });
  snap();
});

same("Send, its picker and its review", async (open, snap) => {
  await open();
  await tab("Transfer");
  await screen.findByRole("slider", {}, WAIT);
  snap();
  await click(screen.getByRole("button", { name: "USDC on Base - Change token" }));
  await screen.findByRole("dialog", { name: "Select Token, From" }, WAIT);
  snap();
  await click(screen.getByRole("button", { name: /^(Close|Back)/ }));
  await type("To", "0x2222222222222222222222222222222222222222", sendForm());
  await type("Amount", "5", sendForm());
  await shown(".send-mode");
  snap();
  await click(sendForm().getByRole("button", { name: "Send" }));
  await screen.findByRole("region", { name: "Review send" }, WAIT);
  snap();
});

same("Send to a Stealth address and its quote", async (open, snap) => {
  await open();
  await tab("Transfer");
  const form = sendForm();
  await type("Amount", "5", form);
  await type("To", META, form);
  await waitFor(() => expect(form.queryByText("Looking up…")).toBeNull(), WAIT);
  snap();
  await click(form.getByRole("button", { name: "Send" }));
  const quote = await screen.findByRole("region", { name: "Send quote" }, WAIT);
  await waitFor(() => expect(quote.querySelector(".trade-card")).not.toBeNull(), WAIT);
  snap();
});

same("a host's Send to addresses only", async (open, snap) => {
  await open({ search: "&sendDestinations=address" });
  await tab("Transfer");
  await screen.findByRole("slider", {}, WAIT);
  snap();
});

same("Receive", async (open, snap) => {
  await open();
  await tab("Transfer");
  await click(screen.getByRole("button", { name: "Receive" }));
  snap();
});

same("Buy without a wallet and its list of apps", async (open, snap) => {
  await open({ connected: false });
  await tab("Ramp");
  snap();
  await openRampPicker("Payment app");
  snap();
});

same("Buy, before and after an amount, and its picker", async (open, snap) => {
  await open();
  await tab("Ramp");
  snap();
  await type("USDC to receive", "25");
  await screen.findByRole("button", { name: /^Payment app: / }, WAIT);
  await waitFor(() => expect(document.body.textContent).not.toContain("Checking…"), WAIT);
  await screen.findByText("Peer quote unavailable. Try again.", {}, WAIT);
  snap();
  await openRampPicker("Payment app");
  snap();
  await click(screen.getByRole("button", { name: "Close" }));
  await type("USDC to receive", "501");
  await screen.findAllByText("Limit: 500 USDC", {}, WAIT);
  snap();
});

same("Cash out, its picker and its review", async (open, snap) => {
  await open();
  await tab("Ramp");
  await tab("Cash out");
  await screen.findByRole("slider", {}, WAIT);
  snap();
  await type("USDC to cash out", "25");
  await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
  await screen.findByText(/^Valid until/, {}, WAIT);
  snap();
  await openRampPicker("Payout app");
  snap();
});

same("Activity and its history", async (open, snap) => {
  await open();
  await tab("Activity");
  await showHistoryWhenReady();
  await shown(".activity-empty, .activity-signin");
  snap();
});

it("reports a bug as seen in the frame's look", async () => {
  await xochi.open();
  await tab("Activity");
  // Recorded, not sent: nothing leaves the test.
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (_: string, init?: RequestInit) => {
    sent.push(String(init?.body));
    return new Response(null, { status: 201 });
  });
  await click(screen.getAllByRole("button", { name: "Report a bug" }).at(-1)!);
  const form = within(screen.getByRole("dialog", { name: "Report a bug" }));
  fireEvent.change(form.getByRole("textbox"), { target: { value: "test" } });
  await click(form.getByRole("button", { name: "Send" }));
  const report = sent.find((body) => body.includes("submission_id"));
  expect(JSON.parse(report ?? "{}")).toMatchObject({ widget: { look: "candidate-d" } });
});
