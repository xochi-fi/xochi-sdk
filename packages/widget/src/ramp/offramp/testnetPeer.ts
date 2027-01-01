/**
 * `PrivatePeer` on Riddler's copy of Peer's escrow on Base Sepolia (item 719, staging only).
 * Peer runs nothing there: no index, no sellers and no name registration. So everything is
 * read from the escrow, the rate is the feed's, and the payout name never leaves the page.
 */

import { bytesToHex, type Hex, type PublicClient } from "viem";
import { getPaymentMethodsCatalog } from "@zkp2p/sdk";
import { intentRange } from "../../lib/heldMove/cashout.js";
import { cashoutMarket } from "../peer/cashoutMarket.js";
import { feedRate } from "../peer/oracle.js";
import { escrowSales } from "./escrowSales.js";
import {
  type createPrivatePeer,
  NO_GUARDIAN,
  ownSales,
  PRIVATE_SALE_APPS,
  SALE_CURRENCY,
  SaleTooSmall,
  type PrivatePeer,
} from "./privateSale.js";

/** How many of the newest deposits are searched for ours: only our own tests open any. */
const NEWEST = 200;

export function createTestnetPeer(options: {
  publicClient: Parameters<typeof createPrivatePeer>[0]["publicClient"];
}): PrivatePeer {
  const client = options.publicClient as unknown as PublicClient;
  const { chainId, escrow, gatingService, usdFeed } = cashoutMarket();
  if (chainId !== 84532) throw new Error("capability_unavailable");
  const onChain = escrowSales(client);

  return {
    escrow,
    async terms(_address, app, _name, amount, limits) {
      const method = getPaymentMethodsCatalog(8453, "production")[app]?.paymentMethodHash;
      if (!Object.hasOwn(PRIVATE_SALE_APPS, app) || !method)
        throw new Error("capability_unavailable");
      const minConversionRate = await feedRate(client, usdFeed, limits.usdFeedMaxStaleness);
      const range = intentRange(amount, { min: limits.minAmount, max: amount }, limits);
      if (amount < range.intentMin) throw new SaleTooSmall();
      return {
        escrow,
        paymentMethod: method as Hex,
        // Random, not the name's hash: anyone could guess a name from that on a public chain.
        payeeDetails: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
        gatingService,
        currency: SALE_CURRENCY,
        amount,
        minConversionRate,
        ...range,
        intentGuardian: NO_GUARDIAN,
      };
    },
    opened: onChain.opened,
    facts: onChain.facts,
    async openSales(addresses) {
      if (addresses.length === 0) return { sales: [], whole: true };
      const sales = ownSales(await onChain.newest(NEWEST), addresses);
      return { sales: onChain.listed(sales), whole: true };
    },
  };
}
