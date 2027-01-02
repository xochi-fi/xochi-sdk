// @vitest-environment jsdom

/**
 * The live zk.money destination and privacy shortcut. Direct Aztec settlement
 * remains gated (#142); the Ethereum DAI deposit is Public.
 *
 * Rendered through the real panel: zk.money pins DAI on Ethereum, keeps the
 * privacy navigation visible, shows one tag field, and every quote request carries
 * the normalized `recipient_tag` and no `recipient_address`. The Worker's
 * lookup failures distinguish missing tags from outages, which retry only on tap.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Config } from "@wagmi/core";
import { encodeAbiParameters, parseAbiParameters, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildDepositAttestationMessage, type DepositAttestationFields } from "@xochi/signer";
import {
  QUOTE_DEBOUNCE_MS,
  QuoteResponseSchema,
  SIMPLE_ACCOUNT_FACTORY,
  TRON_CHAIN_ID,
} from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import {
  renderTrade,
  apiStub,
  TEST_ACCOUNT,
  type FetchStub,
  type StubbedRoute,
} from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { STEALTH_SETUP_CONFIRM } from "./settlementCopy.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { findTokenBySymbol, TRON_ORIGIN_LIVE } from "./config.js";
import { parseWidgetCapabilities } from "../../hooks/useCapabilities.js";
import { TRUST_FEATURES_OFF } from "@xochi/client";
import { DEPOSIT_ATTESTATION_PIN, TIMEOUTS } from "../../config.js";
import { STORAGE_KEYS } from "../../constants.js";
import {
  candidateD,
  legFace,
  legNetworkButton,
  zkMoneyReceiveLeg,
  payLabel,
  settlementChosen,
  settlementGroup,
  settlementOption,
} from "../../test/look.js";

const originalDepositSigner = DEPOSIT_ATTESTATION_PIN.signer;

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

const TAG = "memory-rocky";
/** Where the answer about a tag stands: Candidate D's line under it, or classic's box. */
const tagAnswer = () =>
  document.querySelector(candidateD() ? ".zkmoney-recipient__error" : ".error-title");
const BOUND_ADDRESS = "0x2222222222222222222222222222222222222222";
const CAPABILITY_CHAIN_IDS = [8453, 1, 42161] as const;
const capabilityToken = (symbol: string, roles: readonly string[]) => {
  const deployments = CAPABILITY_CHAIN_IDS.flatMap((chainId) => {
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

/** A live matrix that fills DAI on Ethereum from Base USDC. */
const CAPABILITIES = {
  body: {
    source: "live",
    capabilities: {
      cross_chain_only: true,
      stealth_chains: [1],
      chains: [
        { chain_id: 8453, chain_name: "Base", vm_type: "evm" },
        {
          chain_id: 1,
          chain_name: "Ethereum",
          vm_type: "evm",
          stealth_factory_address: SIMPLE_ACCOUNT_FACTORY,
        },
        { chain_id: 42161, chain_name: "Arbitrum", vm_type: "evm" },
      ],
      tokens: [
        capabilityToken("USDC", ["origin", "destination"]),
        capabilityToken("DAI", ["destination"]),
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
          privacy_modes: ["public", "stealth"],
        },
        {
          origin: { chain_id: 8453, token: "USDC" },
          destination: { kind: "zk_money", token: "DAI" },
          privacy_modes: ["public"],
        },
      ],
    },
  },
} satisfies StubbedRoute;

/**
 * 1000 USDC in, 998 DAI out, as a preview (the panel is disconnected) that
 * echoes the tag and the address the Worker bound for it.
 */
const taggedFields = {
  to_amount: "998000000000000000000",
  min_to_amount: "996000000000000000000",
  cost_bps: 22,
  recipient_tag: TAG,
  recipient_address: BOUND_ADDRESS,
};
const taggedQuote = QuoteResponseSchema.parse(quoteWire({ preview: true, ...taggedFields }));
/** The same quote, executable. */
const executableTaggedQuote = QuoteResponseSchema.parse(quoteWire(taggedFields));

/** The Worker's refusal of a tag it could not resolve. */
const unresolved = QuoteResponseSchema.parse(
  quoteWire({
    can_solve: false,
    error: `${TAG}.zk.money did not resolve`,
    error_category: "tag_unresolved",
    settlement_options: [],
  }),
);

const unavailable = quoteWire({
  success: false,
  can_solve: false,
  error: `Can't look up @${TAG}. Try again.`,
  error_category: "tag_resolution_unavailable",
  settlement_options: [],
});

/** Serves `quote` and records every quote request body. */
function recordingStub(
  quote: unknown,
  bodies: Record<string, unknown>[],
  status = 200,
  capabilities: StubbedRoute = CAPABILITIES,
  walletMethods?: string[],
  authorizations?: (string | null)[],
): FetchStub {
  const rest = apiStub(
    {
      "/api/intent/quote": { body: quote, status },
      "/api/capabilities": capabilities,
    },
    { onWalletRpc: (method) => walletMethods?.push(method) },
  );
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/intent/quote") && typeof init?.body === "string") {
      const body: unknown = JSON.parse(init.body);
      if (typeof body === "object" && body !== null) {
        bodies.push({ ...body });
        authorizations?.push(new Headers(init.headers).get("Authorization"));
      }
    }
    return rest(input, init);
  };
}

// Candidate D's recipient menu trigger joins the hidden "To: " to the label.
const namedRecipient = () =>
  screen.getByRole("button", {
    name: candidateD() ? new RegExp(`^To: ?${TAG}\\.zk\\.money$`) : `To: ${TAG}.zk.money`,
  });
/** The inline recipient field (classic), or none: Candidate D enters it in a sheet. */
const recipientField = () => screen.queryByLabelText<HTMLInputElement>("zk.money @tag or link");
const tagField = () => screen.getByLabelText<HTMLInputElement>("zk.money @tag or link");
const receiveField = () => screen.getByLabelText<HTMLInputElement>("Amount to receive");

/**
 * The recipient entry: classic's sheet field, or Candidate D's menu, its
 * "Enter …" item and the "Recipient · To" sub-page's field.
 */
function openRecipientSheet() {
  fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
  if (!candidateD())
    return screen.getByRole<HTMLInputElement>("textbox", {
      name: settlementChosen(/^Stealth/) === "true" ? "Stealth address or name" : "Name or address",
    });
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Enter / }));
  return within(screen.getByRole("dialog", { name: "Recipient, To" })).getByRole<HTMLInputElement>(
    "textbox",
  );
}

/** Back to the wallet: classic's "Use my wallet", or the same in Candidate D's menu. */
function resetRecipient() {
  if (candidateD()) {
    fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
    fireEvent.click(
      screen.getByRole("menuitemradio", {
        name: settlementChosen(/^Stealth/) === "true" ? "New Stealth address" : /^Your wallet/,
      }),
    );
    return;
  }
  openRecipientSheet();
  fireEvent.click(screen.getByRole("button", { name: "Use my wallet" }));
}

function stubTagLookup(config: Config, address: `0x${string}` = BOUND_ADDRESS) {
  const mainnetClient = config.getClient({ chainId: 1 });
  const request = mainnetClient.request;
  const ensResolution = encodeAbiParameters(parseAbiParameters("bytes, address"), [
    encodeAbiParameters(parseAbiParameters("address"), [address]),
    BOUND_ADDRESS,
  ]);
  const calls: unknown[] = [];
  const resolveAlias = vi.spyOn(mainnetClient, "request").mockImplementation((args, options) => {
    const { method, params } = args as { method: string; params?: [{ to?: string }] };
    const call = method === "eth_call" ? params?.[0] : undefined;
    if (call?.to?.toLowerCase() === "0x64969fb44091a7e5fa1213d30d7a7e8488edf693") {
      calls.push(call);
      return Promise.resolve(ensResolution);
    }
    return request(args, options);
  });
  return { calls, resolveAlias };
}

function chooseTag(config: Config, input = `@${TAG.toUpperCase()}`) {
  stubTagLookup(config);
  fireEvent.change(tagField(), { target: { value: input } });
}

async function offeredZkMoneyShortcut(): Promise<HTMLButtonElement> {
  return waitFor(() => {
    const shortcut = settlementOption(/^Shielded/);
    if (shortcut.disabled) throw new Error("zk.money route not offered yet");
    return shortcut;
  }, WAIT);
}

async function quoteToTag(
  quote: unknown,
  connected = false,
  status = 200,
  input?: string,
  amount = "1000",
): Promise<Record<string, unknown>[]> {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", recordingStub(quote, bodies, status));
  const { config } = await renderTrade(<SwapPanel />, {
    connected,
    walletChainId: connected ? 8453 : undefined,
    tokenBalance: connected ? 10n ** 12n : undefined,
  });
  fireEvent.click(await offeredZkMoneyShortcut());
  const account = screen.getByRole<HTMLAnchorElement>("link", {
    name: "Create account (opens in new tab)",
  });
  expect(account.href).toBe("https://wallet.zk.money/");
  expect(account.target).toBe("_blank");
  expect(account.rel).toBe("noopener noreferrer");
  chooseTag(config, input);
  fireEvent.change(screen.getByLabelText<HTMLInputElement>(payLabel()), {
    target: { value: amount },
  });
  return bodies;
}

beforeEach(() => {
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.useRealTimers();
  window.history.replaceState({}, "", "/");
  intentAPI.clearQuoteCache();
  // configureWidget freezes the pin (the Candidate D run configures first).
  if (!Object.isFrozen(DEPOSIT_ATTESTATION_PIN))
    Object.assign(DEPOSIT_ATTESTATION_PIN, { signer: originalDepositSigner });
  sessionStorage.removeItem(STORAGE_KEYS.walletSession);
});

describe("zk.money destination", () => {
  it("pins DAI on Ethereum through the privacy shortcut and quotes with the tag only", async () => {
    const bodies = await quoteToTag(taggedQuote);

    expect(zkMoneyReceiveLeg().textContent).toContain("DAI");
    expect(settlementChosen(/^Shielded/)).toBe("true");

    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    expect(bodies.length).toBeGreaterThan(0);
    const dai = findTokenBySymbol(1, "DAI");
    expect(dai).toBeDefined();
    for (const body of bodies) {
      expect(body.recipient_tag).toBe(TAG);
      expect(body).not.toHaveProperty("recipient_address");
      expect(body.to_chain_id).toBe(1);
      expect(String(body.to_token).toLowerCase()).toBe(dai!.address.toLowerCase());
      expect(body.settlement_preference).toBe("public");
    }

    const receipt = document.querySelector(".quote-details")?.textContent ?? "";
    // Candidate D: To holds the tag and the amount.
    expect(receipt?.includes(`@${TAG} receives 998`)).toBe(!candidateD());
    expect(receiveField().value).toBe("998");
    expect(receipt).toContain("zk.money takes about $0.40");
  });

  it("reads a bare word in the zk.money field as the tag", async () => {
    const bodies = await quoteToTag(taggedQuote, false, 200, TAG.toUpperCase());
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) expect(body.recipient_tag).toBe(TAG);
  });

  it("never looks up an address pasted without 0x as a tag", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", recordingStub(taggedQuote, bodies));
    const { config } = await renderTrade(<SwapPanel />, { connected: true });
    fireEvent.click(await offeredZkMoneyShortcut());
    fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1000" } });
    const { calls } = stubTagLookup(config);
    vi.useFakeTimers();
    try {
      fireEvent.change(tagField(), {
        target: { value: "d8da6bf26964af9d7eed9e03e53415d37aa96045" },
      });
      await act(() => vi.advanceTimersByTimeAsync(QUOTE_DEBOUNCE_MS * 2));
      expect(calls).toHaveLength(0);
      expect(bodies).toHaveLength(0);
      expect(document.querySelector(".quote-details")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    // Candidate D: the empty field, read as its placeholder's 0.
    [undefined, candidateD() ? "" : "—"],
    ["0", "0"],
  ])("distinguishes an omitted tagged payout from a known zero (%s)", async (payout, display) => {
    const bodies = await quoteToTag(
      QuoteResponseSchema.parse(
        quoteWire({ preview: true, ...taggedFields, to_amount: payout, min_to_amount: payout }),
      ),
    );
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
      expect(
        document
          .querySelector(".amount-input.output")
          ?.closest(".quoting, .cd-field__row--quoting"),
      ).toBeNull();
      expect(receiveField().value).toBe(display);
      expect(Boolean(document.querySelector(".quote-details"))).toBe(payout !== undefined);
    }, WAIT);
  });

  it("shows the Shielded To amount as 0 before a quote, as Public does", async () => {
    vi.stubGlobal("fetch", recordingStub(taggedQuote, []));
    await renderTrade(<SwapPanel />, { connected: true });
    const publicField = receiveField();
    expect(publicField.value).toBe("");
    expect(publicField.placeholder).toBe("0");
    fireEvent.click(await offeredZkMoneyShortcut());
    expect(receiveField().value).toBe("");
    expect(receiveField().placeholder).toBe("0");
    expect(receiveField().value).not.toBe("—");
  });

  it("quotes a canonical link and drops held output immediately on edit or clear", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", recordingStub(executableTaggedQuote, bodies));
    const { config } = await renderTrade(<SwapPanel />, { connected: true, walletChainId: 8453 });
    fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1000" } });
    fireEvent.click(await offeredZkMoneyShortcut());
    expect(receiveField().value).toBe("");
    expect(screen.queryByRole("button", { name: /^To:/ })).toBeNull();
    expect(bodies.every((body) => !("recipient_tag" in body))).toBe(true);
    chooseTag(config, `https://zk.money/@${TAG.toUpperCase()}`);
    await waitFor(() => expect(receiveField().value).toBe("998"), WAIT);
    expect(bodies.at(-1)?.recipient_tag).toBe(TAG);
    fireEvent.change(tagField(), { target: { value: "@replacement" } });
    expect(receiveField().value).toBe("");
    expect(document.querySelector(".quote-details")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>(".submit-btn")?.disabled).toBe(true);
    fireEvent.change(tagField(), { target: { value: "" } });
    expect(receiveField().value).toBe("");
    expect(screen.getByLabelText(payLabel())).toHaveProperty("value", "1000");
  });

  it("ignores an in-flight tagged quote after the destination changes", async () => {
    const bodies: Record<string, unknown>[] = [];
    const reply = recordingStub(executableTaggedQuote, bodies);
    let release: (() => void) | undefined;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const result = await reply(input, init);
      if (typeof init?.body === "string" && JSON.parse(init.body).recipient_tag === TAG) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return result;
    });
    const { config } = await renderTrade(<SwapPanel />, { connected: true, walletChainId: 8453 });
    fireEvent.click(await offeredZkMoneyShortcut());
    chooseTag(config);
    fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1000" } });
    await waitFor(() => expect(release).toBeTypeOf("function"), WAIT);
    fireEvent.click(settlementOption(/^Public/));
    await act(async () => release?.());
    expect(receiveField().value).toBe("");
    expect(document.querySelector(".quote-details")).toBeNull();
    expect(screen.queryByRole("button", { name: "Review swap" })).toBeNull();
  });

  // It sets the attestation pin to a test signer, which configureWidget
  // freezes: the Candidate D run configures the widget, so only classic runs it.
  it.skipIf(!TRON_ORIGIN_LIVE || Object.isFrozen(DEPOSIT_ATTESTATION_PIN))(
    "restores a Tron tag retry and binds its refund only after explicit authenticated allocation",
    async () => {
      const bodies: Record<string, unknown>[] = [];
      const walletMethods: string[] = [];
      const authorizations: (string | null)[] = [];
      const refund = "TNaRAoLUyYEV2uF7GUrzSjRQTU8v5ZJ5VR";
      const usdt = findTokenBySymbol(TRON_CHAIN_ID, "USDT");
      const dai = findTokenBySymbol(1, "DAI");
      if (!usdt || !dai) throw new Error("missing Tron tag deployments");
      // Published Anvil account 0, matching the genuine-signature safety tests.
      const attester = privateKeyToAccount(
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      );
      Object.assign(DEPOSIT_ATTESTATION_PIN, { signer: attester.address });
      const fields: DepositAttestationFields = {
        intent_id: "11111111-1111-1111-1111-111111111111",
        quote_id: "22222222-2222-2222-2222-222222222222",
        wallet: TEST_ACCOUNT,
        from_chain_id: TRON_CHAIN_ID,
        from_token: usdt.address,
        from_amount: "1000000000",
        deposit_address: "TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9",
        deposit_deadline: Math.floor(Date.now() / 1000) + 1800,
        refund_address: refund,
        to_chain_id: 1,
        to_token: dai.address,
        to_amount: "998000000000000000000",
        min_to_amount: "996000000000000000000",
        recipient: BOUND_ADDRESS,
        stealth_spending_pub_key: null,
        stealth_viewing_pub_key: null,
        settlement_preference: "public",
      };
      const attestation = await attester.signMessage({
        message: buildDepositAttestationMessage(fields),
      });
      const capabilities = {
        body: {
          ...CAPABILITIES.body,
          capabilities: {
            ...CAPABILITIES.body.capabilities,
            chains: [
              ...CAPABILITIES.body.capabilities.chains,
              { chain_id: TRON_CHAIN_ID, chain_name: "Tron", vm_type: "tvm" },
            ],
            tokens: [
              ...CAPABILITIES.body.capabilities.tokens,
              {
                symbol: "USDT",
                roles: ["origin"],
                decimals: usdt.decimals,
                addresses: { [TRON_CHAIN_ID]: usdt.address },
              },
            ],
            routes: [
              ...CAPABILITIES.body.capabilities.routes,
              {
                origin: { chain_id: TRON_CHAIN_ID, token: "USDT" },
                destination: { kind: "zk_money", token: "DAI" },
                privacy_modes: ["public"],
              },
            ],
          },
        },
      };
      vi.stubGlobal(
        "fetch",
        recordingStub(taggedQuote, bodies, 200, capabilities, walletMethods, authorizations),
      );
      await renderTrade(
        <SwapPanel
          prefill={{
            nonce: 1,
            fromChainId: TRON_CHAIN_ID,
            fromToken: usdt.address,
            toChainId: 1,
            toToken: dai.address,
            fromAmount: "1000000000",
            settlement: "public",
            recipientTag: TAG,
            refundAddress: refund,
          }}
        />,
        { connected: true, walletChainId: 8453 },
      );
      await screen.findByText(`@${TAG} receives 998 DAI, or a full refund.`, {}, WAIT);
      expect(zkMoneyReceiveLeg().textContent).toContain("DAI");
      expect(tagField().value).toBe(`@${TAG}`);
      expect(document.querySelector<HTMLInputElement>("#swap-refund")?.value).toBe(refund);
      expect(
        document.querySelector<HTMLInputElement>("#swap-refund")?.getAttribute("aria-invalid"),
      ).toBe("false");
      for (const body of bodies) {
        expect(body).toMatchObject({
          preview: true,
          from_chain_id: TRON_CHAIN_ID,
          from_token: usdt.address,
          from_amount: "1000000000",
          to_chain_id: 1,
          to_token: dai.address,
          recipient_tag: TAG,
          refund_address: refund,
          settlement_preference: "public",
        });
        expect(body).not.toHaveProperty("allocation_key");
        expect(body).not.toHaveProperty("wallet");
        expect(body).not.toHaveProperty("recipient_address");
      }
      expect(
        walletMethods.filter(
          (method) => method === "personal_sign" || method.startsWith("eth_sign"),
        ),
      ).toEqual([]);
      const quotedBodies = bodies.length;
      fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "" } });
      await waitFor(() => expect(document.querySelector(".quote-details")).toBeNull(), WAIT);
      expect(bodies).toHaveLength(quotedBodies);
      fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1000" } });
      await screen.findByText(`@${TAG} receives 998 DAI, or a full refund.`, {}, WAIT);
      sessionStorage.setItem(
        STORAGE_KEYS.walletSession,
        JSON.stringify({ token: "wallet.session.jwt", wallet: TEST_ACCOUNT.toLowerCase() }),
      );
      vi.stubGlobal(
        "fetch",
        recordingStub(
          quoteWire({
            preview: false,
            intent_id: fields.intent_id,
            quote_id: fields.quote_id,
            to_amount: fields.to_amount,
            min_to_amount: fields.min_to_amount,
            payment_method: "deposit",
            gasless: false,
            deposit_address: fields.deposit_address,
            deposit_deadline: fields.deposit_deadline,
            deposit_attestation: attestation,
            recipient_tag: TAG,
            recipient_address: fields.recipient,
            route: { settlement_type: "public" },
          }),
          bodies,
          200,
          capabilities,
          walletMethods,
          authorizations,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Review & reserve route" }));
      const continueButton = await screen.findByRole<HTMLButtonElement>(
        "button",
        { name: "Continue" },
        WAIT,
      );
      expect(continueButton.disabled).toBe(false);
      const allocated = bodies.filter((body) => body.preview === false);
      expect(allocated).toHaveLength(1);
      expect(allocated[0]).toMatchObject({
        wallet: TEST_ACCOUNT,
        recipient_tag: TAG,
        refund_address: refund,
        allocation_key: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        ),
      });
      expect(authorizations[bodies.findIndex((body) => body.preview === false)]).toBe(
        "Bearer wallet.session.jwt",
      );
      expect(
        walletMethods.filter(
          (method) => method === "personal_sign" || method.startsWith("eth_sign"),
        ),
      ).toEqual([]);
    },
    testBudget({ renders: 1, waits: 4 }),
  );

  it("says a typed tag was not found, asking for no quote", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", recordingStub(taggedQuote, bodies));
    const { config } = await renderTrade(<SwapPanel />, { connected: true });
    stubTagLookup(config, zeroAddress);
    fireEvent.click(await offeredZkMoneyShortcut());
    fireEvent.change(tagField(), { target: { value: "@nobody" } });
    expect(screen.queryByRole("link", { name: /Create account/ }) === null).toBe(candidateD());
    await screen.findByText("zk.money tag not found. Check the spelling.", {}, WAIT);
    expect(screen.getByRole("link", { name: /Create account/ })).toBeTruthy();
    expect(bodies).toEqual([]);
  });

  it("offers spelling guidance without retry for a confirmed missing tag", async () => {
    await quoteToTag(unresolved, true);

    await waitFor(
      () => expect(tagAnswer()?.textContent).toBe(`@${TAG} not found. Check the spelling.`),
      WAIT,
    );
    // The Worker's verdict is final: no Retry is offered for it.
    expect(document.querySelector(".error-retry-btn")).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(document.querySelector(".error-suggestion")).toBeNull();
    expect(document.body.textContent).not.toContain("No funds moved");
    expect(Boolean(document.querySelector(".error-display"))).toBe(!candidateD());
    // Whoever has no account gets zk.money's sign-up back.
    expect(screen.getByRole("link", { name: /Create account/ })).toBeTruthy();
    expect(tagField().value).toBe(`@${TAG.toUpperCase()}`);
    expect(document.querySelector<HTMLButtonElement>(".submit-btn")?.disabled).toBe(true);
  });

  it("retains the tag and route through a 503 and retries lookup only on tap", async () => {
    const bodies = await quoteToTag(unavailable, true, 503);
    const retry = await screen.findByRole<HTMLButtonElement>(
      "button",
      { name: "Retry lookup" },
      WAIT,
    );
    // Candidate D: the main button is the one retry, so its line does not repeat it.
    expect(tagAnswer()?.textContent).toBe(
      candidateD() ? `Can't look up @${TAG}.` : `Can't look up @${TAG}. Try again.`,
    );
    expect(retry.classList.contains("submit-btn")).toBe(candidateD());
    expect(document.querySelector(".error-suggestion")).toBeNull();
    expect(document.querySelector(".error-reason")).toBeNull();
    expect(screen.queryByRole("button", { name: "New quote" })).toBeNull();
    expect(document.querySelector(".error-countdown")).toBeNull();
    expect(document.querySelector(".quote-details")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>(".submit-btn")?.disabled).toBe(!candidateD());
    expect(tagField().value).toBe(`@${TAG.toUpperCase()}`);
    expect(screen.getByLabelText<HTMLInputElement>(payLabel()).value).toBe("1000");
    expect(zkMoneyReceiveLeg().textContent).toContain("DAI");
    expect(bodies).toHaveLength(1);
    const errorText = tagAnswer()?.textContent ?? "";
    expect(errorText).not.toMatch(/HTTP|RPC|provider|stack|network|busy|quote_id/i);

    vi.useFakeTimers();
    try {
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(bodies).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }

    vi.stubGlobal("fetch", recordingStub(executableTaggedQuote, bodies));
    fireEvent.click(retry);
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual({ ...bodies[0], deadline: bodies[1]?.deadline });
    expect(Number(bodies[1]?.deadline)).toBeGreaterThanOrEqual(Number(bodies[0]?.deadline));
    expect(bodies[1]?.recipient_tag).toBe(TAG);
    expect(bodies[1]).not.toHaveProperty("recipient_address");
    expect(document.querySelector(".error-display")).toBeNull();
    expect(tagAnswer()).toBeNull();
  });

  it("asks for the amount before the tag, under the minimum", async () => {
    const capabilities = {
      body: {
        ...CAPABILITIES.body,
        capabilities: { ...CAPABILITIES.body.capabilities, order_bounds_usd: { min: 5 } },
      },
    };
    vi.stubGlobal("fetch", recordingStub(taggedQuote, [], 200, capabilities));
    const { config } = await renderTrade(<SwapPanel />, { connected: true });
    stubTagLookup(config).resolveAlias.mockRejectedValue(new Error("no RPC"));
    fireEvent.click(await offeredZkMoneyShortcut());
    fireEvent.change(tagField(), { target: { value: `@${TAG}` } });
    const main = () => document.querySelector<HTMLButtonElement>(".submit-btn");
    const pay = (value: string) =>
      fireEvent.change(screen.getByLabelText(payLabel()), { target: { value } });
    await screen.findByRole("button", { name: "Retry lookup" }, WAIT);
    pay("1");
    await waitFor(() => expect(main()?.textContent).toBe("Adjust amount"), WAIT);
    expect(main()?.disabled).toBe(true);
    pay("20");
    await waitFor(() => expect(main()?.textContent).not.toBe("Adjust amount"), WAIT);
    const retry = screen.getByRole("button", { name: "Retry lookup" });
    expect(retry === main()).toBe(candidateD());
  });

  it("keeps the lookup's retry while the slider is held under the minimum", async () => {
    const capabilities = {
      body: {
        ...CAPABILITIES.body,
        capabilities: { ...CAPABILITIES.body.capabilities, order_bounds_usd: { min: 30 } },
      },
    };
    vi.stubGlobal("fetch", recordingStub(taggedQuote, [], 200, capabilities));
    const { config } = await renderTrade(<SwapPanel />, {
      connected: true,
      tokenBalance: 100_000_000n,
    });
    stubTagLookup(config).resolveAlias.mockRejectedValue(new Error("no RPC"));
    fireEvent.click(await offeredZkMoneyShortcut());
    fireEvent.change(tagField(), { target: { value: `@${TAG}` } });
    await screen.findByRole("button", { name: "Retry lookup" }, WAIT);
    const main = () => document.querySelector(".submit-btn")?.textContent;
    fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1" } });
    await waitFor(() => expect(main()).toBe("Adjust amount"), WAIT);
    const slider = await screen.findByRole("slider", { name: "Choose amount" }, WAIT);
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 220, 44));
    fireEvent.pointerDown(slider, { clientX: 12, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 50, pointerId: 1 });
    fireEvent.change(slider, { target: { value: "20" } });
    expect(screen.getByLabelText<HTMLInputElement>(payLabel()).value).toBe("20");
    // Candidate D's main button is the retry; classic's never was.
    expect(main() === "Retry lookup").toBe(candidateD());
    fireEvent.pointerUp(window, { clientX: 50, pointerId: 1 });
    await waitFor(() => expect(main()).toBe("Adjust amount"), WAIT);
  });

  it("shortens a long tag in Candidate D's answer: the field above holds it whole", async () => {
    const long = "a-very-long-zk-money-tag-of-many-characters";
    await quoteToTag(unresolved, true, 200, `@${long}`);
    await waitFor(() => expect(tagAnswer()).not.toBeNull(), WAIT);
    expect(tagAnswer()?.textContent).toBe(
      `@${candidateD() ? "a-very-lon…ters" : long} not found. Check the spelling.`,
    );
    expect(tagField().value).toBe(`@${long}`);
  });

  it("says zk.money's most per send, in place of a wrong reason", async () => {
    await quoteToTag(
      quoteWire({
        can_solve: false,
        error: "above the cap",
        error_category: "amount_above_cap",
        settlement_options: [],
      }),
      true,
    );
    await waitFor(
      () =>
        expect(document.querySelector(".error-title")?.textContent).toBe(
          "Maximum 4,900 DAI per send.",
        ),
      WAIT,
    );
    expect(document.body.textContent).not.toContain("Quote expired");
    expect(document.querySelector(".error-retry-btn")).toBeNull();
  });

  const cap = "4900000000000000000000";
  it.each([
    ["the payout's limit in DAI", "5000", { leg: "destination", max_to_amount: cap }, null],
    ["the payout's limit in USD", "5000", { leg: "destination", max_order_usd: 4900 }, "4851"],
    ["the origin's limit in USD", "5000", { leg: "origin", max_order_usd: 4900 }, "4851"],
    ["an origin limit over the cap", "60000", { leg: "origin", max_order_usd: 50_000 }, "4851"],
    [
      "an origin limit over the cap in USDC",
      "60000",
      { leg: "origin", max_order_usd: 50_000, max_from_amount: "50000000000" },
      "4851",
    ],
    ["a lower limit", "5000", { leg: "origin", max_order_usd: 1000 }, "990"],
    [
      "a lower USD limit beside the DAI one",
      "5000",
      { max_order_usd: 1000, max_to_amount: cap },
      "990",
    ],
    ["a limit without a figure", "5000", {}, undefined],
    ["the tag's own cap", "5000", { error_category: "amount_above_cap" }, null],
  ] as const)("names the cap a send to a tag has to meet: %s", async (_, amount, limit, retry) => {
    const refusal = quoteWire({
      can_solve: false,
      error: "Amount above the maximum for this trade. Try a smaller amount.",
      error_category: "amount_too_large",
      detail: "amount_above_maximum",
      settlement_options: [],
      ...limit,
    });
    await quoteToTag(refusal, true, 200, undefined, amount);
    const box = await waitFor(() => {
      const shown = document.querySelector(".error-display");
      expect(shown).not.toBeNull();
      return shown!;
    }, WAIT);
    const lower = retry === "990" || retry === undefined;
    const part = (name: string) => box.querySelector(`.error-${name}`)?.textContent;
    expect([part("icon"), part("title"), part("reason"), part("suggestion")]).toEqual(
      lower
        ? ["[0]", "Amount too large for this route.", undefined, "Try a smaller amount."]
        : ["[!]", "Maximum 4,900 DAI per send.", undefined, undefined],
    );
    expect(box.classList.contains("error-display--generic")).toBe(!lower);
    const name = candidateD() ? /^Set to the most this route fills: / : /^Try a smaller amount: /;
    const offered = screen.queryAllByRole("button", { name });
    expect(
      offered.map((button) => (button.ariaLabel ?? button.textContent)?.split(": ")[1]),
    ).toEqual(retry ? [`${retry} USDC`] : []);
    if (candidateD())
      expect(document.body.textContent?.includes("Outside limits")).toBe(Boolean(retry));
    if (!offered[0]) return;
    fireEvent.click(offered[0]);
    expect(screen.getByLabelText<HTMLInputElement>(payLabel()).value).toBe(retry);
  });

  it("guides an invalid tag without requesting a quote", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", recordingStub(taggedQuote, bodies));
    await renderTrade(<SwapPanel />, { connected: true });
    fireEvent.click(await offeredZkMoneyShortcut());
    fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1000" } });
    const field = tagField();
    vi.useFakeTimers();
    try {
      fireEvent.change(field, { target: { value: "@invalid.tag" } });
      await act(() => vi.advanceTimersByTimeAsync(QUOTE_DEBOUNCE_MS * 2));
      expect(screen.getByText("Invalid zk.money tag.")).toBeTruthy();
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(receiveField().value).toBe("");
      expect(screen.queryByRole("button", { name: "Use recipient" })).toBeNull();
      expect(bodies).toHaveLength(0);
      expect(document.querySelector(".error-display")).toBeNull();
      expect(document.querySelector(".quote-details")).toBeNull();
      expect(document.querySelector<HTMLButtonElement>(".submit-btn")?.disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names zk.money as the destination and the token without a network (item 545)", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": CAPABILITIES }));
    await renderTrade(<SwapPanel />);
    expect(document.querySelector(".zkmoney-destination")).toBeNull();
    fireEvent.click(await offeredZkMoneyShortcut());

    const destination = document.querySelector(".zkmoney-destination");
    expect(destination?.querySelector(":scope > span")?.textContent).toBe("zk.money");
    // The destination comes before its recipient field.
    expect(destination?.compareDocumentPosition(tagField())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const leg = zkMoneyReceiveLeg();
    expect(leg.textContent?.trim()).toBe("DAI");
    expect(leg.querySelector(candidateD() ? ".cd-token__badge" : ".chain-badge")).toBeNull();

    fireEvent.click(settlementOption(/^Public/));
    expect(document.querySelector(".zkmoney-destination")).toBeNull();
  });

  it("hints the tag with its placeholder alone, Create account while it is empty (item 545)", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": CAPABILITIES }));
    await renderTrade(<SwapPanel />);
    fireEvent.click(await offeredZkMoneyShortcut());

    const field = tagField();
    expect(field.placeholder).toBe("zk.money tag");
    expect(field.labels?.[0]?.className).toBe("sr-only");
    expect(document.body.textContent).not.toContain("profile link like");
    const account = screen.getByRole("link", { name: /Create account/ });
    // Classic: beside zk.money. Candidate D: under the field, until a tag is typed.
    expect(Boolean(account.closest(".zkmoney-destination"))).toBe(!candidateD());
    fireEvent.change(field, { target: { value: TAG } });
    expect(Boolean(screen.queryByRole("link", { name: /Create account/ }))).toBe(!candidateD());
  });

  it("keeps Shielded: the receive leg opens no picker (item 545)", async () => {
    const bodies = await quoteToTag(taggedQuote);
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    const tagQuoteCount = bodies.length;

    const leg = zkMoneyReceiveLeg();
    fireEvent.click(leg);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(settlementChosen(/^Shielded/)).toBe("true");
    expect(tagField().value).toBe(`@${TAG.toUpperCase()}`);
    expect(document.querySelector(".quote-details")).toBeTruthy();
    expect(bodies).toHaveLength(tagQuoteCount);
  });

  it("shows zk.money information only for the selected destination and keeps navigation visible", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/capabilities": CAPABILITIES }));
    await renderTrade(<SwapPanel />);
    expect(document.querySelector(".zkmoney-privacy")).toBeNull();
    expect(screen.queryByRole("link", { name: /Create account/ })).toBeNull();

    fireEvent.click(await offeredZkMoneyShortcut());
    expect(tagField()).toBeTruthy();
    expect(settlementGroup().querySelectorAll("button")).toHaveLength(3);
    expect(settlementChosen(/^Public/)).toBe("false");

    fireEvent.click(settlementOption(/^Public/));
    expect(recipientField()).toBeNull();
    expect(document.querySelector(".zkmoney-privacy")).toBeNull();
    expect(screen.queryByRole("link", { name: /Create account/ })).toBeNull();
    expect(settlementChosen(/^Public/)).toBe("true");
  });

  it("blocks the alias on Public and keeps the quote when Shielded is already active", async () => {
    await quoteToTag(taggedQuote);
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    fireEvent.click(settlementOption(/^Shielded/));
    expect(tagField().value).toBe(`@${TAG.toUpperCase()}`);
    expect(document.querySelector(".quote-details")).toBeTruthy();

    fireEvent.click(settlementOption(/^Public/));
    expect(legNetworkButton("Arbitrum")).toBeTruthy();
    expect(namedRecipient()).toBeTruthy();
    resetRecipient();
    expect(document.querySelector(".quote-details")).toBeNull();
    fireEvent.click(settlementOption(/^Shielded/));
    expect(tagField().value).toBe("");
  });

  it.each(["token", "network"] as const)(
    "restores the original Public pair after zk.money %s withdrawal",
    async (withdrawal) => {
      const bodies: Record<string, unknown>[] = [];
      const walletMethods: string[] = [];
      let client: QueryClient | undefined;
      function CapabilityClient() {
        client = useQueryClient();
        return null;
      }
      vi.stubGlobal(
        "fetch",
        recordingStub(executableTaggedQuote, bodies, 200, CAPABILITIES, walletMethods),
      );
      const { config } = await renderTrade(
        <>
          <CapabilityClient />
          <SwapPanel />
        </>,
        {
          connected: true,
          walletChainId: 8453,
        },
      );
      fireEvent.click(await offeredZkMoneyShortcut());
      chooseTag(config);
      fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1000" } });
      await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
      const original = parseWidgetCapabilities(CAPABILITIES.body.capabilities);
      const caps = parseWidgetCapabilities({
        ...CAPABILITIES.body.capabilities,
        chains: CAPABILITIES.body.capabilities.chains.filter(
          (chain) => withdrawal !== "network" || chain.chain_id !== 1,
        ),
        tokens: CAPABILITIES.body.capabilities.tokens.filter(
          (token) => withdrawal !== "token" || token.symbol !== "DAI",
        ),
        routes: [CAPABILITIES.body.capabilities.routes[0]],
      });
      if (!client || !caps || !original) throw new Error("missing withdrawal capabilities");
      const capabilityClient = client;
      act(() =>
        capabilityClient.setQueryData(["capabilities"], {
          caps,
          source: "live",
          features: TRUST_FEATURES_OFF,
        }),
      );
      await waitFor(() => expect(settlementOption(/^Shielded/).disabled).toBe(true), WAIT);
      const quoteCount = bodies.length;
      fireEvent.click(settlementOption(/^Public/));
      expect(settlementChosen(/^Public/)).toBe("true");
      expect(namedRecipient()).toBeTruthy();
      expect(document.querySelector(".zkmoney-privacy")).toBeNull();
      expect(document.querySelector(".quote-details")).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>(payLabel()).value).toBe("1000");
      const send = document.getElementById("swap-pay-row")!;
      const receive = document.getElementById("swap-receive-row")!;
      expect(legFace(send)).toBe("USDC on Base");
      expect(legFace(receive)).toBe("USDC on Arbitrum");
      vi.useFakeTimers();
      try {
        await act(() => vi.advanceTimersByTimeAsync(QUOTE_DEBOUNCE_MS * 2));
        expect(bodies).toHaveLength(quoteCount);
      } finally {
        vi.useRealTimers();
      }
      resetRecipient();
      act(() =>
        capabilityClient.setQueryData(["capabilities"], {
          caps: original,
          source: "live",
          features: TRUST_FEATURES_OFF,
        }),
      );
      fireEvent.click(await offeredZkMoneyShortcut());
      expect(tagField().value).toBe("");
      expect(
        walletMethods.filter(
          (method) => method === "personal_sign" || method.startsWith("eth_sign"),
        ),
      ).toEqual([]);
    },
  );

  it("requires a recipient reset before leaving a tag quote for Stealth", async () => {
    const bodies = await quoteToTag(
      QuoteResponseSchema.parse(
        quoteWire({
          recipient_tag: TAG,
          recipient_address: BOUND_ADDRESS,
          settlement_options: [
            { type: "stealth", available: false, reason: "Tag deposits are public" },
          ],
        }),
      ),
      true,
    );
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    const taggedQuoteCount = bodies.length;
    const stealth = settlementOption(/^Stealth/);
    expect(stealth.disabled).toBe(false);
    fireEvent.click(stealth);
    await waitFor(() => expect(settlementChosen(/^Stealth/)).toBe("true"), WAIT);
    expect(recipientField()).toBeNull();
    expect(document.querySelector(".zkmoney-privacy")).toBeNull();
    expect(document.querySelector(".quote-details")).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>(payLabel()).value).toBe("1000");
    expect(legNetworkButton("Base")).toBeTruthy();
    expect(legNetworkButton("Ethereum")).toBeTruthy();
    expect(bodies).toHaveLength(taggedQuoteCount);
    expect(namedRecipient()).toBeTruthy();
    resetRecipient();
    const submit = document.querySelector<HTMLButtonElement>(".submit-btn") as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false), WAIT);
    // The first click arms the Stealth key setup; the second confirms it.
    fireEvent.click(submit);
    await waitFor(() => expect(submit.textContent).toBe(STEALTH_SETUP_CONFIRM), WAIT);
    // Past the confirm delay: a deliberate second click.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.stealthSetupConfirmDelay + 50));
    });
    fireEvent.click(submit);
    await waitFor(
      () =>
        expect(
          bodies.some(
            (body) => body.settlement_preference === "stealth" && !("recipient_tag" in body),
          ),
        ).toBe(true),
      WAIT,
    );
  });

  it("uses the live Stealth fallback when the prior pair only supports Public", async () => {
    const bodies: Record<string, unknown>[] = [];
    const walletMethods: string[] = [];
    const capabilities = {
      body: {
        ...CAPABILITIES.body,
        capabilities: {
          ...CAPABILITIES.body.capabilities,
          routes: CAPABILITIES.body.capabilities.routes.map((route) =>
            route.destination.kind === "chain" && route.destination.chain_id === 1
              ? { ...route, destination: { ...route.destination, token: "USDC" } }
              : route,
          ),
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      recordingStub(executableTaggedQuote, bodies, 200, capabilities, walletMethods),
    );
    const { config } = await renderTrade(<SwapPanel />, { connected: true, walletChainId: 8453 });
    fireEvent.click(await offeredZkMoneyShortcut());
    chooseTag(config);
    fireEvent.change(screen.getByLabelText(payLabel()), { target: { value: "1000" } });
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    const taggedQuoteCount = bodies.length;

    fireEvent.click(settlementOption(/^Stealth/));
    expect(settlementChosen(/^Stealth/)).toBe("true");
    expect(recipientField()).toBeNull();
    expect(document.querySelector(".quote-details")).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>(payLabel()).value).toBe("1000");
    expect(legNetworkButton("Base")).toBeTruthy();
    expect(legNetworkButton("Ethereum")).toBeTruthy();
    expect(
      within(document.getElementById("swap-receive-row")!).getByRole("button", {
        // Candidate D's token button names its network too.
        name: candidateD() ? /^USDC on .+ - Change token$/ : "USDC - Change token",
      }),
    ).toBeTruthy();
    vi.useFakeTimers();
    try {
      await act(() => vi.advanceTimersByTimeAsync(QUOTE_DEBOUNCE_MS * 2));
      expect(bodies).toHaveLength(taggedQuoteCount);
    } finally {
      vi.useRealTimers();
    }
    expect(
      walletMethods.filter((method) => method === "personal_sign" || method.startsWith("eth_sign")),
    ).toEqual([]);
    fireEvent.click(settlementOption(/^Shielded/));
    expect(tagField().value).toBe(`@${TAG}`);
  });

  it("uses the route default and requires a reset after leaving zk.money for Public", async () => {
    const bodies = await quoteToTag(taggedQuote);
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    const tagQuoteCount = bodies.length;

    // Only the settlement segment leaves Shielded.
    fireEvent.click(settlementOption(/^Public/));

    expect(settlementChosen(/^Public/)).toBe("true");
    expect(recipientField()).toBeNull();
    expect(namedRecipient()).toBeTruthy();
    expect(bodies).toHaveLength(tagQuoteCount);
    resetRecipient();
    await waitFor(() => expect(bodies.length).toBeGreaterThan(tagQuoteCount), WAIT);
    for (const body of bodies.slice(tagQuoteCount)) {
      expect(body.settlement_preference).toBe("public");
      expect(body).not.toHaveProperty("recipient_tag");
    }
  });

  it.each(["?toChains=42161", "?buyTokens=USDC"])(
    "refuses both zk.money entries when embed policy excludes its fixed pair: %s",
    async (search) => {
      window.history.replaceState({}, "", `/embed${search}`);
      vi.stubGlobal("fetch", apiStub({ "/api/capabilities": CAPABILITIES }));
      await renderTrade(<SwapPanel />);
      const shortcut = settlementOption(/^Shielded/);
      await waitFor(() => expect(shortcut.disabled).toBe(true), WAIT);
      const reasonId = shortcut.getAttribute("aria-describedby");
      expect(reasonId).toBeTruthy();
      expect(reasonId ? document.getElementById(reasonId)?.textContent?.trim() : "").not.toBe("");
      fireEvent.click(shortcut);
      expect(recipientField()).toBeNull();
      expect(settlementGroup()).toBeTruthy();

      fireEvent.click(legNetworkButton("Arbitrum"));
      if (candidateD()) {
        // Candidate D's picker: no row offers zk.money (a row the pair cannot
        // take would stay, disabled, with its reason).
        const picker = await screen.findByRole("dialog", { name: /^Select Token, / }, WAIT);
        const offered = within(picker)
          .getAllByRole("gridcell", { name: /, on / })
          .filter((row) => row.getAttribute("aria-disabled") !== "true")
          .map((row) => row.getAttribute("aria-label") ?? "");
        expect(offered.length).toBeGreaterThan(0);
        expect(offered.filter((name) => /zk\.money|Aztec/.test(name))).toEqual([]);
        return;
      }
      const dialog = await screen.findByRole(
        "dialog",
        { name: /^Select network for (Pay|Receive)$/ },
        WAIT,
      );
      expect(within(dialog).queryByRole("button", { name: /Aztec/ })).toBeNull();
      expect(
        Array.from(document.querySelectorAll(".token-search-chain-item")).some((option) =>
          option.textContent?.includes("zk.money"),
        ),
      ).toBe(false);
    },
  );
});
