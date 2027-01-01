// @vitest-environment jsdom

/**
 * Stealth asks for its key signature once, inside the swap action, and never
 * offers a public send.
 *
 * The owner's rule: once the user has chosen Stealth, nothing suggests sending
 * publicly. No "Sign once to set up Stealth." pre-prompt and no separate
 * "Set up Stealth" control: setup rides the swap button. But no wallet request
 * happens until the user separately confirms it (item 461): the first click
 * only arms the setup ("Confirm Stealth setup"), the second derives the keys
 * (the one setup signature) and opens the review on the Stealth quote; the
 * intent signature follows Confirm. Prompts are counted at the mock wallet's RPC.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { SIMPLE_ACCOUNT_FACTORY, TRON_CHAIN_ID } from "@xochi/client";
import { candidateD, querySettlementOption, settlementChosen } from "../../test/look.js";
import { disconnect, switchChain } from "wagmi/actions";
import { TIMEOUTS } from "../../config.js";
import { STORAGE_KEYS } from "../../constants.js";
import { STEALTH_IDENTITY_STORAGE_PREFIX } from "../../lib/stealthIdentity.js";
import { apiStub, renderTrade, TEST_ACCOUNT, L1_STEALTH_CAPABILITIES } from "./harness.js";
import { TOKENS } from "./config.js";
import { SwapPanel } from "./SwapPanel.js";
import { STEALTH_SETUP_CONFIRM, STEALTH_SIGN_WARNING } from "./settlementCopy.js";
import { WALLET_DECLINED } from "../../lib/signFailure.js";
import {
  XOCHI_TYPES,
  computeMetaAddressFromKeys,
  computeStealthAddress,
  deriveStealthKeys,
  deriveStealthOwner,
} from "@xochi/signer";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

const BASE = 8453;
const ETHEREUM = 1;
const SIGNATURE = `0x${"ab".repeat(64)}1b`;
const KEY_PROMPTS = new Set(["personal_sign", "eth_sign"]);
const INTENT_PROMPTS = new Set(["eth_signTypedData_v4"]);

const signableQuote = (r: Record<string, unknown>) =>
  quoteWire({
    to_amount: "4990000",
    min_to_amount: "4965000",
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
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    },
  });

const refusedQuote = () =>
  quoteWire({
    can_solve: false,
    error: "Stealth settlement is not supported on this route",
    error_category: "route_unsupported",
  });

const submitButton = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(".submit-btn");
  if (!button) throw new Error("submit button not rendered");
  return button;
};

/** The swap click that sets up Stealth: arm (no prompt), then confirm. */
async function confirmStealthSetup(prompts: readonly string[]): Promise<void> {
  const before = prompts.filter((method) => KEY_PROMPTS.has(method)).length;
  fireEvent.click(submitButton());
  await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
  expect(prompts.filter((method) => KEY_PROMPTS.has(method))).toHaveLength(before);
  await pastConfirmDelay();
  fireEvent.click(submitButton());
}

/** Wait out the armed setup's confirm delay: a later click is a deliberate confirm. */
async function pastConfirmDelay(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.stealthSetupConfirmDelay + 50));
  });
}

/** Any control or line that steers a Stealth order to a public send. */
function expectNoPublicFallback(): void {
  expect(screen.queryByText(/public instead|publicly instead|try the public|choose public/i)).toBe(
    null,
  );
  expect(screen.queryByText("Sign once to set up Stealth.")).toBeNull();
  // The Public option of the mode picker is the only public control, and it is not chosen.
  const publicControls = [...screen.queryAllByRole("button"), ...screen.queryAllByRole("radio")]
    .filter((control) => /public/i.test(control.textContent ?? ""))
    .filter((control) => control !== querySettlementOption(/^Public/));
  expect(publicControls).toEqual([]);
  if (querySettlementOption(/^Public/)) expect(settlementChosen(/^Public/)).toBe("false");
}

async function openStealthOrder(
  answer: (request: Record<string, unknown>) => unknown,
  keyReply?: Promise<void>,
  origin: typeof TRON_CHAIN_ID | typeof BASE = BASE,
  walletError?: (method: string) => { code: number; message: string } | undefined,
) {
  const prompts: string[] = [];
  const quotes: Record<string, unknown>[] = [];
  const matrix = L1_STEALTH_CAPABILITIES.body as {
    capabilities: { routes: Record<string, unknown>[] };
  };
  const api = apiStub(
    {
      "/api/capabilities": {
        body: {
          ...matrix,
          capabilities: {
            ...matrix.capabilities,
            routes: matrix.capabilities.routes.map((route) =>
              (route.origin as { chain_id: number }).chain_id === BASE
                ? { ...route, exact_output: true }
                : route,
            ),
          },
        },
      },
      "/api/intent/quote": {
        answer: (request) => {
          const body = request as Record<string, unknown>;
          quotes.push(body);
          return answer(body);
        },
      },
    },
    { onWalletRpc: (method) => prompts.push(method), walletError },
  );
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("harness.invalid") && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as { id: number; method: string };
      if (keyReply && KEY_PROMPTS.has(body.method)) {
        const response = api(input, init);
        return keyReply.then(() => response);
      }
      if (INTENT_PROMPTS.has(body.method)) {
        prompts.push(body.method);
        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: SIGNATURE })),
        );
      }
    }
    // A real fetch names the url it answered; the transport refuses a reply that names none.
    return api(input, init).then((response) => {
      Object.defineProperty(response, "url", { value: url });
      return response;
    });
  });

  const originToken = TOKENS[origin].find(
    (token) => token.symbol === (origin === BASE ? "USDC" : "USDT"),
  );
  const ethereumUsdc = TOKENS[ETHEREUM].find((token) => token.symbol === "USDC");
  if (!originToken || !ethereumUsdc) throw new Error("USDC fixture missing");
  const { config } = await renderTrade(
    <SwapPanel
      prefill={{
        nonce: 1,
        fromChainId: origin,
        toChainId: ETHEREUM,
        fromToken: originToken.address,
        toToken: ethereumUsdc.address,
        fromAmount: "",
        settlement: "stealth",
      }}
    />,
    { connected: true, walletChainId: BASE, tokenBalance: 10n ** 12n },
  );
  await waitFor(() => expect(settlementChosen(/^Stealth/)).toBe("true"), WAIT);
  fireEvent.change(document.querySelector("#swap-pay-amount") as HTMLInputElement, {
    target: { value: "5" },
  });
  return { prompts, quotes, config };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
});

describe("Stealth swap signatures", () => {
  it("asks for the key signature once, inside the swap action, then the intent signature", async () => {
    const { prompts, quotes } = await openStealthOrder(signableQuote);
    const keyPrompts = () => prompts.filter((method) => KEY_PROMPTS.has(method));
    const intentPrompts = () => prompts.filter((method) => INTENT_PROMPTS.has(method));

    // Before the click: the swap action itself, live, and nothing asked yet.
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    expect(submitButton().textContent).toMatch(/^(Bridge|Swap) USDC/);
    expect(screen.queryByRole("button", { name: /Set up Stealth/ })).toBeNull();
    expect(keyPrompts()).toEqual([]);
    expect(quotes).toEqual([]);
    expectNoPublicFallback();
    // The key signature is the Stealth key seed: said before it is asked for.
    expect(screen.getByText(STEALTH_SIGN_WARNING)).toBeTruthy();

    // The first click arms the setup and asks nothing; the confirm click
    // brings the key signature, the Stealth quote, and the review.
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    expect(keyPrompts()).toEqual([]);
    expect(quotes).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(STEALTH_SIGN_WARNING)).toBeTruthy();
    await pastConfirmDelay();
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy(), WAIT);
    expect(keyPrompts()).toHaveLength(1);
    expect(intentPrompts()).toEqual([]);
    expect(screen.queryByText(STEALTH_SIGN_WARNING)).toBeNull();
    expect(quotes.length).toBeGreaterThan(0);
    expect(
      quotes.every(
        (q) => q.settlement_preference === "stealth" && q.stealth_meta_address !== undefined,
      ),
    ).toBe(true);
    expect(quotes[0]?.stealth_meta_address).toMatchObject({ chain_id: ETHEREUM });
    expectNoPublicFallback();

    // Confirm: the intent signature, and no second key signature.
    fireEvent.click(screen.getByRole("button", { name: "Confirm swap" }));
    await waitFor(() => expect(intentPrompts()).toHaveLength(1), WAIT);
    expect(keyPrompts()).toHaveLength(1);
  });

  it("asks the wallet nothing until the setup is confirmed, and an edit disarms it", async () => {
    const { prompts: rpc, quotes } = await openStealthOrder(signableQuote);
    const prompts = {
      filtered: () => rpc.filter((m) => KEY_PROMPTS.has(m) || INTENT_PROMPTS.has(m)),
    };
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    const label = submitButton().textContent;
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    // Past the quote debounce: arming alone neither signs nor quotes.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.quoteDebounce + 100));
    });
    expect(prompts.filtered()).toEqual([]);
    expect(quotes).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // An amount edit disarms the setup: the next click arms again, still unsigned.
    fireEvent.change(document.querySelector("#swap-pay-amount") as HTMLInputElement, {
      target: { value: "6" },
    });
    await waitFor(() => expect(submitButton().textContent).toBe(label), WAIT);
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    expect(prompts.filtered()).toEqual([]);
    expect(quotes).toEqual([]);
  });

  it("ignores a double-click's second click: it arms, never confirms", async () => {
    const { prompts, quotes } = await openStealthOrder(signableQuote);
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    // One double-click: the second click carries detail 2.
    fireEvent.click(submitButton(), { detail: 1 });
    fireEvent.click(submitButton(), { detail: 2 });
    await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    // Said in the caption's live region too, not only on the focused button.
    expect(document.querySelector(".settlement-caption")?.textContent).toContain(
      STEALTH_SETUP_CONFIRM,
    );
    // A quick pair of single clicks (detail 1 each) is no confirm either.
    fireEvent.click(submitButton(), { detail: 1 });
    await pastConfirmDelay();
    expect(prompts.filter((m) => KEY_PROMPTS.has(m))).toEqual([]);
    expect(quotes).toEqual([]);
    expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM);
    // A deliberate click after the delay confirms.
    fireEvent.click(submitButton(), { detail: 1 });
    await waitFor(() => expect(prompts.some((m) => KEY_PROMPTS.has(m))).toBe(true), WAIT);
  });

  it("does not confirm the setup on a held Enter", async () => {
    const { prompts, quotes } = await openStealthOrder(signableQuote);
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    const button = submitButton();
    button.focus();
    // Enter activates the button: keydown, then a click with detail 0.
    expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true);
    fireEvent.click(button, { detail: 0 });
    await waitFor(() => expect(button.textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    // Held: the auto-repeat keydown is cancelled, so the browser fires no
    // click for it; a click that still arrives right away is ignored.
    expect(fireEvent.keyDown(button, { key: "Enter", repeat: true })).toBe(false);
    fireEvent.click(button, { detail: 0 });
    expect(fireEvent.keyDown(button, { key: "Enter", repeat: true })).toBe(false);
    await pastConfirmDelay();
    expect(prompts.filter((m) => KEY_PROMPTS.has(m))).toEqual([]);
    expect(quotes).toEqual([]);
    expect(button.textContent).toBe(STEALTH_SETUP_CONFIRM);
    // Released and pressed again: a fresh Enter confirms.
    expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true);
    fireEvent.click(button, { detail: 0 });
    await waitFor(() => expect(prompts.some((m) => KEY_PROMPTS.has(m))).toBe(true), WAIT);
  });

  it("says a declined setup signature plainly, without wallet library text", async () => {
    const { prompts, quotes } = await openStealthOrder(signableQuote, undefined, BASE, (method) =>
      KEY_PROMPTS.has(method) ? { code: 4001, message: "User rejected the request." } : undefined,
    );
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    await confirmStealthSetup(prompts);
    await screen.findByText(WALLET_DECLINED, {}, WAIT);
    expect(prompts.filter((method) => KEY_PROMPTS.has(method))).toHaveLength(1);
    expect(screen.queryByText(/viem|Version:|Details:|User rejected/)).toBeNull();
    expect(quotes).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Declined: back to the swap action, which arms afresh.
    expect(submitButton().textContent).not.toBe(STEALTH_SETUP_CONFIRM);
    expectNoPublicFallback();
    // Candidate D shows one at a time: the answer, or the warning before each request.
    const warned = () => screen.queryByText(new RegExp(STEALTH_SIGN_WARNING)) !== null;
    expect(warned()).toBe(!candidateD());
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    expect(warned()).toBe(true);
    expect(screen.queryByText(WALLET_DECLINED) === null).toBe(candidateD());
  });

  it("quotes the configured identity afresh for identical orders on the payout chain", async () => {
    const owner = deriveStealthKeys(SIGNATURE);
    const keys = computeMetaAddressFromKeys(owner, BASE);
    const payouts = new Set<string>();
    const storageKey = STORAGE_KEYS.stealthPrefix + TEST_ACCOUNT.toLowerCase() + ":" + BASE;
    localStorage.setItem(storageKey, JSON.stringify(keys));
    for (let order = 0; order < 2; order++) {
      const { prompts, quotes } = await openStealthOrder(signableQuote);
      await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
      expect(quotes[0]).toMatchObject({
        settlement_preference: "stealth",
        to_chain_id: ETHEREUM,
        stealth_meta_address: {
          chain_id: ETHEREUM,
          spending_pub_key: keys.spendingPubKey,
          viewing_pub_key: keys.viewingPubKey,
        },
      });
      // Model the venue with a different synthetic ephemeral for each order.
      // Only public keys cross the quote boundary. The owner recovers both.
      const sent = computeStealthAddress(
        { ...keys, chainId: ETHEREUM },
        new Uint8Array(32).fill(order + 1),
      );
      payouts.add(sent.stealthAddress);
      expect(
        deriveStealthOwner(sent, owner.spendingKey, owner.viewingKey).stealthEOA.toLowerCase(),
      ).toBe(sent.stealthAddress);
      if (candidateD() && order === 0) {
        const previous = quotes.length;
        fireEvent.click(screen.getByRole("button", { name: /^To: ?New Stealth address$/ }));
        fireEvent.click(screen.getByRole("menuitemradio", { name: "New Stealth address" }));
        expect(document.querySelector(".quote-details")).toBeNull();
        await waitFor(() => expect(quotes.length).toBeGreaterThan(previous), WAIT);
        expect(quotes.at(-1)?.stealth_meta_address).toEqual(quotes[0]?.stealth_meta_address);
      }
      expect(localStorage.getItem(storageKey)).toBe(JSON.stringify(keys));
      expect(prompts.filter((m) => KEY_PROMPTS.has(m) || INTENT_PROMPTS.has(m))).toEqual([]);
      cleanup();
    }
    expect(payouts.size).toBe(2);
  });

  it("blocks unavailable self identity but accepts a recipient without sender setup", async () => {
    localStorage.setItem(STEALTH_IDENTITY_STORAGE_PREFIX + TEST_ACCOUNT.toLowerCase(), "{}");
    const { prompts, quotes } = await openStealthOrder(signableQuote);
    await screen.findByText(/Stealth unavailable\. Check Transfer/, {}, WAIT);
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(submitButton());
    expect(quotes).toEqual([]);
    expectNoPublicFallback();
    fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
    if (candidateD()) {
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Stealth address or name" }));
    }
    const sheet = within(screen.getByRole("dialog"));
    const field = sheet.getByRole("textbox");
    fireEvent.change(field, { target: { value: "st:eth:0x1234" } });
    await sheet.findByText("Invalid stealth meta-address.", {}, WAIT);
    fireEvent.submit(field.closest("form")!);
    expect(quotes).toEqual([]);
    const shared = "0x0378e5ded02b8d6dd3613cce1ae68138aeab4bb41da113e01fc92c5b6a735e7a61";
    fireEvent.change(field, { target: { value: "st:eth:" + shared } });
    const done = () =>
      sheet.getByRole<HTMLButtonElement>("button", {
        name: candidateD() ? "Done" : "Use recipient",
      });
    await waitFor(() => expect(done().disabled).toBe(false), WAIT);
    fireEvent.click(done());
    await waitFor(() => expect(quotes.length).toBeGreaterThan(0), WAIT);
    expect(quotes[0]?.stealth_meta_address).toEqual({
      chain_id: ETHEREUM,
      spending_pub_key: shared,
      viewing_pub_key: shared,
    });
    expect(quotes[0]?.recipient_address).toBeUndefined();
    expect(prompts.filter((m) => KEY_PROMPTS.has(m) || INTENT_PROMPTS.has(m))).toEqual([]);
    expectNoPublicFallback();
  });

  it.each([
    { name: "edit pay", edits: [["pay", "5.01"]], expected: "5010000" },
    {
      name: "clear and restore pay",
      edits: [
        ["pay", ""],
        ["pay", "5"],
      ],
      expected: "5000000",
    },
    {
      name: "edit and restore pay",
      edits: [
        ["pay", "6"],
        ["pay", "5"],
      ],
      expected: "5000000",
    },
    { name: "switch to receive", edits: [["receive", "4.99"]], expected: "4990000" },
    {
      name: "clear and reenter receive",
      edits: [
        ["receive", "4.99"],
        ["receive", ""],
        ["receive", "4.99"],
      ],
      expected: "4990000",
    },
    {
      name: "restore pay anchor",
      edits: [
        ["receive", "4.99"],
        ["pay", "5"],
      ],
      expected: "5000000",
    },
  ])("requires fresh consent after $name during setup", async ({ edits, expected }) => {
    const reply = Promise.withResolvers<void>();
    const { prompts, quotes } = await openStealthOrder(
      (r) =>
        r.swap_kind === "exact_output"
          ? {
              ...signableQuote({ ...r, from_amount: "5000000" }),
              from_amount: "5000000",
            }
          : signableQuote(r),
      reply.promise,
    );
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    await confirmStealthSetup(prompts);
    await waitFor(() => expect(prompts.some((m) => KEY_PROMPTS.has(m))).toBe(true), WAIT);
    for (const [side, value] of edits) {
      const field = document.querySelector<HTMLInputElement>("#swap-" + side + "-amount")!;
      expect(field.readOnly).toBe(false);
      fireEvent.change(field, { target: { value } });
    }
    expect(quotes).toEqual([]);
    reply.resolve();
    const retry = await screen.findByRole("button", { name: "Get Stealth quote" }, WAIT);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(quotes).toEqual([]);
    fireEvent.click(retry);
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    const receive = edits.at(-1)?.[0] === "receive";
    expect(quotes.map((q) => q[receive ? "output_amount" : "from_amount"])).toEqual([expected]);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(submitButton());
    await screen.findByRole("button", { name: "Confirm swap" }, WAIT);
    expect(prompts.filter((m) => KEY_PROMPTS.has(m))).toHaveLength(1);
    expect(prompts.filter((m) => INTENT_PROMPTS.has(m))).toEqual([]);
  });

  it("drops the setup quote if the user edits and restores while it is in flight", async () => {
    const reply = Promise.withResolvers<void>();
    const { prompts, quotes } = await openStealthOrder(signableQuote, reply.promise);
    const fetch = globalThis.fetch;
    const queued = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetch(input, init);
      if (response.url.includes("/api/intent/quote")) {
        queued.resolve();
        await release.promise;
      }
      return response;
    });
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    await confirmStealthSetup(prompts);
    await waitFor(() => expect(prompts.some((m) => KEY_PROMPTS.has(m))).toBe(true), WAIT);
    reply.resolve();
    await queued.promise;
    const field = document.querySelector<HTMLInputElement>("#swap-pay-amount")!;
    fireEvent.change(field, { target: { value: "6" } });
    fireEvent.change(field, { target: { value: "5" } });
    await act(async () => release.resolve());
    const retry = await screen.findByRole("button", { name: "Get Stealth quote" }, WAIT);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".quote-details")).toBeNull();
    expect(quotes).toHaveLength(1);
    fireEvent.click(retry);
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    expect(quotes).toHaveLength(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(prompts.filter((m) => INTENT_PROMPTS.has(m))).toEqual([]);
  });

  it("does not allocate an edited deposit order until an explicit retry", async () => {
    const reply = Promise.withResolvers<void>();
    // Private deposit quotes are executable. Stop the synthetic request at the
    // quote boundary, before any address could be issued.
    const { prompts, quotes } = await openStealthOrder(refusedQuote, reply.promise, TRON_CHAIN_ID);
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "wallet.session.jwt", wallet: TEST_ACCOUNT.toLowerCase() }),
    );
    try {
      await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
      await confirmStealthSetup(prompts);
      await waitFor(() => expect(prompts.some((m) => KEY_PROMPTS.has(m))).toBe(true), WAIT);
      const field = document.querySelector<HTMLInputElement>("#swap-pay-amount")!;
      fireEvent.change(field, { target: { value: "" } });
      fireEvent.change(field, { target: { value: "5" } });
      reply.resolve();
      const retry = await screen.findByRole("button", { name: "Get Stealth quote" }, WAIT);
      // Allow the full input debounce to elapse before checking that even a
      // wallet with a valid synthetic session did not allocate a deposit.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.quoteDebounce + 100));
      });
      expect(prompts.filter((m) => KEY_PROMPTS.has(m))).toHaveLength(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(quotes).toEqual([]);
      fireEvent.click(retry);
      await waitFor(
        () =>
          expect(quotes[0]).toMatchObject({
            preview: false,
            from_chain_id: TRON_CHAIN_ID,
            settlement_preference: "stealth",
            from_amount: "5000000",
          }),
        WAIT,
      );
      expect(quotes).toHaveLength(1);
    } finally {
      sessionStorage.removeItem(STORAGE_KEYS.walletSession);
    }
  });

  it("does not resume setup review after switching away and back during the prompt", async () => {
    const reply = Promise.withResolvers<void>();
    const { prompts, config } = await openStealthOrder(signableQuote, reply.promise);
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    await confirmStealthSetup(prompts);
    await waitFor(() => expect(prompts.some((m) => KEY_PROMPTS.has(m))).toBe(true), WAIT);
    for (const chainId of [ETHEREUM, BASE]) {
      await act(async () => {
        await switchChain(config, { chainId });
      });
    }
    reply.resolve();
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(prompts.filter((m) => INTENT_PROMPTS.has(m))).toEqual([]);
    expectNoPublicFallback();
  });

  it.each(["disconnect", "switch"])("drops a reviewed self quote on wallet %s", async (change) => {
    const { prompts, config } = await openStealthOrder(signableQuote);
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    await confirmStealthSetup(prompts);
    const confirm = await screen.findByRole("button", { name: "Confirm swap" }, WAIT);
    await act(async () => {
      if (change === "disconnect") await disconnect(config);
      else await switchChain(config, { chainId: ETHEREUM });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
    expect(confirm.isConnected).toBe(false);
    expect(prompts.filter((method) => INTENT_PROMPTS.has(method))).toEqual([]);
    expectNoPublicFallback();
  });

  it("offers no public send when the solver refuses the Stealth route", async () => {
    const { prompts } = await openStealthOrder(refusedQuote);
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    await confirmStealthSetup(prompts);
    await waitFor(() => expect(screen.getByText("No Stealth on this route")).toBeTruthy(), WAIT);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(prompts.filter((method) => KEY_PROMPTS.has(method))).toHaveLength(1);
    expectNoPublicFallback();
  });
});
