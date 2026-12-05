/**
 * The issuing service: `POST /credentials` semantics, independent of HTTP.
 *
 * It follows the issuer rules of the widget's wire format
 * (`packages/widget/src/credential/request.ts`, imported, not copied) with the
 * answers the widget's test issuer gives, plus rate limits:
 *
 * 1. the body parses as a `CredentialRequest` (400);
 * 2. `issuer` is the configured public origin, never the listen address (403);
 * 3. `chainId` and `oracle` are this deployment's (403);
 * 4. `issuedAt` is fresh against chain time (403);
 * 5. the holder's EIP-191 signature verifies (`verifyMessage`, so smart
 *    wallets work too) (403);
 * 6. the nonce is new; it is then recorded durably before anything else
 *    happens, so a replay, also after a restart, gets 409;
 * 7. the holder's and the global budgets have room (429);
 * 8. the holder's credential is (re)issued into a new epoch tree over the
 *    merged issuance, the root is signed by the daemon and published from the
 *    publisher account, and only after the receipt does the state commit and
 *    the holder get its witness.
 *
 * Requests run one at a time (each publishes a root), with a bounded queue.
 */

import type { Barretenberg } from "@aztec/bb.js";
import { ERC8262Oracle } from "@xochi/sdk";
import {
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
import { getBalance, getBlock, getChainId } from "viem/actions";

import {
  CREDENTIAL_REQUEST_MAX_AGE_SECONDS,
  CREDENTIAL_REQUEST_MAX_SKEW_SECONDS,
  CredentialRequestSchema,
  credentialRequestMessage,
  type IssuedCredentialResponse,
} from "../../widget/src/credential/request.ts";
import type { IssuerConfig } from "./config.ts";
import type { SigningDaemonClient } from "./daemon-client.ts";
import { formatError, type Logger } from "./log.ts";
import { SlidingWindowLimiter } from "./rate-limit.ts";
import type { HolderRecord, IssuerStore } from "./store.ts";
import { buildEpochTree } from "./tree.ts";

/** KYC basic, attribute 1: what this test provider attests for every holder. */
const CREDENTIAL_TYPE = 1;
const CREDENTIAL_ATTRIBUTE = "1";
/** The signing window starts this far before chain time, as ERC-8262's publish script does. */
const NOT_BEFORE_SLACK_SECONDS = 60n;
const RECEIPT_TIMEOUT_MS = 180_000;
const HEALTH_CACHE_MS = 10_000;

/** A request refused with an HTTP status and a client-facing reason. */
export class RequestRefused extends Error {
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;
  constructor(status: number, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "RequestRefused";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface HealthReport {
  ok: boolean;
  checks: Record<string, "ok" | string>;
  credentialSigner: Address | null;
}

export interface CredentialIssuerOptions {
  config: IssuerConfig;
  api: Barretenberg;
  store: IssuerStore;
  daemon: SigningDaemonClient;
  publisher: PrivateKeyAccount;
  logger: Logger;
}

function chainFor(config: IssuerConfig): Chain {
  return defineChain({
    id: config.deployment.chainId,
    name: config.deployment.network,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
}

function isNonceRace(error: unknown): boolean {
  return /nonce too low|nonce has already been used|replacement transaction underpriced|already known/i.test(
    formatError(error),
  );
}

export class CredentialIssuer {
  readonly publicClient: PublicClient;
  private readonly oracle: ERC8262Oracle;
  private readonly oracleAddress: Address;
  private readonly holderLimiter: SlidingWindowLimiter;
  private readonly globalLimiter: SlidingWindowLimiter;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private healthCache: { at: number; report: Promise<HealthReport> } | undefined;
  private readonly options: CredentialIssuerOptions;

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
    const windowMs = config.rateLimits.windowSeconds * 1_000;
    this.holderLimiter = new SlidingWindowLimiter(config.rateLimits.perHolder, windowMs);
    this.globalLimiter = new SlidingWindowLimiter(config.rateLimits.global, windowMs);
  }

  get publisher(): Address {
    return this.options.publisher.address;
  }

  /** Queue one request; refuses with 503 when the queue is full. */
  submit(body: unknown, ipRef: string): Promise<IssuedCredentialResponse> {
    if (this.pending >= this.options.config.maxPending) {
      return Promise.reject(new RequestRefused(503, "issuer is busy", 5));
    }
    this.pending += 1;
    const run = this.queue.then(() => this.issue(body, ipRef));
    // The chain only orders requests; each outcome is handled by the caller of `run`.
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run.finally(() => {
      this.pending -= 1;
    });
  }

  /** Resolves once every queued request has finished. */
  async drain(): Promise<void> {
    await this.queue;
  }

  private async issue(body: unknown, ipRef: string): Promise<IssuedCredentialResponse> {
    const { config, store, logger } = this.options;
    const parsed = CredentialRequestSchema.safeParse(body);
    if (!parsed.success) throw new RequestRefused(400, "malformed credential request");
    const request = parsed.data;
    if (request.issuer !== config.publicOrigin) {
      throw new RequestRefused(403, "request is for another issuer");
    }
    if (request.chainId !== config.deployment.chainId || request.oracle !== this.oracleAddress) {
      throw new RequestRefused(403, "request is for another deployment");
    }
    const now = Number((await getBlock(this.publicClient, { blockTag: "latest" })).timestamp);
    if (
      request.issuedAt > now + CREDENTIAL_REQUEST_MAX_SKEW_SECONDS ||
      now - request.issuedAt > CREDENTIAL_REQUEST_MAX_AGE_SECONDS
    ) {
      throw new RequestRefused(403, "request is stale or from the future");
    }
    const signed = await this.publicClient.verifyMessage({
      address: request.holder,
      message: credentialRequestMessage(request),
      signature: request.signature,
    });
    if (!signed) throw new RequestRefused(403, "signature does not match the holder");

    // Requests are serialized, so check-then-record cannot race. A nonce is
    // spent (durably) once its signature verifies, even if issuing then fails.
    store.pruneNonces(now, CREDENTIAL_REQUEST_MAX_AGE_SECONDS);
    if (store.hasNonce(request.nonce)) throw new RequestRefused(409, "nonce already used");
    store.spendNonce(request.nonce, request.issuedAt);

    const holderRef = logger.holderRef(request.holder);
    const nowMs = Date.now();
    const holderBudget = this.holderLimiter.take(request.holder, nowMs);
    if (!holderBudget.allowed) {
      logger.log("warn", "rate_limited", { scope: "holder", holderRef, ipRef });
      throw new RequestRefused(429, "rate limited", holderBudget.retryAfterSeconds);
    }
    const globalBudget = this.globalLimiter.take("global", nowMs);
    if (!globalBudget.allowed) {
      this.holderLimiter.release(request.holder);
      logger.log("warn", "rate_limited", { scope: "global", holderRef, ipRef });
      throw new RequestRefused(429, "rate limited", globalBudget.retryAfterSeconds);
    }

    try {
      return await this.publishFor(request.holder, now, holderRef);
    } catch (error) {
      if (error instanceof RequestRefused) throw error;
      logger.log("error", "issue_failed", { holderRef, ipRef, error: formatError(error) });
      throw new RequestRefused(500, "issuing failed");
    }
  }

  private async publishFor(
    holder: Address,
    now: number,
    holderRef: string,
  ): Promise<IssuedCredentialResponse> {
    const { config, store, daemon, api, logger } = this.options;
    const expiryTimestamp = now + config.credentialLifetimeSeconds;
    const previous = store.holders.find((entry) => entry.submitter === holder);
    const record: HolderRecord = {
      submitter: holder,
      credentialType: CREDENTIAL_TYPE,
      credentialAttribute: CREDENTIAL_ATTRIBUTE,
      expiryTimestamp,
      firstIssuedAt: previous?.firstIssuedAt ?? now,
      lastIssuedAt: now,
    };
    const holders = [
      ...store.holders
        .map((entry) => (entry.submitter === holder ? record : entry))
        .filter((entry) => entry.expiryTimestamp > now),
      ...(previous === undefined ? [record] : []),
    ];
    const issuance = store.merge(await store.readBaseIssuance(config.providerId), holders, now);
    if (issuance.credentials.length > config.maxHolders) {
      logger.log("error", "issuer_full", { holders: issuance.credentials.length });
      throw new RequestRefused(503, "issuer is full");
    }

    // A fresh epoch per publication (milliseconds, never below the last one), so
    // every root is new; the refresh timer's epochs are unix seconds, a disjoint range.
    const epoch = BigInt(Math.max(Date.now(), Number(store.lastEpoch) + 1));
    const tree = await buildEpochTree(api, issuance, epoch);
    const witness = tree.credentials.find((entry) => entry.submitter === holder);
    if (witness === undefined) throw new Error("holder missing from its own tree");

    const identity = await daemon.identity();
    const onChainSigner = await this.oracle.getCredentialSigner(config.providerId);
    if (getAddress(onChainSigner) !== identity.signer) {
      logger.log("error", "signer_mismatch", {
        daemonSigner: identity.signer,
        onChainSigner,
      });
      throw new RequestRefused(503, "issuer unavailable");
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
    const tx = await this.publish(tree.root, tree.cid, notBefore, notAfter, signature);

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
    });
    logger.log("info", "credential_issued", {
      holderRef,
      renewal: previous !== undefined,
      merkleIndex: Number(witness.index),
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

  /** Broadcast `publishCredentialRoot` and wait for a successful receipt. */
  private async publish(
    root: Hex,
    cid: string,
    notBefore: bigint,
    notAfter: bigint,
    signature: Hex,
  ): Promise<Hex> {
    const { config, logger } = this.options;
    const send = () =>
      this.oracle.publishCredentialRoot(
        config.providerId,
        root,
        cid,
        notBefore,
        notAfter,
        signature,
      );
    let hash: Hex;
    try {
      hash = await send();
    } catch (error) {
      // The refresh timer broadcasts from the same publisher account; if both
      // picked the same account nonce, send once more with a fresh one.
      if (!isNonceRace(error)) throw error;
      logger.log("warn", "publish_nonce_retry", { error: formatError(error) });
      hash = await send();
    }
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash,
      timeout: RECEIPT_TIMEOUT_MS,
    });
    if (receipt.status !== "success") throw new Error(`publishCredentialRoot ${hash} reverted`);
    return hash;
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
    const ok = Object.values(checks).every((value) => value === "ok");
    return { ok, checks, credentialSigner };
  }
}
