/**
 * The trusted runtime behind Send/payment_app.
 *
 * `OfframpPort` is the seam between the UI and S5's maker adapter: a
 * `PeerOfframpProvider` (provider-private store, protected deposit mapping),
 * S4's `RampClient` over it, and the wallet that signs. Tests substitute an
 * in-memory port (src/test/offrampPort.ts); the live default reads Base 8453
 * through wagmi's public client and Peer's public curator and indexer.
 *
 * The live SDK client is constructed with a wallet client whose transport
 * refuses every request, so the SDK can prepare unsigned transactions and
 * register the user's own payee, and can never sign or broadcast. The only
 * signing path is `wallet.send`, which goes through the user's connector for
 * one reviewed plan at a time.
 */

import { createContext } from "react";
import {
  createBrowserRampOperationStore,
  createMemoryRampOperationStore,
  createRampClient,
  type RampClient,
  type RampSettlement,
} from "@xochi/client";
import { Zkp2pClient } from "@zkp2p/sdk";
import { deferredRampStore, type DeferredRampStore } from "../recovery/deferredStore.js";
import { purgeUnsubmittedRampRecords } from "../recovery/purge.js";
import { createWalletClient, custom, erc20Abi, type Hex } from "viem";
import { base } from "viem/chains";
import type { Config } from "wagmi";
import { peerCuratorOrigin } from "../peer/environment.js";
import {
  OFFRAMP_CANARY_CAP_ATOMIC,
  PEER_ENVIRONMENT,
  PEER_REFERRAL_CODE,
  TIMEOUTS,
} from "../../config.js";
import {
  getAccount,
  getPublicClient,
  sendTransaction,
  switchChain,
  waitForTransactionReceipt,
} from "wagmi/actions";
import {
  createLivePeerOfframpProvider,
  MAKER_LIMITS,
  peerConfiguration,
  type MakerLimits,
  type MakerPublicClient,
  type MakerUnsignedPlan,
  type PeerOfframpProvider,
  type UnsignedMakerSDK,
} from "../peer/index.js";
import { PAYOUT_CURRENCIES, paysOut, type PayoutCurrency } from "../peer/payouts.js";

export const BASE_CHAIN_ID = 8453;

export interface OfframpRuntime {
  readonly provider: PeerOfframpProvider;
  readonly client: RampClient;
  /** Make an operation durable at its deposit step (deferredStore.ts); absent in tests. */
  readonly persist?: (operationId: string) => Promise<void>;
}

export interface OfframpWallet {
  /** The wallet's current chain, so a network switch can be its own explicit step. */
  chainId(): number | undefined;
  switchToBase(): Promise<void>;
  /** Ask the wallet to sign and broadcast exactly this plan. Resolves to the public hash. */
  send(plan: MakerUnsignedPlan): Promise<Hex>;
  /** Resolves once the transaction has a receipt, whatever its status. */
  wait(hash: Hex): Promise<void>;
}

export interface OfframpPort {
  /** Payout currencies in default order; with an app, only those that app pays. */
  payoutCurrencies(rail?: string): readonly PayoutCurrency[];
  /** Fresh Base USDC, net of locks, or gross with the portion still locked in-wallet.
   * Peer deposits have already left the ERC-20 wallet balance. Never deduct them twice. */
  spendable?(account: string): Promise<bigint | { balance: bigint; locked: bigint }>;
  /** One runtime per wallet; the same object for the same wallet. */
  runtime(account: string): Promise<OfframpRuntime>;
  /** Discovery re-read delay after an amount or currency change. */
  debounceMs: number;
  wallet: OfframpWallet;
  settlement(): RampSettlement | undefined;
  /** Deployment canary cap: most Base USDC (atomic) one cash-out may deposit. */
  canaryCap(): string | undefined;
  /** What the app takes in one cash-out (any app, before one is chosen). Reads nothing. */
  limits(rail?: string): MakerLimits;
  /** Validated Peer escrow on Base, shown on review. */
  escrow(): string | undefined;
  now(): number;
  /** Order status re-read interval; 0 disables automatic re-reads. */
  pollMs: number;
}

/** `null` selects the live port built from the widget's wagmi config. */
export const OfframpPortContext = createContext<OfframpPort | null>(null);

/** In memory until the deposit step is persisted (deferredStore.ts), then browser-local. */
function rampStore(): DeferredRampStore {
  purgeUnsubmittedRampRecords();
  try {
    if (typeof navigator !== "undefined" && navigator.locks && typeof localStorage !== "undefined")
      return deferredRampStore(
        createBrowserRampOperationStore({ storage: localStorage, locks: navigator.locks }),
      );
  } catch {
    // Fall through: an in-memory store still never resubmits; resume uses S5's mapping.
  }
  return deferredRampStore(null, createMemoryRampOperationStore());
}

/** A wallet client that can name its account but refuses to sign or send anything. */
function unsignedWalletClient(account: Hex) {
  return createWalletClient({
    account,
    chain: base,
    transport: custom({
      async request() {
        throw new Error("unsigned_only");
      },
    }),
  });
}

export function createLiveMakerSDK(
  account: Hex,
  publicClient: { request: (...args: never[]) => unknown },
  environment: typeof PEER_ENVIRONMENT,
): UnsignedMakerSDK {
  const client = new Zkp2pClient({
    walletClient: unsignedWalletClient(account),
    chainId: BASE_CHAIN_ID,
    runtimeEnv: environment,
    baseApiUrl: peerCuratorOrigin(environment),
    rpcTransport: custom(publicClient as { request: (...args: never[]) => Promise<unknown> }),
  });
  // Only unsigned preparation and own-payee registration cross this boundary.
  return withReferralCode(
    {
      registerPayeeDetails: client.registerPayeeDetails.bind(client),
      prepareCreateDeposit: client.prepareCreateDeposit.bind(client),
      removeFunds: { prepare: client.removeFunds.prepare.bind(client.removeFunds) },
      withdrawDeposit: { prepare: client.withdrawDeposit.prepare.bind(client.withdrawDeposit) },
    },
    PEER_REFERRAL_CODE,
  );
}

/** Attach the deployment's Peer referral code to deposit creation, only when one is set. */
export function withReferralCode(
  sdk: UnsignedMakerSDK,
  code: string | undefined,
): UnsignedMakerSDK {
  if (!code) return sdk;
  return {
    ...sdk,
    prepareCreateDeposit: (params) => sdk.prepareCreateDeposit({ ...params, referralCode: code }),
  };
}

export function payoutCurrencies(rail?: string): readonly PayoutCurrency[] {
  if (rail === undefined) return PAYOUT_CURRENCIES;
  const { rails } = peerConfiguration({ environment: PEER_ENVIRONMENT });
  return PAYOUT_CURRENCIES.filter((currency) => paysOut(rails, rail, currency));
}

export function createLiveOfframpPort(config: Config): OfframpPort {
  const runtimes = new Map<string, Promise<OfframpRuntime>>();
  return {
    payoutCurrencies,
    async spendable(account) {
      const client = getPublicClient(config, { chainId: BASE_CHAIN_ID });
      if (!client) throw new Error("balance_unavailable");
      return client.readContract({
        address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account as Hex],
      });
    },
    runtime(account) {
      const key = account.toLowerCase();
      let runtime = runtimes.get(key);
      if (!runtime) {
        runtime = (async () => {
          const publicClient = getPublicClient(config, { chainId: BASE_CHAIN_ID });
          if (!publicClient) throw new Error("capability_unavailable");
          const reads = publicClient as unknown as MakerPublicClient & {
            request: (...args: never[]) => unknown;
          };
          const environment = PEER_ENVIRONMENT;
          const provider = createLivePeerOfframpProvider({
            publicClient: reads,
            sdk: createLiveMakerSDK(account as Hex, reads, environment),
            wallet: account,
            environment,
          });
          const store = rampStore();
          return {
            provider,
            client: createRampClient({ peer: provider, store }),
            persist: (id: string) => store.persist(id),
          };
        })();
        runtime.catch(() => runtimes.delete(key));
        runtimes.set(key, runtime);
      }
      return runtime;
    },
    wallet: {
      chainId: () => getAccount(config).chainId,
      async switchToBase() {
        await switchChain(config, { chainId: BASE_CHAIN_ID });
      },
      send(plan) {
        const tx = plan.transaction;
        return sendTransaction(config, {
          account: plan.account as Hex,
          chainId: BASE_CHAIN_ID,
          to: tx.to,
          data: tx.data,
          value: tx.value,
        });
      },
      async wait(hash) {
        await waitForTransactionReceipt(config, { hash, chainId: BASE_CHAIN_ID });
      },
    },
    settlement() {
      try {
        return peerConfiguration({ environment: PEER_ENVIRONMENT }).settlement;
      } catch {
        return undefined;
      }
    },
    canaryCap: () => OFFRAMP_CANARY_CAP_ATOMIC,
    limits: () => MAKER_LIMITS,
    escrow() {
      try {
        return peerConfiguration({ environment: PEER_ENVIRONMENT }).escrow;
      } catch {
        return undefined;
      }
    },
    now: () => Date.now(),
    debounceMs: TIMEOUTS.quoteDebounce,
    pollMs: 15_000,
  };
}
