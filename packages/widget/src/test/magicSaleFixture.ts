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
import { quoteWire } from "./intentHarness.js";
import { findTokenBySymbol } from "../pages/trade/config.js";

export const BASE = 8453;
export const ARBITRUM = 42161;
export const DEPLOYMENT = "https://riddler.axol.io";
export const MAGIC = "0x539bde0d7dbd336b79148aa742883198bbf60342";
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
export const capabilities = {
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

/** The public capture uses a flagged fee. The phone's Stealth case supplies its own terms. */
export function sale(
  input: unknown,
  { amount, least, bps, routeBps, impact } = {
    amount: "20490000000000000",
    least: "21000000000000000",
    bps: 185,
    routeBps: 185,
    impact: 64,
  },
) {
  const request = input as Record<string, string | number>;
  const deadline = Math.floor(Date.now() / 1000) + 60;
  const quoteId = "22222222-2222-2222-2222-222222222222";
  const offer = quoteWire({
    quote_kind: "firm",
    quote_id: quoteId,
    to_amount: amount,
    guaranteed_to_amount: amount,
    expected_to_amount: amount,
    delivery: "exact",
    cost_bps: bps,
    expires_at: deadline,
    expiry: new Date(deadline * 1000).toISOString(),
    route_cost: { status: "ok", bps: routeBps, prices_observed_at: deadline - 60 },
    market_impact: { status: "ok", bps: impact, prices_observed_at: deadline - 60 },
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
