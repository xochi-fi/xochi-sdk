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
import {
  longTailSellerPinsFor,
  type SelectableChainId,
  SIMPLE_ACCOUNT_FACTORY,
} from "@xochi/client";
import {
  computeAtomicSaleOrderId,
  PERMIT2_ADDRESS,
  PERMIT2_TYPES,
  XOCHI_TYPES,
} from "@xochi/signer";
import { configureWidget } from "../../config.js";
import { quoteWire } from "../../test/intentHarness.js";
import { testBudget, WAIT } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { findTokenBySymbol } from "./config.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderAfterPublicSwitch } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/magic-sale-dom.json");
const BASE = 8453;
const ARBITRUM = 42161;
const DEPLOYMENT = "https://riddler.axol.io";
const MAGIC = "0x539bde0d7dbd336b79148aa742883198bbf60342";
const usdc = (chain: SelectableChainId) => findTokenBySymbol(chain, "USDC")!.address;
const weth = (chain: SelectableChainId) => findTokenBySymbol(chain, "WETH")!.address;
const seller = longTailSellerPinsFor(DEPLOYMENT)[ARBITRUM]![0]!;

const route = (from: object, chain: number, token: string, asset: string, settlement: string) => ({
  origin: from,
  destination: { kind: "chain", chain_id: chain, token, asset_id: asset },
  privacy_modes: ["public"],
  settlement,
  quote: "firm",
  execute: true,
  swap_kinds: ["exact_input"],
});
const capabilities = {
  source: "live",
  capabilities: {
    spec_version: "0.15.0",
    long_tail_sellers: { [ARBITRUM]: [seller] },
    stealth_chains: [BASE],
    chains: [
      {
        chain_id: BASE,
        chain_name: "Base",
        vm_type: "evm",
        stealth_factory_address: SIMPLE_ACCOUNT_FACTORY,
      },
      { chain_id: ARBITRUM, chain_name: "Arbitrum", vm_type: "evm" },
    ],
    tokens: [
      {
        symbol: "USDC",
        addresses: { [BASE]: usdc(BASE), [ARBITRUM]: usdc(ARBITRUM) },
        decimals: 6,
        native: false,
        roles: ["origin", "destination"],
      },
      {
        symbol: "MAGIC",
        addresses: { [ARBITRUM]: MAGIC },
        decimals: 18,
        native: false,
        roles: ["origin"],
        origin_class: "long_tail",
        pull_methods: { [ARBITRUM]: "permit2" },
      },
      {
        symbol: "WETH",
        addresses: { [BASE]: weth(BASE), [ARBITRUM]: weth(ARBITRUM) },
        decimals: 18,
        native: false,
        roles: ["destination"],
      },
    ],
    routes: [
      route(
        { chain_id: BASE, token: "USDC", asset_id: usdc(BASE) },
        ARBITRUM,
        "USDC",
        usdc(ARBITRUM),
        "inventory",
      ),
      route(
        { chain_id: ARBITRUM, token: "MAGIC", asset_id: MAGIC },
        BASE,
        "WETH",
        weth(BASE),
        "liquidate_then_pay",
      ),
    ],
  },
};

/** The venue's firm answer: 0.02049 WETH, the sale guarded by a pinned seller. */
function sale(input: unknown) {
  const request = input as Record<string, string | number>;
  const amount = "20490000000000000";
  const least = "21000000000000000";
  const deadline = Math.floor(Date.now() / 1000) + 60;
  const quoteId = "22222222-2222-2222-2222-222222222222";
  const offer = quoteWire({
    quote_kind: "firm",
    quote_id: quoteId,
    to_amount: amount,
    guaranteed_to_amount: amount,
    expected_to_amount: amount,
    delivery: "exact",
    cost_bps: 185,
    expires_at: deadline,
    expiry: new Date(deadline * 1000).toISOString(),
    route_cost: { status: "ok", bps: 185, prices_observed_at: deadline - 60 },
    market_impact: { status: "ok", bps: 64, prices_observed_at: deadline - 60 },
  });
  const intentId = String(offer.intent_id);
  return {
    ...offer,
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: ARBITRUM },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        intentId,
        quoteId,
        wallet: request.wallet,
        fromChainId: request.from_chain_id,
        toChainId: request.to_chain_id,
        fromToken: request.from_token,
        toToken: request.to_token,
        fromAmount: request.from_amount,
        toAmount: amount,
        recipient: request.wallet,
        settlementPreference: request.settlement_preference,
        deadline,
      },
    },
    payment_method: "permit2",
    execution_order: "atomic_sale",
    min_sale_proceeds: {
      chain_id: ARBITRUM,
      asset_id: weth(ARBITRUM),
      decimals: 18,
      amount: least,
    },
    pull_authorization: {
      primaryType: "PermitWitnessTransferFrom",
      types: PERMIT2_TYPES,
      domain: { name: "Permit2", chainId: ARBITRUM, verifyingContract: PERMIT2_ADDRESS },
      message: {
        permitted: { token: MAGIC, amount: request.from_amount },
        spender: seller.seller,
        nonce: "1",
        witness: {
          orderId: computeAtomicSaleOrderId({
            chainId: ARBITRUM,
            seller: seller.seller,
            intentId,
            tokenOut: weth(ARBITRUM),
            minOut: least,
            recipient: "0x0000000000000000000000000000000000000000",
            payout: 0,
          }),
        },
        deadline,
      },
    },
  };
}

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
