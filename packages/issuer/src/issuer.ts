/**
 * The issuing service: `POST /credentials` semantics, independent of HTTP.
 *
 * It follows the issuer rules of the widget's wire format
 * (`packages/widget/src/credential/request.ts`, imported, not copied) with the
 * answers the widget's test issuer gives, plus budgets. Cheap checks and the
 * signature come first and run concurrently; only a verified request reaches
 * the serialized part, and only a verified, unreplayed one spends a budget
 * that real holders depend on:
 *
 * 1. the body parses as a `CredentialRequest` (400);
 * 2. `issuer` is the configured public origin, never the listen address (403);
 * 3. `chainId` and `oracle` are this deployment's (403);
 * 4. `issuedAt` is fresh against chain time, never earlier than the highest
 *    chain time seen (403);
 * 5. the holder's signature verifies: EIP-712 typed data with
 *    `format: "eip712"`, else the legacy EIP-191 text for one release
 *    (`holderSigned`; smart wallets work too) (403);
 *    -- every refusal so far, and a replay (6), spends the client's small
 *    reject budget instead; an exhausted reject budget answers 429 before
 *    the body is read --
 * 6. (serialized) the nonce is new; it is then recorded durably, so a replay,
 *    also after a restart, gets 409;
 * 7. the client's, the holder's, the client's new-holder (per day) and the
 *    global budgets have room (429);
 * 8. a new holder needs a free slot: expired credentials and credentials not
 *    proved on chain within the grace period are reclaimed first; when the
 *    tree is still full the request gets 503, `/healthz` turns 503 and
 *    `/metrics` counts the refusal;
 * 9. the holder's credential is (re)issued into a new epoch tree over the
 *    merged issuance, the root is signed by the daemon and published from the
 *    publisher account (`publisher.ts`), and only after that does the state
 *    commit and the holder get its witness.
 *
 * A World ID instance (`config.worldId`) issues through `POST
 * /world-id/credentials` instead (`handleWorldId`, README "World ID"), with
 * credential attribute `XOCHI_WORLD_ORB`; its `POST /credentials` renews only
 * wallets it issued to through World ID.
 */

import type { Barretenberg } from "@aztec-foundation/bb.js";
import { ERC8262Oracle, MIN_MULTI_PROVIDER_THRESHOLDS } from "@xochi/sdk";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { getBalance, getBlock, getBlockNumber, getChainId, readContract } from "viem/actions";

import {
  CREDENTIAL_REQUEST_MAX_AGE_SECONDS,
  CREDENTIAL_REQUEST_MAX_SKEW_SECONDS,
  ComplianceSignalsRequestSchema,
  CredentialRequestSchema,
  TEST_CREDENTIAL_ATTRIBUTE,
  complianceSignalsRequestMessage,
  complianceSignalsRequestTypedData,
  credentialRequestMessage,
  credentialRequestTypedData,
  type ComplianceSignalsRequest,
  type CredentialSignable,
  type ComplianceSignalsResponse,
  type CredentialRefusalCode,
  type CredentialRequest,
  type IssuedCredentialResponse,
} from "../../widget/src/credential/request.ts";
import type { IssuerConfig, WorldIdConfig } from "./config.ts";
import type { SigningDaemonClient } from "./daemon-client.ts";
import { prefixKey } from "./client-address.ts";
import { formatError, type Logger } from "./log.ts";
import { Metrics } from "./metrics.ts";
import { RootPublisher } from "./publisher.ts";
import { SlidingWindowLimiter } from "./rate-limit.ts";
import type { SignalCollector } from "./signals.ts";
import type { HolderRecord, IssuerStore } from "./store.ts";
import { buildEpochTree, type IssuanceEntry } from "./tree.ts";
import { parseNullifier, type NullifierStore } from "./world-id/nullifiers.ts";
import {
  IdkitResultSchema,
  WORLD_ORB_CREDENTIAL_ATTRIBUTE,
  WorldIdCredentialRequestSchema,
  worldIdCredentialRequestMessage,
  worldIdCredentialRequestTypedData,
  type IdkitResult,
  type IssuerRefusalCode,
  type RpContextResponse,
  type WorldIdCredentialRequest,
  RpContextRequestSchema,
} from "./world-id/request.ts";
import { walletSignalHash, type RpNonceBook, type RpSigner } from "./world-id/rp.ts";
import {
  WorldIdBusy,
  WorldIdRejected,
  WorldIdUnavailable,
  type WorldIdVerifier,
} from "./world-id/verify.ts";

/**
 * What this test provider issues to every holder, with no KYC: type 1 (the
 * circuit accepts only 1 to 4, and ERC-8262 has no test type) marked by the
 * private test attribute, which the widget shows as a test credential.
 */
const CREDENTIAL_TYPE = 1;
const CREDENTIAL_ATTRIBUTE = TEST_CREDENTIAL_ATTRIBUTE;
/** How long a holder should wait after World's verify API did not answer. */
const WORLD_RETRY_SECONDS = 30;
/** At most one reclaim pass per this long when a full tree refuses World ID requests. */
const RECLAIM_PASS_INTERVAL_MS = 60_000;
const ATTESTATION_PROOF_TYPE = 0x04;
/** The signing window starts this far before chain time, as ERC-8262's publish script does. */
const NOT_BEFORE_SLACK_SECONDS = 60n;
const HEALTH_CACHE_MS = 10_000;
/** Wait before reading an `oracle` provider's pins again after a failed read (a lagging node). */
const PROVIDER_READ_RETRY_MS = 1_000;
const DAY_MS = 86_400_000;
/** On-chain proof checks per issuance while reclaiming; more when the tree is full. */
const RECLAIM_CHECKS = 8;
const RECLAIM_CHECKS_WHEN_FULL = 64;

/**
 * A request refused with an HTTP status, a stable code and a client-facing
 * reason (the widget's refusal body, `request.ts`). The reason never names a
 * client address, holder, nonce or limit value.
 */
export class RequestRefused extends Error {
  readonly status: number;
  readonly code: IssuerRefusalCode;
  readonly retryAfterSeconds: number | undefined;
  constructor(
    status: number,
    code: IssuerRefusalCode,
    message: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "RequestRefused";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The code a refusal by each budget carries (`takeBudgets`, `checkRejectBudget`). */
const RATE_LIMIT_CODES = {
  rejects: "RATE_LIMITED_REJECTS",
  client: "RATE_LIMITED_IP",
  holder: "RATE_LIMITED_HOLDER",
  new_holder: "RATE_LIMITED_IP_DAILY_NEW_HOLDER",
  global: "RATE_LIMITED_GLOBAL",
} as const satisfies Record<string, CredentialRefusalCode>;

type RateScope = keyof typeof RATE_LIMIT_CODES;

/** A refusal by an exhausted budget: 429 with `Retry-After` (at least one second). */
function rateLimited(scope: RateScope, retryAfterSeconds: number): RequestRefused {
  return new RequestRefused(
    429,
    RATE_LIMIT_CODES[scope],
    "rate limited",
    Math.max(1, retryAfterSeconds),
  );
}

export interface HealthReport {
  ok: boolean;
  checks: Record<string, "ok" | string>;
  credentialSigner: Address | null;
  holders: number;
  maxHolders: number;
}

export interface CredentialIssuerOptions {
  config: IssuerConfig;
  api: Barretenberg;
  store: IssuerStore;
  daemon: SigningDaemonClient;
  publisher: PrivateKeyAccount;
  logger: Logger;
  /** Compliance signals (0x09); absent when no signal provider is configured. */
  signals?: SignalCollector;
  /** The World ID path; set exactly when `config.worldId` is. */
  worldId?: WorldIdGate;
}

/** What a World ID instance needs beyond the test issuer (README "World ID"). */
export interface WorldIdGate {
  config: WorldIdConfig;
  rpSigner: RpSigner;
  /** Stateless RP nonces and the spent ones (`RpNonceBook`). */
  rpNonces: RpNonceBook;
  verifier: WorldIdVerifier;
  nullifiers: NullifierStore;
}

/** A World ID request whose body, binding, freshness, signature and IDKit binding are checked. */
interface VerifiedWorldIdRequest extends VerifiedRequest<WorldIdCredentialRequest> {
  result: IdkitResult;
}

/** A request whose body, binding, freshness and signature have been checked. */
export interface VerifiedRequest<R = CredentialRequest> {
  request: R;
  /** Chain time the request was judged by (never below the highest seen). */
  now: number;
}

/** How long a client should wait after too few providers signed. */
const PROVIDER_RETRY_SECONDS = 30;

/** True when a request dated `issuedAt` is acceptable at chain time `now`. */
export function isFresh(issuedAt: number, now: number): boolean {
  return (
    issuedAt <= now + CREDENTIAL_REQUEST_MAX_SKEW_SECONDS &&
    now - issuedAt <= CREDENTIAL_REQUEST_MAX_AGE_SECONDS
  );
}

function chainFor(config: IssuerConfig): Chain {
  return defineChain({
    id: config.deployment.chainId,
    name: config.deployment.network,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
}

export class CredentialIssuer {
  readonly publicClient: PublicClient;
  readonly metrics = new Metrics();
  private readonly options: CredentialIssuerOptions;
  private readonly oracle: ERC8262Oracle;
  private readonly oracleAddress: Address;
  private readonly rootPublisher: RootPublisher;
  private readonly clientLimiter: SlidingWindowLimiter;
  private readonly rejectLimiter: SlidingWindowLimiter;
  private readonly holderLimiter: SlidingWindowLimiter;
  private readonly newHolderLimiter: SlidingWindowLimiter;
  private readonly globalLimiter: SlidingWindowLimiter;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private holderCount = 0;
  private full = false;
  private healthCache: { at: number; report: Promise<HealthReport> } | undefined;
  private signalHealthCache: { at: number; report: Promise<Record<string, string>> } | undefined;
  private worldHealthCache: { at: number; report: Promise<string> } | undefined;
  private readonly rpContextLimiter: SlidingWindowLimiter;
  private readonly rpContextPrefixLimiter: SlidingWindowLimiter;
  private lastReclaimPassMs = Number.NEGATIVE_INFINITY;
  /** Set while the provider check timer finds the Oracle's pins changed (`oracle` providers). */
  private providerRefusal: string | undefined;

  constructor(options: CredentialIssuerOptions) {
    this.options = options;
    const { config } = options;
    const chain = chainFor(config);
    this.publicClient = createPublicClient({ chain, transport: http(config.rpcUrl) });
    const wallet = createWalletClient({
      chain,
      transport: http(config.rpcUrl),
      account: options.publisher,
    });
    this.oracleAddress = getAddress(config.deployment.contracts.ERC8262Oracle);
    this.oracle = new ERC8262Oracle(this.oracleAddress, this.publicClient, wallet, chain);
    this.rootPublisher = new RootPublisher({
      publicClient: this.publicClient,
      oracle: this.oracle,
      oracleAddress: this.oracleAddress,
      chainId: config.deployment.chainId,
      providerId: config.providerId,
      logger: options.logger,
    });
    const windowMs = config.rateLimits.windowSeconds * 1_000;
    this.clientLimiter = new SlidingWindowLimiter(config.rateLimits.perIp, windowMs);
    this.rejectLimiter = new SlidingWindowLimiter(config.rateLimits.rejectsPerIp, windowMs);
    this.holderLimiter = new SlidingWindowLimiter(config.rateLimits.perHolder, windowMs);
    this.newHolderLimiter = new SlidingWindowLimiter(
      config.rateLimits.newHoldersPerIpPerDay,
      DAY_MS,
    );
    this.globalLimiter = new SlidingWindowLimiter(config.rateLimits.global, windowMs);
    this.rpContextLimiter = new SlidingWindowLimiter(config.rateLimits.perIp, windowMs);
    this.rpContextPrefixLimiter = new SlidingWindowLimiter(
      config.rateLimits.rpContextsPerPrefix,
      windowMs,
    );
    this.metrics.set("xochi_issuer_max_holders", config.maxHolders);
    if ((options.worldId === undefined) !== (config.worldId === undefined)) {
      throw new Error("the World ID gate and config.worldId must be set together");
    }
  }

  get publisher(): Address {
    return this.options.publisher.address;
  }

  /**
   * Why an `oracle` provider (outside the deployment config, 0x04 only) may
   * not issue, or undefined when it may: its publisher and credential signer,
   * read from the Oracle at one block, must be non-zero and equal the
   * configured publisher and the daemon's key. A load-balanced RPC can route
   * the read to a node behind the block it named, which fails: the pair is
   * read once more, at a fresh block, after `PROVIDER_READ_RETRY_MS`. Throws
   * when the chain or the daemon still does not answer.
   */
  private async oracleProviderRefusal(): Promise<string | undefined> {
    const { config, daemon } = this.options;
    const [{ publisher, signer, blockNumber }, identity] = await Promise.all([
      this.readOracleProvider().catch(async () => {
        await new Promise((done) => setTimeout(done, PROVIDER_READ_RETRY_MS));
        return this.readOracleProvider();
      }),
      daemon.identity(),
    ]);
    const at = `at block ${blockNumber.toString()}`;
    const id = String(config.providerId);
    if (BigInt(publisher) === 0n) return `provider ${id} has no publisher on the Oracle ${at}`;
    if (BigInt(signer) === 0n) return `provider ${id} has no credential signer on the Oracle ${at}`;
    if (getAddress(publisher) !== this.publisher) {
      return `provider ${id}'s publisher on the Oracle is ${getAddress(publisher)} ${at}, not the configured ${this.publisher}`;
    }
    if (getAddress(signer) !== identity.signer) {
      return `provider ${id}'s credential signer on the Oracle is ${getAddress(signer)} ${at}, not the daemon's ${identity.signer}`;
    }
    return undefined;
  }

  /** The provider's publisher and credential signer, both read at one block. */
  private async readOracleProvider(): Promise<{
    publisher: Address;
    signer: Address;
    blockNumber: bigint;
  }> {
    const providerId = BigInt(this.options.config.providerId);
    const blockNumber = await getBlockNumber(this.publicClient, { cacheTime: 0 });
    const read = (functionName: "getProviderPublisher" | "getCredentialSigner") =>
      readContract(this.publicClient, {
        address: this.oracleAddress,
        abi: ORACLE_ABI,
        functionName,
        args: [providerId],
        blockNumber,
      });
    const [publisher, signer] = await Promise.all([
      read("getProviderPublisher"),
      read("getCredentialSigner"),
    ]);
    return { publisher, signer, blockNumber };
  }

  /**
   * 503 while the provider check timer finds the Oracle's pins for an
   * `oracle` provider changed: checked first on every issuing path (before
   * verification, World's verify call and the tree), and again just before
   * the daemon signs.
   */
  private assertProviderPinned(holderRef?: string): void {
    if (this.providerRefusal === undefined) return;
    this.options.logger.log(
      "warn",
      "issue_refused_provider_mismatch",
      holderRef === undefined ? {} : { holderRef },
    );
    throw new RequestRefused(503, "UNAVAILABLE", "issuer unavailable");
  }

  /**
   * Startup for a provider outside the deployment config: refuse to start
   * unless the Oracle pins this publisher and the daemon's key for it.
   * A config provider (pinned by the deployment file) is not checked here.
   */
  async verifyOracleProvider(): Promise<void> {
    if (this.options.config.providerSource !== "oracle") return;
    const refusal = await this.oracleProviderRefusal();
    if (refusal !== undefined) throw new Error(`refusing to start: ${refusal}`);
  }

  /**
   * The provider check timer (an `oracle` provider only): read the Oracle
   * again. A mismatch stops issuing (`503 UNAVAILABLE`, as a signer mismatch
   * does) until a later check passes; a check that cannot read the chain or
   * the daemon leaves the last verdict in place.
   */
  async recheckOracleProvider(): Promise<void> {
    if (this.options.config.providerSource !== "oracle") return;
    const { logger } = this.options;
    let refusal: string | undefined;
    try {
      refusal = await this.oracleProviderRefusal();
    } catch (error) {
      logger.log("warn", "provider_check_failed", { error: formatError(error) });
      return;
    }
    if (refusal !== undefined) {
      if (this.providerRefusal === undefined) {
        logger.log("error", "provider_mismatch", { reason: refusal });
      }
    } else if (this.providerRefusal !== undefined) {
      logger.log("info", "provider_restored", { providerId: this.options.config.providerId });
    }
    if (refusal !== this.providerRefusal) this.healthCache = undefined;
    this.providerRefusal = refusal;
  }

  /**
   * Settle reservations: crash leftovers at startup, held publishes on the
   * recovery timer. Kept if the publication committed or the root is on
   * chain (the wallet is then recorded), freed if no publish was attempted
   * or the root is absent past its `notAfter`, held otherwise
   * (`NullifierStore.recover`).
   */
  private async recoverReservations(): Promise<void> {
    const { store, logger } = this.options;
    const gate = this.worldIdGate();
    const recovered = await gate.nullifiers.recover(
      (holder) => store.isWorldIdHolder(holder),
      (root, notAfter) => this.rootStatus(root, notAfter),
    );
    if (recovered.adopted.length > 0) store.adoptWorldIdHolders(recovered.adopted);
    if (recovered.kept + recovered.freed > 0 || recovered.held > 0) {
      logger.log("warn", "world_id_reservations_recovered", {
        kept: recovered.kept,
        freed: recovered.freed,
        held: recovered.held,
        adopted: recovered.adopted.length,
      });
    }
  }

  /**
   * Whether a held root is on chain, read with the block's timestamp at one
   * block: `published`; `absent` only when that block is past `notAfter` (the
   * send can no longer land; a lagging node's older block cannot say so);
   * `unknown` otherwise.
   */
  private async rootStatus(
    root: Hex,
    notAfter: number,
  ): Promise<"published" | "absent" | "unknown"> {
    const block = await getBlock(this.publicClient, { blockTag: "latest" });
    let recorded: { providerId: bigint } | null;
    try {
      recorded = (await this.publicClient.readContract({
        address: this.oracleAddress,
        abi: ORACLE_ABI,
        functionName: "getCredentialRoot",
        args: [root],
        blockNumber: block.number,
      })) as { providerId: bigint };
    } catch (error) {
      // The Oracle reverts `CredentialRootNotFound` for a root it has not
      // recorded at that block; any other failure is no answer (thrown: held).
      const notFound =
        error instanceof BaseError &&
        error.walk(
          (cause) =>
            cause instanceof ContractFunctionRevertedError &&
            cause.data?.errorName === "CredentialRootNotFound",
        ) !== null;
      if (!notFound) throw error;
      recorded = null;
    }
    if (recorded !== null && recorded.providerId === BigInt(this.options.config.providerId)) {
      return "published";
    }
    return Number(block.timestamp) > notAfter ? "absent" : "unknown";
  }

  /**
   * The recovery timer's pass (README "World ID"): settle held reservations
   * without a restart. Queued, so no request is between reserving and
   * settling while it runs; a no-op when nothing is held.
   */
  async settleHeld(): Promise<void> {
    const gate = this.options.worldId;
    if (gate === undefined || gate.nullifiers.heldCount === 0) return;
    await this.runQueued(() => this.recoverReservations());
  }

  /** Rewrite the merged issuance for the timer and take the holder count (startup). */
  async start(): Promise<void> {
    const { config, store, worldId } = this.options;
    // Crash leftovers: no request is in flight yet, so every reservation is one.
    if (worldId !== undefined) await this.recoverReservations();
    const now = Math.floor(Date.now() / 1_000);
    const issuance = store.merge(
      await store.readBaseIssuance(config.providerId),
      store.holders,
      now,
    );
    store.writeIssuance(issuance);
    this.setHolderCount(issuance.credentials.length);
  }

  /** 429 when `clientKey` has spent its reject budget (checked before the body is read). */
  checkRejectBudget(clientKey: string): void {
    const decision = this.rejectLimiter.peek(clientKey, Date.now());
    if (!decision.allowed) {
      this.metrics.increment("xochi_issuer_rate_limited_total", { scope: "rejects" });
      throw rateLimited("rejects", decision.retryAfterSeconds);
    }
  }

  /** Spend one unit of the client's reject budget (a refused or replayed request). */
  chargeReject(clientKey: string): void {
    this.rejectLimiter.take(clientKey, Date.now());
  }

  /** Verify, then queue the request for issuing; refusals before issuing charge the reject budget. */
  async handle(body: unknown, clientKey: string, ipRef: string): Promise<IssuedCredentialResponse> {
    this.assertProviderPinned();
    let verified: VerifiedRequest;
    try {
      verified = await this.verify(body);
    } catch (error) {
      if (error instanceof RequestRefused) this.chargeReject(clientKey);
      throw error;
    }
    return this.enqueue(() => this.issue(verified, clientKey, ipRef));
  }

  /** Queue `run` behind every earlier request; 503 when the queue is full. */
  private async enqueue<T>(run: () => Promise<T>): Promise<T> {
    this.reserveSlot();
    try {
      return await this.runQueued(run);
    } finally {
      this.pending -= 1;
    }
  }

  /** Take a queue slot (503 when the queue is full); the caller gives it back with `pending -= 1`. */
  private reserveSlot(): void {
    if (this.pending >= this.options.config.maxPending) {
      throw new RequestRefused(503, "ISSUER_BUSY", "issuer is busy", 5);
    }
    this.pending += 1;
  }

  /** Run `run` behind every earlier request, in a slot the caller already holds. */
  private async runQueued<T>(run: () => Promise<T>): Promise<T> {
    const queued = this.queue.then(run);
    // The chain only orders requests; each outcome is handled by the caller of `queued`.
    this.queue = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  /** True when compliance signals (0x09) are configured. */
  get signalsEnabled(): boolean {
    return this.options.signals !== undefined;
  }

  /**
   * `POST /compliance-signals`: verify as for a credential, then (queued, as
   * it shares Barretenberg) spend the nonce and the client's and holder's
   * budgets and collect a slot from each provider. Fewer than the
   * jurisdiction's floor on M is `503 PROVIDER_UNAVAILABLE`; the nonce stays
   * spent, so a retry signs a new request.
   */
  async handleSignals(
    body: unknown,
    clientKey: string,
    ipRef: string,
  ): Promise<ComplianceSignalsResponse> {
    let verified: VerifiedRequest<ComplianceSignalsRequest>;
    try {
      verified = await this.verifySignals(body);
    } catch (error) {
      if (error instanceof RequestRefused) this.chargeReject(clientKey);
      throw error;
    }
    return this.enqueue(() => this.signFor(verified, clientKey, ipRef));
  }

  /**
   * Step 5: the holder's signature, ERC-1271/6492 included. `format: "eip712"`
   * is typed data under `credentialIssuerDomain` (the chain and this Oracle);
   * absent is the legacy EIP-191 text, accepted for one release so widgets
   * already deployed keep working. Drop `legacy` in the release after.
   */
  private async holderSigned(
    request: { holder: Address; signature: Hex; format?: "eip712" },
    typed: CredentialSignable,
    legacy: string,
  ): Promise<boolean> {
    if (request.format === "eip712") {
      return this.publicClient.verifyTypedData({
        address: request.holder,
        ...typed,
        signature: request.signature,
      });
    }
    this.options.logger.log("info", "legacy_eip191_request");
    return this.publicClient.verifyMessage({
      address: request.holder,
      message: legacy,
      signature: request.signature,
    });
  }

  /** Steps 1-5 for a compliance-signals request. */
  async verifySignals(body: unknown): Promise<VerifiedRequest<ComplianceSignalsRequest>> {
    const parsed = ComplianceSignalsRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new RequestRefused(400, "MALFORMED", "malformed compliance signals request");
    }
    const request = parsed.data;
    const now = await this.verifyBinding(request);
    const signed = await this.holderSigned(
      request,
      complianceSignalsRequestTypedData(request),
      complianceSignalsRequestMessage(request),
    );
    if (!signed)
      throw new RequestRefused(403, "BAD_SIGNATURE", "signature does not match the holder");
    return { request, now };
  }

  private async signFor(
    verified: VerifiedRequest<ComplianceSignalsRequest>,
    clientKey: string,
    ipRef: string,
  ): Promise<ComplianceSignalsResponse> {
    const { config, logger } = this.options;
    const signals = this.options.signals;
    if (signals === undefined) throw new Error("compliance signals are not configured");
    const { request } = verified;
    const now = this.spendNonce(verified, clientKey);
    const holderRef = logger.holderRef(request.holder);
    this.takeBudgets(
      [
        ["client", this.clientLimiter, clientKey],
        ["holder", this.holderLimiter, request.holder],
      ],
      holderRef,
      ipRef,
    );
    const thresholdM =
      MIN_MULTI_PROVIDER_THRESHOLDS[
        request.jurisdictionId as keyof typeof MIN_MULTI_PROVIDER_THRESHOLDS
      ];
    const providerIds = config.signalProviders.map((provider) => provider.providerId);
    const { providerSetHash } = signals;
    const configHash = config.deployment.providerConfig.configHash;
    let collected;
    try {
      collected = await signals.collect({
        chainId: config.deployment.chainId,
        oracle: this.oracleAddress,
        jurisdictionId: request.jurisdictionId,
        providerSetHash,
        configHash,
        timestamp: now,
        submitter: request.holder,
      });
    } catch (error) {
      logger.log("error", "signals_failed", { holderRef, ipRef, error: formatError(error) });
      throw new RequestRefused(500, "INTERNAL", "signing failed");
    }
    const signers = collected.slots.map((slot) => slot.providerId).join(",");
    if (collected.slots.length < thresholdM) {
      this.metrics.increment("xochi_issuer_signal_requests_total", {
        outcome: "provider_unavailable",
      });
      logger.log("warn", "signals_short", {
        holderRef,
        jurisdictionId: request.jurisdictionId,
        thresholdM,
        signers,
        failed: collected.failed.map((entry) => entry.providerId).join(","),
      });
      throw new RequestRefused(
        503,
        "PROVIDER_UNAVAILABLE",
        "too few providers signed",
        PROVIDER_RETRY_SECONDS,
      );
    }
    this.metrics.increment("xochi_issuer_signal_requests_total", { outcome: "signed" });
    logger.log("info", "signals_signed", {
      holderRef,
      jurisdictionId: request.jurisdictionId,
      thresholdM,
      signers,
      providers: providerIds.length,
    });
    return {
      submitter: request.holder,
      jurisdictionId: request.jurisdictionId,
      thresholdM,
      providerCount: providerIds.length,
      providerSetHash,
      configHash,
      timestamp: String(now),
      slots: collected.slots,
    };
  }

  /** Resolves once every queued request has finished. */
  async drain(): Promise<void> {
    await this.queue;
  }

  /** Steps 2-4, shared by both request kinds; returns the chain time judged by. */
  private async verifyBinding(request: {
    issuer: string;
    chainId: number;
    oracle: Address;
    issuedAt: number;
  }): Promise<number> {
    const { config, store } = this.options;
    if (request.issuer !== config.publicOrigin) {
      throw new RequestRefused(403, "WRONG_ISSUER", "request is for another issuer");
    }
    if (request.chainId !== config.deployment.chainId || request.oracle !== this.oracleAddress) {
      throw new RequestRefused(403, "WRONG_DEPLOYMENT", "request is for another deployment");
    }
    const chainTime = Number((await getBlock(this.publicClient, { blockTag: "latest" })).timestamp);
    const now = store.observeChainTime(chainTime);
    if (!isFresh(request.issuedAt, now)) {
      throw new RequestRefused(403, "REQUEST_EXPIRED", "request is stale or from the future");
    }
    return now;
  }

  /** Steps 1-5: no state changes, no budgets but the caller's reject budget. */
  async verify(body: unknown): Promise<VerifiedRequest> {
    const parsed = CredentialRequestSchema.safeParse(body);
    if (!parsed.success) throw new RequestRefused(400, "MALFORMED", "malformed credential request");
    const request = parsed.data;
    const now = await this.verifyBinding(request);
    const signed = await this.holderSigned(
      request,
      credentialRequestTypedData(request),
      credentialRequestMessage(request),
    );
    if (!signed)
      throw new RequestRefused(403, "BAD_SIGNATURE", "signature does not match the holder");
    return { request, now };
  }

  private async issue(
    verified: VerifiedRequest,
    clientKey: string,
    ipRef: string,
  ): Promise<IssuedCredentialResponse> {
    const { config, store, logger } = this.options;
    const { request } = verified;
    const now = this.spendNonce(verified, clientKey);
    if (this.options.worldId !== undefined && !store.isWorldIdHolder(request.holder)) {
      // A World ID instance renews only wallets it verified through World ID.
      this.chargeReject(clientKey);
      throw new RequestRefused(403, "WORLD_ID_REQUIRED", "verify with World ID first");
    }

    const holderRef = logger.holderRef(request.holder);
    const base = await store.readBaseIssuance(config.providerId);
    const isNew =
      !store.holders.some((entry) => entry.submitter === request.holder) &&
      !base.some((entry) => entry.submitter === request.holder);
    this.takeBudgets(this.credentialBudgets(request.holder, clientKey, isNew), holderRef, ipRef);

    try {
      return await this.publishFor(request.holder, now, base, isNew, holderRef);
    } catch (error) {
      if (error instanceof RequestRefused) throw error;
      logger.log("error", "issue_failed", { holderRef, ipRef, error: formatError(error) });
      throw new RequestRefused(500, "INTERNAL", "issuing failed");
    }
  }

  /** True on a World ID instance (the `/world-id/*` routes answer). */
  get worldIdEnabled(): boolean {
    return this.options.worldId !== undefined;
  }

  private worldIdGate(): WorldIdGate {
    const gate = this.options.worldId;
    if (gate === undefined) throw new Error("World ID is not configured");
    return gate;
  }

  /**
   * `POST /world-id/rp-context`: a signed RP context for the configured
   * action only. Spends the client's RP-context budget (the per-IP limit,
   * IPv6 by /64) and its network prefix's (IPv6 /48, IPv4 /24,
   * `ISSUER_RATE_LIMIT_RP_CONTEXTS_PER_PREFIX`; no global limit, which one
   * client could spend for everyone; signing is cheap and stores nothing); a
   * refusal spends its reject budget. Nothing is stored per
   * context: the nonce carries its own time and MAC (`RpNonceBook`), so the
   * only state is the nonces credential requests have spent.
   */
  async handleRpContext(body: unknown, clientKey: string): Promise<RpContextResponse> {
    const gate = this.worldIdGate();
    const parsed = RpContextRequestSchema.safeParse(body);
    if (!parsed.success) {
      this.chargeReject(clientKey);
      throw new RequestRefused(400, "MALFORMED", "malformed RP context request");
    }
    if (parsed.data.action !== gate.config.action) {
      this.chargeReject(clientKey);
      throw new RequestRefused(403, "WORLD_ID_INVALID", "action is not this issuer's");
    }
    this.takeBudgets(
      [
        ["client", this.rpContextLimiter, clientKey],
        ["client", this.rpContextPrefixLimiter, prefixKey(clientKey)],
      ],
      "",
      this.options.logger.ipRef(clientKey),
    );
    const context = await gate.rpSigner.sign(
      gate.config.action,
      gate.rpNonces,
      Math.floor(Date.now() / 1_000),
    );
    return {
      app_id: gate.config.appId,
      action: gate.config.action,
      environment: gate.config.environment,
      rp_context: context,
    };
  }

  /**
   * `POST /world-id/credentials`. Verify (refusals spend the reject budget);
   * check capacity before anything is spent (`ISSUER_FULL`); admit (spend
   * the wallet nonce, the RP nonce and the budgets in one synchronous step,
   * so no concurrent request can use either nonce); ask World outside the
   * issuing queue and without a queue slot, so a slow World never holds up
   * plain renewals; then take a slot (`ISSUER_BUSY`, refunded once) and
   * issue.
   *
   * World calls are bounded (`WorldIdVerifier`: a cap on calls in flight, a
   * breaker after repeated outages). When World does not answer, the breaker
   * is open, the call cap is full, or issuing is refused for capacity or
   * availability after World verified, the RP nonce and budgets are refunded
   * once per RP nonce (an outage World itself gave, not an open breaker,
   * also spends the client's reject budget): a
   * second refusal for the same context keeps them spent, so a failing World
   * cannot be called for free.
   */
  async handleWorldId(
    body: unknown,
    clientKey: string,
    ipRef: string,
  ): Promise<IssuedCredentialResponse> {
    const { logger } = this.options;
    const gate = this.worldIdGate();
    this.assertProviderPinned();
    let verified: VerifiedWorldIdRequest;
    try {
      verified = await this.verifyWorldId(body);
    } catch (error) {
      if (error instanceof RequestRefused) this.chargeReject(clientKey);
      throw error;
    }
    {
      const admitted = await this.admitWorldId(verified, clientKey, ipRef);
      const holderRef = logger.holderRef(verified.request.holder);
      const refund = (): boolean => {
        if (!gate.rpNonces.refund(verified.result.nonce)) return false;
        for (const [limiter, key, at] of admitted.budgets) limiter.releaseAt(key, at);
        return true;
      };
      try {
        await gate.verifier.verify(verified.result);
      } catch (error) {
        if (error instanceof WorldIdBusy) {
          const refunded = refund();
          logger.log("warn", "world_id_busy", { holderRef, refunded });
          throw new RequestRefused(503, "ISSUER_BUSY", "issuer is busy", 5);
        }
        if (error instanceof WorldIdUnavailable) {
          // An open breaker says nothing about this client: no reject charge.
          if (!error.shortCircuited) this.chargeReject(clientKey);
          const refunded = refund();
          this.metrics.increment("xochi_issuer_world_id_total", {
            outcome: error.shortCircuited ? "breaker_open" : "unavailable",
          });
          logger.log("warn", "world_id_unavailable", {
            holderRef,
            refunded,
            breaker: error.shortCircuited,
            error: formatError(error),
          });
          throw new RequestRefused(
            503,
            "WORLD_ID_UNAVAILABLE",
            "World ID is unavailable",
            WORLD_RETRY_SECONDS,
          );
        }
        if (error instanceof WorldIdRejected) {
          const { worldCode, resultCodes } = error;
          this.metrics.increment("xochi_issuer_world_id_total", { outcome: "invalid" });
          logger.log("info", "world_id_refused", {
            holderRef,
            worldCode,
            resultCodes: resultCodes.join(","),
          });
          throw new RequestRefused(403, "WORLD_ID_INVALID", "World ID proof was refused");
        }
        throw error;
      }
      try {
        this.reserveSlot();
      } catch (error) {
        logger.log("warn", "world_id_queue_full", { holderRef, refunded: refund() });
        throw error;
      }
      try {
        return await this.runQueued(() => this.issueWorldId(verified, admitted.now, refund, ipRef));
      } finally {
        this.pending -= 1;
      }
    }
  }

  /**
   * Check capacity, then spend the wallet nonce (durably), the RP nonce and
   * the credential budgets. Everything after the reads runs synchronously,
   * so it is atomic against every other request. While the tree is full a
   * new holder's request is first checked cheaply (wallet nonce unused, RP
   * nonce valid, without spending either), then may trigger a reclaim pass
   * (queued, at most one per `RECLAIM_PASS_INTERVAL_MS`); still full is
   * `503 ISSUER_FULL`, charged to the reject budget, with nothing else spent.
   */
  private async admitWorldId(
    verified: VerifiedWorldIdRequest,
    clientKey: string,
    ipRef: string,
  ): Promise<{ now: number; budgets: [SlidingWindowLimiter, string, number][] }> {
    const { config, store, logger } = this.options;
    const gate = this.worldIdGate();
    const { request, result } = verified;
    const isNewHolder = (base: readonly IssuanceEntry[]) =>
      !store.holders.some((entry) => entry.submitter === request.holder) &&
      !base.some((entry) => entry.submitter === request.holder);
    if (this.full && isNewHolder(await store.readBaseIssuance(config.providerId))) {
      if (store.hasNonce(request.nonce)) {
        this.chargeReject(clientKey);
        throw new RequestRefused(409, "NONCE_REPLAYED", "nonce already used");
      }
      if (gate.rpNonces.check(result.nonce, Math.floor(Date.now() / 1_000)) !== "ok") {
        this.chargeReject(clientKey);
        throw new RequestRefused(403, "WORLD_ID_EXPIRED", "World ID request expired");
      }
      if (Date.now() - this.lastReclaimPassMs >= RECLAIM_PASS_INTERVAL_MS) {
        this.lastReclaimPassMs = Date.now();
        await this.runQueued(() => this.freeCapacity(verified.now));
      }
      if (this.full) {
        this.chargeReject(clientKey);
        this.metrics.increment("xochi_issuer_capacity_refusals_total");
        throw new RequestRefused(503, "ISSUER_FULL", "issuer is full");
      }
    }
    const base = await store.readBaseIssuance(config.providerId);
    const now = this.spendNonce(verified, clientKey);
    const status = gate.rpNonces.spend(result.nonce, Math.floor(Date.now() / 1_000));
    if (status !== "ok") {
      this.chargeReject(clientKey);
      throw new RequestRefused(403, "WORLD_ID_EXPIRED", "World ID request expired");
    }
    try {
      const budgets = this.takeBudgets(
        this.credentialBudgets(request.holder, clientKey, isNewHolder(base)),
        logger.holderRef(request.holder),
        ipRef,
      );
      return { now, budgets };
    } catch (error) {
      gate.rpNonces.unspend(result.nonce);
      throw error;
    }
  }

  /** Reclaim expired and unproven holders now (queued), to take a new holder when full. */
  private async freeCapacity(now: number): Promise<void> {
    const { config, store, logger } = this.options;
    logger.log("info", "capacity_reclaim_pass", {});
    const base = await store.readBaseIssuance(config.providerId);
    const live = store.holders.filter((entry) => entry.expiryTimestamp > now);
    const reclaimed = await this.reclaim(live, now, RECLAIM_CHECKS_WHEN_FULL);
    if (reclaimed.changed || live.length !== store.holders.length) {
      store.updateHolders(reclaimed.holders, store.merge(base, reclaimed.holders, now));
    }
    this.setHolderCount(store.merge(base, store.holders, now).credentials.length);
  }

  /**
   * The World ID request's checks before any state changes, in order: the
   * body; origin, deployment and freshness; the holder's signature over the
   * message naming the IDKit result's action and RP nonce; then the result's
   * environment and action against ours, and its `signal_hash` against the
   * holder (a proof made for another wallet fails here, before World is asked).
   */
  async verifyWorldId(body: unknown): Promise<VerifiedWorldIdRequest> {
    const gate = this.worldIdGate();
    const parsed = WorldIdCredentialRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new RequestRefused(400, "MALFORMED", "malformed World ID credential request");
    }
    const request = parsed.data;
    const result = IdkitResultSchema.safeParse(request.idkitResult);
    if (!result.success) throw new RequestRefused(400, "MALFORMED", "malformed World ID result");
    const now = await this.verifyBinding(request);
    const named = {
      ...request,
      worldIdAction: result.data.action,
      worldIdNonce: result.data.nonce,
    };
    const signed = await this.holderSigned(
      request,
      worldIdCredentialRequestTypedData(named),
      worldIdCredentialRequestMessage(named),
    );
    if (!signed)
      throw new RequestRefused(403, "BAD_SIGNATURE", "signature does not match the holder");
    if (result.data.environment !== gate.config.environment) {
      throw new RequestRefused(
        403,
        "WORLD_ID_INVALID",
        "World ID proof is for another environment",
      );
    }
    if (result.data.action !== gate.config.action) {
      throw new RequestRefused(403, "WORLD_ID_INVALID", "World ID proof is for another action");
    }
    const [response] = result.data.responses;
    if (
      response === undefined ||
      BigInt(response.signal_hash) !== BigInt(walletSignalHash(request.holder))
    ) {
      throw new RequestRefused(403, "WORLD_ID_INVALID", "World ID proof is for another wallet");
    }
    return { request, now, result: result.data };
  }

  /**
   * Serialized, after World verified the result: decide by wallet and
   * nullifier, then issue.
   *
   * - a wallet this instance already verified is re-issued (a renewal; the
   *   nullifier store is not touched);
   * - else a nullifier seen before is `409 WORLD_ID_ALREADY_USED` (one human,
   *   one wallet per action);
   * - else the nullifier is reserved durably, the credential issued and
   *   published, the wallet recorded as a World ID holder, and only then the
   *   reservation kept. On any failure the reservation is settled by
   *   `holders.json`: kept if the wallet was recorded (a failure after the
   *   commit), freed if not.
   */
  private async issueWorldId(
    verified: VerifiedWorldIdRequest,
    now: number,
    refund: () => boolean,
    ipRef: string,
  ): Promise<IssuedCredentialResponse> {
    const { config, store, logger } = this.options;
    const gate = this.worldIdGate();
    const { request, result } = verified;
    const holderRef = logger.holderRef(request.holder);
    // Read again in the queue: holders may have changed while World answered.
    const base = await store.readBaseIssuance(config.providerId);
    const isNew =
      !store.holders.some((entry) => entry.submitter === request.holder) &&
      !base.some((entry) => entry.submitter === request.holder);

    const renewal = store.isWorldIdHolder(request.holder);
    let reserved: string | undefined;
    if (!renewal) {
      const [response] = result.responses;
      let ref: string;
      try {
        ref = gate.nullifiers.ref(parseNullifier((response as { nullifier: string }).nullifier));
      } catch {
        throw new RequestRefused(403, "WORLD_ID_INVALID", "World ID proof was refused");
      }
      if (gate.nullifiers.isTaken(ref)) {
        this.metrics.increment("xochi_issuer_world_id_total", { outcome: "already_used" });
        logger.log("info", "world_id_already_used", { holderRef });
        throw new RequestRefused(
          409,
          "WORLD_ID_ALREADY_USED",
          "World ID already used for another wallet",
        );
      }
      gate.nullifiers.reserve(ref, request.holder);
      reserved = ref;
    }

    const progress: { root?: Hex; notAfter?: number } = {};
    try {
      const issued = await this.publishFor(
        request.holder,
        now,
        base,
        isNew,
        holderRef,
        true,
        progress,
      );
      if (reserved !== undefined) gate.nullifiers.commit(reserved);
      this.metrics.increment("xochi_issuer_world_id_total", {
        outcome: renewal ? "renewed" : "issued",
      });
      return issued;
    } catch (error) {
      if (reserved !== undefined) {
        if (store.isWorldIdHolder(request.holder)) {
          // The commit landed before the failure: the wallet holds the credential.
          gate.nullifiers.commit(reserved);
        } else if (progress.root !== undefined) {
          // A publish was attempted and may still land (up to its notAfter) with
          // this wallet in its root: keep the nullifier reserved; recovery (the
          // timer and startup) reads the chain.
          gate.nullifiers.hold(reserved, progress.root, progress.notAfter ?? now);
          logger.log("error", "world_id_reservation_held", { holderRef, root: progress.root });
        } else {
          gate.nullifiers.release(reserved);
        }
      }
      if (
        error instanceof RequestRefused &&
        progress.root === undefined &&
        ["ISSUER_FULL", "UNAVAILABLE", "ISSUER_BUSY"].includes(error.code)
      ) {
        // World verified, but this issuer could not issue: the holder's
        // context and budgets come back once, as for an outage.
        logger.log("warn", "world_id_issue_refused", { holderRef, refunded: refund() });
      }
      if (error instanceof RequestRefused) throw error;
      logger.log("error", "issue_failed", { holderRef, ipRef, error: formatError(error) });
      throw new RequestRefused(500, "INTERNAL", "issuing failed");
    }
  }

  /**
   * World's verify API reachability (`ok`, `unavailable`, `unreachable`), or
   * undefined on the test issuer. Apart from `health()`'s checks, like the
   * signal providers: renewals do not need World. Cached like `health()`.
   */
  worldIdHealth(): Promise<string> | undefined {
    const gate = this.options.worldId;
    if (gate === undefined) return undefined;
    const at = Date.now();
    if (this.worldHealthCache !== undefined && at - this.worldHealthCache.at < HEALTH_CACHE_MS) {
      return this.worldHealthCache.report;
    }
    const report = gate.verifier.reachability();
    this.worldHealthCache = { at, report };
    return report;
  }

  /**
   * Step 6 (serialized, so check-then-record cannot race): refuse a stale
   * request or a spent nonce, else spend the nonce durably, even if issuing
   * then fails. Judged by the highest chain time seen, so a lagging RPC
   * cannot re-open a pruned nonce. Returns that chain time.
   */
  private spendNonce(
    verified: VerifiedRequest<{ nonce: Hex; issuedAt: number }>,
    clientKey: string,
  ): number {
    const { store } = this.options;
    const { request } = verified;
    store.pruneNonces(verified.now, CREDENTIAL_REQUEST_MAX_AGE_SECONDS);
    const now = store.observeChainTime(verified.now);
    if (!isFresh(request.issuedAt, now)) {
      this.chargeReject(clientKey);
      throw new RequestRefused(403, "REQUEST_EXPIRED", "request is stale or from the future");
    }
    if (store.hasNonce(request.nonce)) {
      this.chargeReject(clientKey);
      throw new RequestRefused(409, "NONCE_REPLAYED", "nonce already used");
    }
    store.spendNonce(request.nonce, request.issuedAt);
    return now;
  }

  /** The budgets a credential request spends. */
  private credentialBudgets(
    holder: Address,
    clientKey: string,
    isNew: boolean,
  ): [RateScope, SlidingWindowLimiter, string][] {
    return [
      ["client", this.clientLimiter, clientKey],
      ["holder", this.holderLimiter, holder],
      ...(isNew
        ? ([["new_holder", this.newHolderLimiter, clientKey]] as [
            RateScope,
            SlidingWindowLimiter,
            string,
          ][])
        : []),
      ["global", this.globalLimiter, "global"],
    ];
  }

  /** Spend every budget in `steps`, or none of them. */
  private takeBudgets(
    steps: [RateScope, SlidingWindowLimiter, string][],
    holderRef: string,
    ipRef: string,
  ): [SlidingWindowLimiter, string, number][] {
    const nowMs = Date.now();
    const taken: [SlidingWindowLimiter, string, number][] = [];
    for (const [scope, limiter, key] of steps) {
      const decision = limiter.take(key, nowMs);
      if (!decision.allowed) {
        for (const [spent, spentKey, at] of taken) spent.releaseAt(spentKey, at);
        this.metrics.increment("xochi_issuer_rate_limited_total", { scope });
        this.options.logger.log("warn", "rate_limited", { scope, holderRef, ipRef });
        throw rateLimited(scope, decision.retryAfterSeconds);
      }
      taken.push([limiter, key, decision.at as number]);
    }
    return taken;
  }

  private setHolderCount(count: number): void {
    // A capacity change must show on the next /healthz, not after the cache expires.
    this.healthCache = undefined;
    this.holderCount = count;
    this.full = count >= this.options.config.maxHolders;
    this.metrics.set("xochi_issuer_holders", count);
    this.metrics.set("xochi_issuer_capacity_full", this.full ? 1 : 0);
  }

  /**
   * Drop issuer holders whose credential is unproven `proofGraceSeconds` after
   * it was issued: at most `checks` on-chain lookups, oldest first. A holder
   * with a 0x04 attestation recorded since its first credential is marked
   * proved and kept until its credential expires. A failed lookup keeps the
   * holder (logged).
   */
  private async reclaim(
    holders: HolderRecord[],
    now: number,
    checks: number,
  ): Promise<{ holders: HolderRecord[]; changed: boolean }> {
    const { config, logger } = this.options;
    const due = holders
      .filter(
        (holder) =>
          holder.provedAt === null && now - holder.lastIssuedAt > config.proofGraceSeconds,
      )
      .sort((a, b) => a.lastIssuedAt - b.lastIssuedAt)
      .slice(0, checks);
    if (due.length === 0) return { holders, changed: false };
    const outcome = new Map<string, number | null>();
    for (const holder of due) {
      try {
        let provedAt: number | null = null;
        for (const jurisdictionId of config.jurisdictionIds) {
          const { attestation } = await this.oracle.checkComplianceByType(
            holder.submitter,
            jurisdictionId,
            ATTESTATION_PROOF_TYPE,
          );
          const at = Number(attestation.timestamp);
          if (at >= holder.firstIssuedAt) {
            provedAt = at;
            break;
          }
        }
        outcome.set(holder.submitter, provedAt);
      } catch (error) {
        logger.log("warn", "reclaim_check_failed", {
          holderRef: logger.holderRef(holder.submitter),
          error: formatError(error),
        });
      }
    }
    const kept: HolderRecord[] = [];
    for (const holder of holders) {
      if (!outcome.has(holder.submitter)) {
        kept.push(holder);
        continue;
      }
      const provedAt = outcome.get(holder.submitter) ?? null;
      if (provedAt !== null) {
        kept.push({ ...holder, provedAt });
        continue;
      }
      this.metrics.increment("xochi_issuer_holders_reclaimed_total", { reason: "unproven" });
      logger.log("info", "holder_reclaimed", {
        holderRef: logger.holderRef(holder.submitter),
        reason: "unproven",
      });
    }
    return { holders: kept, changed: outcome.size > 0 };
  }

  private async publishFor(
    holder: Address,
    now: number,
    base: IssuanceEntry[],
    isNew: boolean,
    holderRef: string,
    /** Verified through World ID just now: record the wallet as a World ID holder. */
    worldIdVerified = false,
    /** Set to the root just before its publish is attempted (its outcome may be unknown after). */
    progress: { root?: Hex; notAfter?: number } = {},
  ): Promise<IssuedCredentialResponse> {
    const { config, store, daemon, api, logger } = this.options;
    const previous = store.holders.find((entry) => entry.submitter === holder);
    const record: HolderRecord = {
      submitter: holder,
      credentialType: CREDENTIAL_TYPE,
      credentialAttribute:
        this.options.worldId === undefined ? CREDENTIAL_ATTRIBUTE : WORLD_ORB_CREDENTIAL_ATTRIBUTE,
      expiryTimestamp: now + config.credentialLifetimeSeconds,
      firstIssuedAt: previous?.firstIssuedAt ?? now,
      lastIssuedAt: now,
      provedAt: previous?.provedAt ?? null,
    };
    const live = store.holders.filter((entry) => entry.expiryTimestamp > now);
    const expired = store.holders.length - live.length;
    if (expired > 0) {
      this.metrics.increment("xochi_issuer_holders_reclaimed_total", { reason: "expired" });
    }
    const others = live.filter((entry) => entry.submitter !== holder);
    const atCapacity =
      isNew && store.merge(base, others, now).credentials.length >= config.maxHolders;
    const reclaimed = await this.reclaim(
      others,
      now,
      atCapacity ? RECLAIM_CHECKS_WHEN_FULL : RECLAIM_CHECKS,
    );
    // Renewals keep their place in the tree order; new holders go last.
    const kept = new Map(reclaimed.holders.map((entry) => [entry.submitter, entry]));
    const holders = live.some((entry) => entry.submitter === holder)
      ? live.flatMap((entry) =>
          entry.submitter === holder ? [record] : (kept.get(entry.submitter) ?? []),
        )
      : [...reclaimed.holders, record];
    const issuance = store.merge(base, holders, now);
    if (issuance.credentials.length > config.maxHolders) {
      // Keep what reclaiming learned, then refuse loudly: /healthz and /metrics report it.
      if (reclaimed.changed || expired > 0) {
        store.updateHolders(reclaimed.holders, store.merge(base, reclaimed.holders, now));
      }
      this.setHolderCount(store.merge(base, store.holders, now).credentials.length);
      this.full = true;
      this.healthCache = undefined;
      this.metrics.set("xochi_issuer_capacity_full", 1);
      this.metrics.increment("xochi_issuer_capacity_refusals_total");
      logger.log("error", "issuer_full", {
        holders: this.holderCount,
        maxHolders: config.maxHolders,
      });
      throw new RequestRefused(503, "ISSUER_FULL", "issuer is full");
    }

    // A fresh epoch per publication (milliseconds, never below the last one), so
    // every root is new; the refresh timer's epochs are unix seconds, a disjoint range.
    const epoch = BigInt(Math.max(Date.now(), Number(store.lastEpoch) + 1));
    const tree = await buildEpochTree(api, issuance, epoch);
    const witness = tree.credentials.find((entry) => entry.submitter === holder);
    if (witness === undefined) throw new Error("holder missing from its own tree");

    this.assertProviderPinned(holderRef);
    const identity = await daemon.identity();
    const onChainSigner = await this.oracle.getCredentialSigner(config.providerId);
    if (getAddress(onChainSigner) !== identity.signer) {
      logger.log("error", "signer_mismatch", {
        daemonSigner: identity.signer,
        onChainSigner,
      });
      throw new RequestRefused(503, "UNAVAILABLE", "issuer unavailable");
    }
    const notBefore = BigInt(now) - NOT_BEFORE_SLACK_SECONDS;
    const notAfter = BigInt(now + config.signingWindowSeconds);
    const signature = await daemon.signCredentialRoot(
      {
        chainId: config.deployment.chainId,
        oracle: this.oracleAddress,
        providerId: config.providerId,
        root: tree.root,
        cid: tree.cid,
        notBefore,
        notAfter,
      },
      identity.signer,
    );
    progress.root = tree.root;
    progress.notAfter = Number(notAfter);
    const tx = await this.rootPublisher.publish({
      root: tree.root,
      cid: tree.cid,
      notBefore,
      notAfter,
      signature,
    });

    store.commitPublication({
      holders,
      epoch,
      issuance,
      publication: {
        epoch: epoch.toString(),
        root: tree.root,
        cid: tree.cid,
        tx,
        notBefore: Number(notBefore),
        notAfter: Number(notAfter),
        publishedAt: now,
        credentials: issuance.credentials.length,
      },
      ...(worldIdVerified ? { worldIdHolder: holder } : {}),
    });
    this.setHolderCount(issuance.credentials.length);
    this.metrics.increment("xochi_issuer_publications_total");
    // No tree index here: with the state files it would undo the pseudonym.
    logger.log("info", "credential_issued", {
      holderRef,
      renewal: !isNew,
      credentials: issuance.credentials.length,
      epoch: epoch.toString(),
      root: tree.root,
      tx,
    });
    return {
      providerId: String(config.providerId),
      submitter: holder,
      credentialType: witness.credentialType,
      credentialAttribute: witness.credentialAttribute,
      expiryTimestamp: String(witness.expiryTimestamp),
      credentialRoot: tree.root,
      merkleIndex: witness.index,
      merklePath: witness.merklePath,
    };
  }

  /** Whether the issuer can issue now (cached for a few seconds). */
  health(): Promise<HealthReport> {
    const at = Date.now();
    if (this.healthCache !== undefined && at - this.healthCache.at < HEALTH_CACHE_MS) {
      return this.healthCache.report;
    }
    const report = this.checkHealth();
    this.healthCache = { at, report };
    return report;
  }

  /**
   * Each signal provider's daemon (0x09) by provider id, or undefined when
   * none is configured. Apart from `health()` and its `checks`: a provider
   * down only lowers how many sign, 0x04 issuing does not depend on it, and
   * each daemon gets a short timeout, so a stalled daemon never holds up the
   * 0x04 report. Cached like `health()`.
   */
  signalHealth(): Promise<Record<string, string>> | undefined {
    const { signals } = this.options;
    if (signals === undefined) return undefined;
    const at = Date.now();
    if (this.signalHealthCache !== undefined && at - this.signalHealthCache.at < HEALTH_CACHE_MS) {
      return this.signalHealthCache.report;
    }
    const report = signals.health();
    this.signalHealthCache = { at, report };
    return report;
  }

  private async checkHealth(): Promise<HealthReport> {
    const { config, daemon, logger } = this.options;
    const checks: Record<string, string> = {};
    let credentialSigner: Address | null = null;
    const check = async (name: string, run: () => Promise<string | undefined>) => {
      try {
        checks[name] = (await run()) ?? "ok";
      } catch (error) {
        checks[name] = "unreachable";
        logger.log("warn", "health_check_failed", { check: name, error: formatError(error) });
      }
    };
    await check("rpc", async () => {
      const chainId = await getChainId(this.publicClient);
      return chainId === config.deployment.chainId ? undefined : `chain ${String(chainId)}`;
    });
    await check("daemon", async () => {
      await daemon.checkHealth();
      return undefined;
    });
    await check("credentialSigner", async () => {
      const identity = await daemon.identity();
      const onChain = getAddress(await this.oracle.getCredentialSigner(config.providerId));
      credentialSigner = identity.signer;
      return onChain === identity.signer ? undefined : "not the Oracle's signer";
    });
    await check("publisher", async () => {
      const onChain = getAddress(await this.oracle.getProviderPublisher(config.providerId));
      if (onChain !== this.publisher) return "not the Oracle's publisher";
      const balance = await getBalance(this.publicClient, { address: this.publisher });
      return balance > 0n ? undefined : "no balance";
    });
    if (config.providerSource === "oracle") {
      checks.oracleProvider = this.providerRefusal === undefined ? "ok" : "mismatch";
    }
    checks.capacity = this.full ? "full" : "ok";
    const ok = Object.values(checks).every((value) => value === "ok");
    return {
      ok,
      checks,
      credentialSigner,
      holders: this.holderCount,
      maxHolders: config.maxHolders,
    };
  }
}
