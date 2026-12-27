/**
 * `PrivatePeer` on Riddler's copy of Peer's escrow on Base Sepolia (item 719, staging only).
 * Peer runs nothing there: no index, no sellers and no name registration. So everything is
 * read from the escrow, the rate is the feed's, and the payout name never leaves the page
 * but as a hash that no one can pay. USD only.
 */

import {
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEventLogs,
  toBytes,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { getContracts, getPaymentMethodsCatalog, resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import { intentRange } from "../../lib/heldMove/cashout.js";
import { cashoutMarket } from "../peer/cashoutMarket.js";
import { peerPayeeId } from "../peer/offramp.js";
import { feedRate } from "../peer/oracle.js";
import {
  type createPrivatePeer,
  escrowEvents,
  NO_GUARDIAN,
  PRIVATE_SALE_APPS,
  SaleTooSmall,
  type OpenSale,
  type PrivatePeer,
  type SaleFacts,
} from "./privateSale.js";

const VIEWS = parseAbi([
  "struct Range { uint256 min; uint256 max; }",
  "struct Deposit { address depositor; address delegate; address token; Range intentAmountRange; bool acceptingIntents; uint256 remainingDeposits; uint256 outstandingIntentAmount; address intentGuardian; bool retainOnEmpty; }",
  "function depositCounter() view returns (uint256)",
  "function getDeposit(uint256 depositId) view returns (Deposit)",
  "function getDepositIntentHashes(uint256 depositId) view returns (bytes32[])",
  "function getExpiredIntents(uint256 depositId) view returns (bytes32[] expired, uint256 reclaimable)",
]);

/** How many of the newest deposits are searched for ours: only our own tests open any. */
const NEWEST = 200n;

export function createTestnetPeer(options: {
  publicClient: Parameters<typeof createPrivatePeer>[0]["publicClient"];
}): PrivatePeer {
  const client = options.publicClient as unknown as PublicClient;
  const { chainId, escrow, gatingService, feeds } = cashoutMarket();
  if (chainId !== 84532 || !escrow) throw new Error("capability_unavailable");
  const views = { address: escrow, abi: VIEWS } as const;
  const deposit = (id: bigint, blockNumber?: bigint) =>
    client.readContract({
      ...views,
      functionName: "getDeposit",
      args: [id],
      ...(blockNumber !== undefined && { blockNumber }),
    });
  /**
   * Each sale's facts at the last block read. The escrow forgets a deposit once it is empty, so
   * what was sold and withdrawn is counted from its events since the page's first read.
   */
  const known = new Map<string, { block: bigint; facts: SaleFacts }>();

  return {
    escrow,
    async terms(_address, app, name, amount, limits, currency = "USD") {
      const method = getPaymentMethodsCatalog(8453, "production")[app]?.paymentMethodHash;
      if (currency !== "USD" || !Object.hasOwn(PRIVATE_SALE_APPS, app) || !method)
        throw new Error("capability_unavailable");
      const rate = await feedRate(client, feeds.USD, limits.usdFeedMaxStaleness);
      const range = intentRange(amount, { min: limits.minAmount, max: amount }, limits);
      if (amount < range.intentMin) throw new SaleTooSmall();
      return {
        escrow,
        paymentMethod: method as Hex,
        payeeDetails: keccak256(toBytes(`${app}:${peerPayeeId(app, name)}`)),
        gatingService,
        currency: resolveFiatCurrencyBytes32("USD") as Hex,
        amount,
        rate,
        minConversionRate: rate,
        ...range,
        intentGuardian: NO_GUARDIAN,
      };
    },
    async opened(address, txHash) {
      const { status, logs } = await client.getTransactionReceipt({ hash: txHash });
      const events = parseEventLogs({
        abi: getContracts(8453, "production").abis.escrowV2 as Abi,
        eventName: "DepositReceived",
        logs: logs.filter((log) => isAddressEqual(log.address, escrow)),
      }) as unknown as { args: { depositId: bigint; depositor: Address } }[];
      const [own, ...more] = events.filter(({ args }) => isAddressEqual(args.depositor, address));
      if (status !== "success" || !own || more.length > 0) throw new Error("peer_in_doubt");
      return own.args.depositId.toString();
    },
    async facts({ address, depositId }) {
      const id = BigInt(depositId);
      const block = await client.getBlockNumber({ cacheTime: 0 });
      const last = known.get(depositId);
      if (last && block <= last.block) return last.facts;
      const at = { ...views, args: [id], blockNumber: block } as const;
      const moved = (name: string) =>
        last
          ? escrowEvents<{ amount?: bigint; unlockedAmount?: bigint }>(
              client,
              name,
              { depositId: id },
              last.block + 1n,
              block,
            ).then((events) =>
              events.reduce((sum, e) => sum + (e.unlockedAmount ?? e.amount ?? 0n), 0n),
            )
          : 0n;
      const [now, hashes, [, reclaimable], filled, withdrawn] = await Promise.all([
        deposit(id, block),
        client.readContract({ ...at, functionName: "getDepositIntentHashes" }),
        client.readContract({ ...at, functionName: "getExpiredIntents" }),
        moved("FundsUnlockedAndTransferred"),
        moved("DepositWithdrawn"),
      ]);
      const closed = isAddressEqual(now.depositor, zeroAddress);
      if (closed ? !last : !isAddressEqual(now.depositor, address as Address))
        throw new Error("peer_in_doubt");
      const facts: SaleFacts = {
        remaining: String(now.remainingDeposits + now.outstandingIntentAmount),
        unmatched: String(now.remainingDeposits + reclaimable),
        filled: String(BigInt(last?.facts.filled ?? 0) + filled),
        withdrawn: String(BigInt(last?.facts.withdrawn ?? 0) + withdrawn),
        activeIntents: hashes.length,
        closed,
      };
      known.set(depositId, { block, facts });
      return facts;
    },
    async openSales(addresses) {
      const own = new Set(addresses.map((address) => address.toLowerCase()));
      if (own.size === 0) return [];
      const next = await client.readContract({ ...views, functionName: "depositCounter" });
      const first = next > NEWEST ? next - NEWEST : 0n;
      const ids = Array.from({ length: Number(next - first) }, (_, i) => first + BigInt(i));
      const all = await Promise.all(
        ids.map(async (id): Promise<OpenSale & { left: bigint }> => {
          const { depositor, remainingDeposits, outstandingIntentAmount } = await deposit(id);
          return {
            address: depositor.toLowerCase(),
            depositId: String(id),
            left: remainingDeposits + outstandingIntentAmount,
          };
        }),
      );
      return all
        .filter(({ address, left }) => own.has(address) && left > 0n)
        .map(({ address, depositId }) => ({ address, depositId }));
    },
  };
}
