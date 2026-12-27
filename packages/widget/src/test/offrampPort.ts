/**
 * In-memory Send/payment_app runtime for tests and the screenshot harness.
 *
 * S5's real `createPeerOfframpProvider` and S4's real `createRampClient`, over
 * an in-memory maker chain (`MemoryMaker`, the same shape as S5's own test
 * implementation), S2's recorded public quote response for candidate rails,
 * an in-memory protected-mapping storage, and a wallet that records each plan
 * it is asked to sign. No network, no signing, no sleeps. Maker facts and
 * every identifier are synthetic.
 *
 * The clock is `Date.now()`-anchored because S4's client checks offer and
 * estimate freshness against the real clock; `clock.t` can still move ahead.
 */

import { createMemoryRampOperationStore, createRampClient, type RampIntent } from "@xochi/client";
import type { PreparedTransaction } from "@zkp2p/sdk";
import type { Hex } from "viem";
import recorded from "../ramp/peer/fixtures/usd-best-by-platform.json";
import {
  createPeerOfframpProvider,
  MakerSetupRequired,
  peerConfiguration,
  PeerMakerPrivateStore,
  type MakerDepositFacts,
  type MakerLimits,
  type MakerMappingStorage,
  type MakerReadiness,
  type MakerReconciliation,
  type MakerUnsignedPlan,
  type MakerWalletAction,
  type PeerMakerIO,
} from "../ramp/peer/index.js";
import type { ProtectedMakerMapping } from "../ramp/peer/protectedMapping.js";
import { payoutCurrencies, type OfframpPort, type OfframpRuntime } from "../ramp/offramp/port.js";

const config = peerConfiguration();

/**
 * The recorded quote as the configured Peer environment serves it: Peer's
 * orchestrator for that environment (production's is the recording's own;
 * staging has its own deployment). Nothing else in the recording names a
 * deployment.
 */
function served(currency = "USD"): typeof recorded {
  const raw = structuredClone(recorded);
  // Read now, not at import: a suite may configure the environment after.
  raw.responseObject.orchestratorAddress = peerConfiguration().orchestrator.toLowerCase();
  // Peer answers in the requested currency; the recorded economics are USD's.
  raw.responseObject.fiat.currencyCode = currency;
  for (const { bestQuote } of raw.responseObject.platformQuotes)
    if (bestQuote) bestQuote.intent.fiatCurrencyCode = currency;
  return raw;
}
/** Synthetic numeric deposit ID (the protected mapping admits only canonical integers). */
export const SYNTHETIC_DEPOSIT_ID = "918273645";

export class MemoryMappingStorage implements MakerMappingStorage {
  values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

const tx = (data: Hex): PreparedTransaction => ({
  chainId: 8453,
  to: config.escrow as Hex,
  data,
  value: 0n,
});

/** Deterministic maker chain. Holds only synthetic handles. */
export class MemoryMaker implements PeerMakerIO {
  ready: { -readonly [K in keyof MakerReadiness]: MakerReadiness[K] } = {
    oracleFresh: true,
    requiresIdentityAttestation: false,
    identityAttested: true,
    sellerSetup: "ready",
  };
  hasAllowance = false;
  /** Seller rate in the maker evidence; changing it changes the terms. */
  rate = { numerator: "99", denominator: "100" };
  refuseRegistration = false;
  /** How long an offer and its estimate stay valid. */
  ttlMs = 20_000;
  credential: "verified" | "missing" = "verified";
  registeredAccounts: string[] = [];
  depositPlans = 0;
  withdrawalPlans: { amount: string; full: boolean }[] = [];
  /** Receipt outcome per submitted hash; unknown hashes stay pending. */
  receipts = new Map<string, MakerReconciliation>();
  deposits = 0;
  /** The amount the last prepared deposit plan holds. */
  preparedAmount = "0";
  /** The currency that plan lists, as `rebuild` decodes it. */
  preparedCurrency = "USD";
  facts: { -readonly [K in keyof MakerDepositFacts]: MakerDepositFacts[K] } = {
    remaining: "0",
    unmatched: "0",
    filled: "0",
    withdrawn: "0",
    activeIntents: 0,
    closed: false,
  };
  constructor(readonly clock: { t: number }) {}

  /** A wallet broadcast landing on the chain. */
  confirm(hash: string, action: MakerWalletAction, amount = this.preparedAmount) {
    if (action === "approve_usdc") {
      this.hasAllowance = true;
      this.receipts.set(hash.toLowerCase(), { state: "confirmed" });
    } else if (action === "create_deposit") {
      this.deposits++;
      Object.assign(this.facts, { remaining: amount, unmatched: amount });
      this.receipts.set(hash.toLowerCase(), {
        state: "confirmed",
        depositId: SYNTHETIC_DEPOSIT_ID,
      });
    } else this.receipts.set(hash.toLowerCase(), { state: "confirmed" });
  }

  async rebuild(mapping: ProtectedMakerMapping, pendingWithdrawalHash?: string) {
    const known = mapping.creationTxHash && this.receipts.get(mapping.creationTxHash.toLowerCase());
    if (
      !known ||
      known.state !== "confirmed" ||
      (BigInt(mapping.legRevision) % 2n === 1n && !pendingWithdrawalHash)
    )
      return { state: "pending" as const };
    const { remaining, filled, withdrawn, swept = "0" } = this.facts;
    const total = BigInt(remaining) + BigInt(filled) + BigInt(withdrawn) + BigInt(swept);
    return {
      state: "confirmed" as const,
      depositId: SYNTHETIC_DEPOSIT_ID,
      amount: String(total),
      currency: this.preparedCurrency,
    };
  }
  async readiness() {
    return { ...this.ready };
  }
  /** Rails Seller Autopilot connects from the widget; empty means the Peer app only. */
  connectableRails: string[] = [];
  /** Each connect attempt; the next outcome resolves or rejects it. */
  connects: string[] = [];
  connectOutcome: "connected" | "closed" = "connected";
  async connectSeller(rail: string) {
    this.connects.push(rail);
    if (this.connectOutcome === "closed")
      throw Object.assign(new Error("connection_closed"), { code: "connection_closed" });
    this.ready.sellerSetup = "ready";
  }
  async registerOwnPayee(_rail: string, account: string) {
    if (this.refuseRegistration) throw new MakerSetupRequired();
    this.registeredAccounts.push(account);
    this.credential = "verified";
    return "synthetic_payee_hash";
  }
  async allowance() {
    return this.hasAllowance;
  }
  async prepareApproval() {
    return tx("0x095ea7b3");
  }
  async prepareDeposit(input: { intent: RampIntent; amount: string }) {
    this.depositPlans++;
    this.preparedAmount = input.amount;
    this.preparedCurrency = input.intent.fiat.currency;
    return tx("0x0c0ffee0");
  }
  async reconcile(hash: string) {
    return this.receipts.get(hash.toLowerCase()) ?? { state: "pending" as const };
  }
  async deposit() {
    return { ...this.facts };
  }
  async prepareWithdrawal(_id: string, amount: string, full: boolean) {
    this.withdrawalPlans.push({ amount, full });
    return tx("0xdeadbeef");
  }
  evidence(intent: RampIntent, rail: string, wallet: string) {
    return {
      observed_at: new Date(this.clock.t).toISOString(),
      valid_until: new Date(Math.max(Date.now(), this.clock.t) + this.ttlMs).toISOString(),
      rail,
      currency: intent.fiat.currency,
      chain_id: "eip155:8453",
      asset_id: config.settlement.asset_id,
      decimals: 6,
      rate: { ...this.rate },
      bounds: { minimum: "1000000", maximum: "1000000000" },
      fees: [],
      credential: this.credential,
      wallet,
    };
  }
}

export interface WalletCall {
  action: MakerWalletAction;
  account: string;
  to: string;
  data: string;
}

export interface TestOfframpPort extends OfframpPort {
  maker: MemoryMaker;
  storage: MemoryMappingStorage;
  /** Plans the wallet was asked to sign, in order. */
  signed: WalletCall[];
  /** What the next wallet prompt does. */
  walletAnswer: "approve" | "reject" | "lost";
  /** Runs once a prompt is approved and broadcast, before the page hears back. */
  afterSend?: (action: MakerWalletAction) => void;
  /** Whether a signed transaction lands on the chain at once. */
  autoConfirm: boolean;
  chain: number;
  /** The deployment canary cap the port reports. */
  cap?: string;
  /** What an app takes in one cash-out, by rail. */
  appLimits: Record<string, MakerLimits>;
  /** The last hash the wallet broadcast, even when the page never learned it. */
  lastHash?: Hex;
  /** A fresh runtime over the same chain and storage: a page reload. */
  reload(): void;
}

export function memoryOfframpPort(options: {
  account: string;
  makerRails?: readonly string[];
  maker?: MemoryMaker;
  storage?: MemoryMappingStorage;
}): TestOfframpPort {
  const clock = { t: Date.now() };
  const maker = options.maker ?? new MemoryMaker(clock);
  const storage = options.storage ?? new MemoryMappingStorage();
  const makerRails = options.makerRails ?? ["wise", "revolut"];
  let runtime: OfframpRuntime | undefined;
  let txCount = 0;

  function build(account: string): OfframpRuntime {
    const now = () => Math.max(Date.now(), maker.clock.t);
    const provider = createPeerOfframpProvider({
      io: maker,
      store: new PeerMakerPrivateStore(),
      storage,
      discovery: {
        user: account,
        now,
        reads: {
          bestByPlatform: async ({ fiatCurrency }) => {
            const raw = served(fiatCurrency);
            raw.responseObject.quoteExpiresAt = new Date(now() + maker.ttlMs).toISOString();
            for (const p of raw.responseObject.platformQuotes)
              if (p.bestQuote) p.bestQuote.intent.toAddress = account;
            return raw;
          },
          quote: async () => served(),
          makerEvidence: async (intent: RampIntent, rail: string) =>
            makerRails.includes(rail) ? maker.evidence(intent, rail, account) : undefined,
        },
      },
    });
    return {
      provider,
      client: createRampClient({ peer: provider, store: createMemoryRampOperationStore() }),
    };
  }

  const port: TestOfframpPort = {
    payoutCurrencies,
    maker,
    storage,
    appLimits: {},
    signed: [],
    walletAnswer: "approve",
    autoConfirm: true,
    chain: 8453,
    reload() {
      runtime = undefined;
    },
    async runtime(account) {
      runtime ??= build(account);
      return runtime;
    },
    wallet: {
      chainId: () => port.chain,
      async switchToBase() {
        port.chain = 8453;
      },
      async send(plan: MakerUnsignedPlan) {
        if (port.walletAnswer === "reject") throw new Error("User rejected the request.");
        port.signed.push({
          action: plan.action,
          account: plan.account,
          to: plan.transaction.to,
          data: plan.transaction.data,
        });
        const hash = `0x${(++txCount).toString(16).padStart(64, "a")}` as Hex;
        port.lastHash = hash;
        if (port.autoConfirm) maker.confirm(hash, plan.action);
        port.afterSend?.(plan.action);
        if (port.walletAnswer === "lost") throw new Error("connection lost");
        return hash;
      },
      async wait() {},
    },
    settlement: () => config.settlement,
    escrow: () => config.escrow,
    canaryCap: () => port.cap,
    // As `evidence` bounds them, unless a test narrows an app.
    limits: (rail) => port.appLimits[rail ?? ""] ?? { minimum: "1000000", maximum: "1000000000" },
    now: () => Math.max(Date.now(), maker.clock.t),
    debounceMs: 0,
    pollMs: 0,
  };
  return port;
}
