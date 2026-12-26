import { atomic, parseRamp, type RampIntent, type RampMoney } from "@xochi/client";
import { getContracts, getCurrencyCodeFromHash } from "@zkp2p/sdk";
import {
  createPublicClient,
  http,
  fallback,
  type Transport,
  decodeEventLog,
  decodeFunctionData,
  erc20Abi,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { z } from "zod";
import { normalizePeerMakerEvidence } from "./maker.js";
import { boundedPeerRead, checkPeerAbort, peerConfiguration } from "./discovery.js";
import type {
  MakerDepositFacts,
  MakerPreparedTransaction,
  MakerReadiness,
  MakerReconciliation,
  PeerMakerIO,
} from "./offramp.js";
import { readMarketRate } from "./marketRate.js";
import { IDENTITY_RAILS, paysOut } from "./payouts.js";
import type { MakerExecutionTerms } from "./sdkMaker.js";
import type { ProtectedMakerMapping } from "./protectedMapping.js";
import type { PeerDiscoveryOptions } from "./types.js";
import { peerCuratorOrigin } from "./environment.js";
import { PEER_ENVIRONMENT } from "../../config.js";

export interface MakerChainTransaction {
  chainId?: number;
  from: string;
  to: string | null;
  input: Hex;
  value: bigint;
}
export interface MakerChainReceipt {
  status: "success" | "reverted";
  blockNumber: bigint;
  transactionHash: Hex;
  logs: readonly { address: string; topics: readonly Hex[]; data: Hex }[];
}
interface MakerRPCTransport {
  type?: string;
  url?: string;
  fetchOptions?: RequestInit;
  transports?: readonly { config: { type: string }; value?: MakerRPCTransport }[];
}
function abortableTransport(source: MakerRPCTransport | undefined, signal: AbortSignal): Transport {
  if (source?.type === "http" && source.url)
    return http(source.url, { fetchOptions: { ...source.fetchOptions, signal }, retryCount: 0 });
  if (source?.type === "fallback" && source.transports?.length)
    return fallback(
      source.transports.map((entry) =>
        abortableTransport({ ...entry.value, type: entry.config.type }, signal),
      ),
      { retryCount: 0 },
    );
  return broken();
}
export type MakerPublicClient = {
  /** Custom transports must bind cancellation to their underlying requests. */
  withSignal?(signal: AbortSignal): MakerPublicClient;
  transport?: MakerRPCTransport;
} & Pick<PublicClient, "getChainId" | "getBlockNumber" | "readContract" | "call"> & {
    getTransaction(input: { hash: Hex }): Promise<MakerChainTransaction>;
    getTransactionReceipt(input: { hash: Hex }): Promise<MakerChainReceipt>;
  };
/** Bind a read/simulation to an independent transport scope. */
export function makerClientWithSignal(
  source: MakerPublicClient,
  signal?: AbortSignal,
): MakerPublicClient {
  checkPeerAbort(signal);
  return signal
    ? (source.withSignal?.(signal) ??
        createPublicClient({ transport: abortableTransport(source.transport, signal) }))
    : source;
}
const uint = z
  .string()
  .max(78)
  .regex(/^(0|[1-9][0-9]*)$/);
const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const indexedDeposit = z.object({
  depositId: uint,
  chainId: z.union([z.literal(8453), z.literal("8453")]),
  escrowAddress: addr,
  depositor: addr,
  token: addr,
  remainingDeposits: uint,
  outstandingIntentAmount: uint,
  totalAmountTaken: uint,
  totalWithdrawn: uint,
  blockNumber: uint,
  status: z.enum(["ACTIVE", "CLOSED", "WITHDRAWN"]),
});
const tupleDeposit = z.object({
  depositor: addr,
  token: addr,
  remainingDeposits: z.bigint().nonnegative(),
  outstandingIntentAmount: z.bigint().nonnegative(),
  intentAmountRange: z.object({ min: z.bigint().nonnegative(), max: z.bigint().nonnegative() }),
});
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const zero = "0x0000000000000000000000000000000000000000";
function broken(): never {
  throw new Error("capability_unavailable");
}
/** The least one buyer may take, in USDC atomic units: 1 USDC. */
const SMALLEST_PURCHASE = 1_000_000n;
const DEPOSIT_QUERY = `query MakerDeposit($id: String!) {
 Deposit_by_pk(id: $id) { depositId chainId escrowAddress depositor token remainingDeposits outstandingIntentAmount totalAmountTaken totalWithdrawn blockNumber status }
 Intent(where: {depositId: {_eq: $id}}, limit: 1001) { intentHash amount status releasedAmount orchestratorAddress paymentAmount paymentCurrency }
 DepositFundActivity(where: {depositId: {_eq: $id}}, limit: 1001) { activityType amount blockNumber }
}`;
/**
 * Rails whose maker deposits Peer refuses until Seller Autopilot is connected
 * (docs.peer.xyz "Seller Autopilot"; the seller guide). Registration alone never
 * makes them ready.
 */
export const SELLER_AUTOPILOT_RAILS: readonly string[] = ["venmo", "cashapp", "paypal", "xmoney"];

const sellerCredentialBody = z.object({
  responseObject: z.object({ status: z.enum(["active", "inactive", "missing"]) }),
});

/**
 * Peer's public, unauthenticated Seller Autopilot status for a registered maker
 * (`GET /v2/makers/{rail}/{payeeHash}/seller-credential/status`, the SDK's
 * `apiGetSellerCredentialStatus`). An unreadable answer (transport, HTTP or
 * shape) is `unknown`: never ready on a guess, and never a setup step either.
 */
export async function sellerCredentialStatus(
  options: { environment?: PeerDiscoveryOptions["environment"]; fetch?: typeof fetch },
  rail: string,
  payeeHash: string,
  signal?: AbortSignal,
): Promise<"active" | "inactive" | "missing" | "unknown"> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(payeeHash) || !/^[a-z][a-z0-9_]{0,31}$/.test(rail))
    return "missing";
  const origin = peerCuratorOrigin(options.environment ?? PEER_ENVIRONMENT);
  try {
    const response = await (options.fetch ?? fetch)(
      `${origin}/v2/makers/${rail}/${payeeHash.toLowerCase()}/seller-credential/status`,
      {
        method: "GET",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
          : AbortSignal.timeout(10_000),
        credentials: "omit",
        redirect: "error",
      },
    );
    checkPeerAbort(signal);
    // Peer's own "no such maker" is an answer; any other refusal is not.
    if (response.status === 404) return "missing";
    if (!response.ok) {
      console.warn("[xochi-widget] Peer seller status unavailable", rail, response.status);
      return "unknown";
    }
    return sellerCredentialBody.parse(await response.json()).responseObject.status;
  } catch (error) {
    checkPeerAbort(signal);
    // Bounded: the rail and error class only, never the payee hash or a raw message.
    console.warn(
      "[xochi-widget] Peer seller status read failed",
      rail,
      error instanceof Error ? error.name : "unknown",
    );
    return "unknown";
  }
}
const indexerDepositId = (escrow: string, id: string) => `${escrow.toLowerCase()}_${id}`;
/** No automatic retries/sleeps: Retry-After prevents subsequent requests until its deadline. */
export function createMakerIndexer(options: {
  environment?: PeerDiscoveryOptions["environment"];
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const endpoint =
    options.environment === "staging"
      ? "https://indexer-staging.zkp2p.xyz/v1/graphql"
      : "https://indexer.zkp2p.xyz/v1/graphql";
  let blockedUntil = 0;
  const now = options.now ?? Date.now;
  return async (
    query: string,
    variables: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    checkPeerAbort(signal);
    if (now() < blockedUntil) broken();
    try {
      const response = await (options.fetch ?? fetch)(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
          : AbortSignal.timeout(10_000),
        credentials: "omit",
        redirect: "error",
      });
      checkPeerAbort(signal);
      if (response.status === 429) {
        const after = response.headers.get("Retry-After");
        const seconds = after && /^\d+$/.test(after) ? Number(after) : undefined;
        const date = after ? Date.parse(after) : NaN;
        blockedUntil = Math.max(
          now() + 1000,
          seconds !== undefined && Number.isSafeInteger(seconds)
            ? now() + seconds * 1000
            : Number.isFinite(date)
              ? date
              : now() + 30_000,
        );
        broken();
      }
      if (!response.ok) broken();
      const body = z
        .object({ data: z.record(z.string(), z.unknown()), errors: z.unknown().optional() })
        .parse(await response.json());
      checkPeerAbort(signal);
      if (body.errors !== undefined) broken();
      return body.data;
    } catch {
      checkPeerAbort(signal);
      broken();
    }
  };
}
export function createDefaultMakerReads(options: {
  publicClient: MakerPublicClient;
  /** Internal request scope, propagated by the public read wrappers below. */
  signal?: AbortSignal;
  indexer?: ReturnType<typeof createMakerIndexer>;
  wallet: string;
  environment?: PeerDiscoveryOptions["environment"];
  fetch?: typeof fetch;
  now?: () => number;
  /**
   * Provider-private registration success, not caller UI metadata: the
   * registered payee hash for `rail`, or undefined when not registered.
   */
  registered(rail: string): string | undefined;
}) {
  const config = peerConfiguration({ environment: options.environment });
  const contracts = getContracts(8453, options.environment ?? "production");
  const escrow = config.escrow as Address,
    orchestrator = config.orchestrator as Address;
  const escrowAbi: Abi = contracts.abis.escrowV2 ?? broken();
  const orchestratorAbi: Abi = contracts.abis.orchestratorV4 ?? broken();
  if (!escrowAbi || !orchestratorAbi) broken();
  const now = options.now ?? Date.now;
  const indexer = options.indexer ?? createMakerIndexer(options);
  const query = (text: string, variables: Record<string, string>) =>
    indexer(text, variables, options.signal);
  const client = makerClientWithSignal(options.publicClient, options.signal);
  async function scoped<T>(
    signal: AbortSignal | undefined,
    run: (scope: typeof result) => Promise<T>,
  ): Promise<T> {
    if (!signal) return run(result);
    return boundedPeerRead(
      (bound) => run(createDefaultMakerReads({ ...options, indexer, signal: bound })),
      signal,
    ) as Promise<T>;
  }

  async function block() {
    checkPeerAbort(options.signal);
    if ((await client.getChainId()) !== 8453) broken();
    checkPeerAbort(options.signal);
    return client.getBlockNumber();
  }
  async function read(
    address: Address,
    abi: Abi,
    name: string,
    args: readonly unknown[],
    blockNumber: bigint,
  ): Promise<unknown> {
    checkPeerAbort(options.signal);
    return client.readContract({
      address,
      abi,
      functionName: name,
      args,
      blockNumber,
    });
  }
  const escrowRead = (name: string, args: readonly unknown[], height: bigint) =>
    read(escrow, escrowAbi, name, args, height);
  async function terms(intent: RampIntent, rail: string): Promise<MakerExecutionTerms> {
    const { currency } = intent.fiat;
    try {
      if (
        intent.direction !== "offramp" ||
        intent.route ||
        intent.region !== undefined ||
        !same(intent.recipient, options.wallet) ||
        !paysOut(config.rails, rail, currency)
      )
        broken();
      const height = await block();
      const [paused, orchestratorPaused, balance] = await Promise.all([
        escrowRead("paused", [], height),
        read(orchestrator, orchestratorAbi, "paused", [], height),
        read(
          config.settlement.asset_id as Address,
          erc20Abi,
          "balanceOf",
          [options.wallet],
          height,
        ),
      ]);
      if (
        paused !== false ||
        orchestratorPaused !== false ||
        typeof balance !== "bigint" ||
        balance <= 0n
      )
        broken();
      const rate = await readMarketRate(client, currency, height);
      const exact = BigInt(intent.exact.money.atomic);
      const amount =
        intent.exact.side === "crypto" ? exact : (exact * 10n ** 18n + rate - 1n) / rate;
      if (amount <= 0n || amount > balance) broken();
      return {
        minimum: atomic(amount < SMALLEST_PURCHASE ? amount : SMALLEST_PURCHASE),
        maximum: atomic(amount),
        conversionRate: atomic(rate),
        validUntil: new Date(now() + 20_000).toISOString(),
      };
    } catch {
      checkPeerAbort(options.signal);
      broken();
    }
  }
  async function receipt(hash: string, owner: string, expected?: MakerPreparedTransaction) {
    const height = await block();
    const [tx, result] = await Promise.all([
      client.getTransaction({ hash: hash as Hex }),
      client.getTransactionReceipt({ hash: hash as Hex }),
    ]);
    if (
      !same(tx.from, owner) ||
      !tx.to ||
      tx.chainId !== 8453 ||
      result.blockNumber > height ||
      result.transactionHash.toLowerCase() !== hash.toLowerCase()
    )
      broken();
    if (
      expected &&
      (!same(tx.to, expected.to) ||
        tx.input.toLowerCase() !== expected.data.toLowerCase() ||
        tx.value !== expected.value ||
        expected.chainId !== 8453)
    )
      broken();
    return { tx, result };
  }
  function creationId(
    logs: Awaited<ReturnType<MakerPublicClient["getTransactionReceipt"]>>["logs"],
    owner: string,
  ): { depositId: string; amount: string } {
    const found: { depositId: string; amount: string }[] = [];
    for (const log of logs) {
      if (!same(log.address, escrow)) continue;
      try {
        const decoded = decodeEventLog({
          abi: escrowAbi,
          eventName: "DepositReceived",
          topics: log.topics as [Hex, ...Hex[]],
          data: log.data,
        });
        const args = z
          .object({
            depositId: z.bigint().nonnegative(),
            depositor: addr,
            token: addr,
            amount: z.bigint().positive(),
          })
          .parse(decoded.args);
        if (same(args.depositor, owner) && same(args.token, config.settlement.asset_id))
          found.push({ depositId: atomic(args.depositId), amount: atomic(args.amount) });
      } catch {
        /* Other escrow event. */
      }
    }
    if (found.length !== 1) broken();
    return found[0];
  }
  /** The one currency this widget's `createDeposit` lists; undefined for any other shape. */
  function createdCurrency(params: unknown): string | undefined {
    const listed = z
      .object({ currencies: z.tuple([z.tuple([z.object({ code: hex32 })])]) })
      .safeParse(params);
    return listed.success
      ? getCurrencyCodeFromHash(listed.data.currencies[0][0].code.toLowerCase())
      : undefined;
  }
  async function sellerReadiness(rail: string): Promise<MakerReadiness> {
    const payeeHash = options.registered(rail);
    const identity = IDENTITY_RAILS.includes(rail);
    const base = {
      oracleFresh: true,
      requiresIdentityAttestation: identity,
      identityAttested: false,
      // This transport cannot attest identity: those rails are unavailable here.
      identitySetupAvailable: false,
    };
    if (!payeeHash) return { ...base, sellerSetup: "required" };
    if (identity) return { ...base, sellerSetup: "unknown" };
    if (!SELLER_AUTOPILOT_RAILS.includes(rail)) return { ...base, sellerSetup: "ready" };
    // Registration alone does not prove Seller Autopilot eligibility: ready only
    // once Peer's public status reads `active`. An unreadable status is unknown
    // (temporarily unavailable), never a setup step the user must redo.
    const status = await sellerCredentialStatus(
      { environment: options.environment, fetch: options.fetch },
      rail,
      payeeHash,
      options.signal,
    );
    return {
      ...base,
      sellerSetup: status === "active" ? "ready" : status === "unknown" ? "unknown" : "required",
    };
  }
  const reads: Pick<PeerMakerIO, "readiness" | "allowance" | "deposit" | "reconcile"> = {
    async readiness(intent, rail) {
      await terms(intent, rail);
      return sellerReadiness(rail);
    },
    async allowance(owner, amount) {
      try {
        const value = await read(
          config.settlement.asset_id as Address,
          erc20Abi,
          "allowance",
          [owner, escrow],
          await block(),
        );
        return typeof value === "bigint" && value >= BigInt(atomic(amount));
      } catch {
        checkPeerAbort(options.signal);
        broken();
      }
    },
    async reconcile(hash, action, owner, expected): Promise<MakerReconciliation> {
      try {
        const { result } = await receipt(hash, owner, expected);
        if (result.status === "reverted") return { state: "reverted" };
        return action === "create_deposit"
          ? { state: "confirmed", ...creationId(result.logs, owner) }
          : { state: "confirmed" };
      } catch {
        checkPeerAbort(options.signal);
        return { state: "pending" };
      }
    },
    async deposit(depositId, owner): Promise<MakerDepositFacts> {
      try {
        const id = atomic(depositId),
          height = await block();
        const composite = indexerDepositId(escrow, id);
        const data = z
          .object({
            Deposit_by_pk: indexedDeposit,
            Intent: z
              .array(
                z.object({
                  intentHash: hex32,
                  amount: uint,
                  status: z.string(),
                  releasedAmount: uint.nullable(),
                  paymentAmount: z.unknown().optional(),
                  paymentCurrency: z.unknown().optional(),
                  orchestratorAddress: addr,
                }),
              )
              .max(1000),
            DepositFundActivity: z
              .array(z.object({ activityType: z.string(), amount: uint, blockNumber: uint }))
              .max(1000),
          })
          .parse(await query(DEPOSIT_QUERY, { id: composite }));
        const index = data.Deposit_by_pk;
        if (
          index.depositId !== id ||
          !same(index.escrowAddress, escrow) ||
          !same(index.depositor, owner) ||
          !same(index.token, config.settlement.asset_id) ||
          BigInt(index.blockNumber) > height
        )
          broken();
        const [raw, rawHashes] = await Promise.all([
          escrowRead("getDeposit", [BigInt(id)], height),
          escrowRead("getDepositIntentHashes", [BigInt(id)], height),
        ]);
        const chain = tupleDeposit.parse(raw),
          hashes = z.array(hex32).max(1000).parse(rawHashes);
        const remaining = chain.remainingDeposits,
          outstanding = chain.outstandingIntentAmount;
        // A closed deposit may clear its owner/token tuple. Its confirmed creation receipt
        // and the indexer still establish owner/asset; balances must agree exactly.
        if (
          (!same(chain.depositor, owner) &&
            !(same(chain.depositor, zero) && index.status !== "ACTIVE")) ||
          (!same(chain.token, config.settlement.asset_id) &&
            !(same(chain.token, zero) && index.status !== "ACTIVE")) ||
          remaining !== BigInt(index.remainingDeposits) ||
          outstanding !== BigInt(index.outstandingIntentAmount)
        )
          broken();
        // Peer counts a buyer's expired reservation as available: a withdrawal reclaims it.
        let unmatched = remaining;
        if (remaining + outstanding > 0n) {
          const viewerAddress = contracts.addresses.protocolViewerV4,
            viewerAbi = contracts.abis.protocolViewerV4;
          if (!viewerAddress || !viewerAbi) broken();
          const viewer = z
            .object({
              depositId: z.bigint().nonnegative(),
              availableLiquidity: z.bigint().nonnegative(),
              deposit: tupleDeposit,
            })
            .parse(
              await read(
                viewerAddress as Address,
                viewerAbi,
                "getDeposit",
                [escrow, BigInt(id)],
                height,
              ),
            );
          if (
            viewer.depositId !== BigInt(id) ||
            viewer.deposit.remainingDeposits !== remaining ||
            viewer.deposit.outstandingIntentAmount !== outstanding ||
            viewer.availableLiquidity < remaining ||
            viewer.availableLiquidity > remaining + outstanding
          )
            broken();
          unmatched = viewer.availableLiquidity;
        }
        const active = data.Intent.filter((i) => i.status === "SIGNALED");
        if (
          new Set(active.map((i) => i.intentHash.toLowerCase())).size !== hashes.length ||
          !hashes.every((h) => active.some((i) => same(i.intentHash, h)))
        )
          broken();
        let activeAmount = 0n;
        for (const item of active) {
          if (!same(item.orchestratorAddress, orchestrator)) broken();
          const intent = z
            .object({
              escrow: addr,
              depositId: z.bigint().nonnegative(),
              amount: z.bigint().nonnegative(),
            })
            .parse(
              await read(orchestrator, orchestratorAbi, "getIntent", [item.intentHash], height),
            );
          if (
            !same(intent.escrow, escrow) ||
            intent.depositId !== BigInt(id) ||
            intent.amount !== BigInt(item.amount)
          )
            broken();
          activeAmount += intent.amount;
        }
        if (activeAmount !== outstanding) broken();
        // Paid with proof, or released by hand by the seller in Peer's app (no fiat
        // amount): the index counts both as taken.
        const fulfilled = data.Intent.filter(
          (i) => i.status === "FULFILLED" || i.status === "MANUALLY_RELEASED",
        );
        const filled = fulfilled.reduce((n, i) => {
          if (i.releasedAmount === null) broken();
          return n + BigInt(i.releasedAmount);
        }, 0n);
        const total = (type: string) =>
          data.DepositFundActivity.filter((a) => a.activityType === type).reduce((n, a) => {
            if (BigInt(a.blockNumber) > height) broken();
            return n + BigInt(a.amount);
          }, 0n);
        const withdrawn = total("WITHDRAWN");
        // A closing amount went to Peer, not the owner: the leftover of a deposit
        // created without `retainOnEmpty`. The index counts it as withdrawn.
        const swept = total("CLOSED");
        if (
          filled !== BigInt(index.totalAmountTaken) ||
          withdrawn + swept !== BigInt(index.totalWithdrawn)
        )
          broken();
        // Use the indexer's normalized PaymentVerified fields only. Optional receipt
        // metadata never changes whether the deposit or a withdrawal can proceed.
        let deliveredFiat: RampMoney | undefined;
        let receiptCurrency: string | undefined;
        let receiptAmount = 0n;
        for (const fill of fulfilled) {
          const amount = uint.safeParse(fill.paymentAmount);
          const currencyHash = hex32.safeParse(fill.paymentCurrency);
          const currency = currencyHash.success
            ? getCurrencyCodeFromHash(currencyHash.data.toLowerCase())
            : undefined;
          if (
            !same(fill.orchestratorAddress, orchestrator) ||
            !amount.success ||
            BigInt(amount.data) === 0n ||
            !currency ||
            (receiptCurrency && receiptCurrency !== currency)
          ) {
            receiptCurrency = undefined;
            break;
          }
          receiptCurrency = currency;
          receiptAmount += BigInt(amount.data);
        }
        if (
          receiptCurrency &&
          receiptAmount.toString().length <= 31 &&
          new Set(fulfilled.map((fill) => fill.intentHash.toLowerCase())).size === fulfilled.length
        ) {
          // Peer reports payment amounts in the currency's smallest unit.
          const format = new Intl.NumberFormat("en", {
            style: "currency",
            currency: receiptCurrency,
          });
          deliveredFiat = {
            asset: {
              kind: "fiat",
              currency: receiptCurrency,
              decimals: format.resolvedOptions().maximumFractionDigits ?? 2,
            },
            atomic: atomic(receiptAmount),
          };
        }
        return {
          remaining: atomic(remaining + outstanding),
          ...(deliveredFiat ? { deliveredFiat } : {}),
          unmatched: atomic(unmatched),
          filled: atomic(filled),
          withdrawn: atomic(withdrawn),
          ...(swept > 0n ? { swept: atomic(swept) } : {}),
          activeIntents: active.length,
          closed: index.status !== "ACTIVE",
        };
      } catch {
        checkPeerAbort(options.signal);
        throw new Error("peer_in_doubt");
      }
    },
  };
  async function makerEvidence(intent: RampIntent, rail: string) {
    const value = await terms(intent, rail);
    const ready = await sellerReadiness(rail);
    return {
      observed_at: new Date(now()).toISOString(),
      valid_until: value.validUntil,
      rail,
      currency: intent.fiat.currency,
      chain_id: "eip155:8453",
      asset_id: config.settlement.asset_id,
      decimals: 6,
      ...(intent.region ? { region: intent.region } : {}),
      rate: { numerator: value.conversionRate, denominator: "1000000000000000000" },
      bounds: { minimum: value.minimum, maximum: value.maximum },
      fees: [],
      credential:
        ready.sellerSetup === "ready" && !ready.requiresIdentityAttestation
          ? "verified"
          : "missing",
      wallet: options.wallet,
    };
  }
  const result = {
    reads,
    makerEvidence,
    /**
     * The deposit `hash` opened for this wallet, from the escrow's event alone: a smart
     * account's transaction is sent by a bundler, so `from` and `to` say nothing.
     */
    async createdDeposit(hash: Hex): Promise<string> {
      await block();
      const receipt = await client.getTransactionReceipt({ hash });
      if (receipt.status !== "success" || !same(receipt.transactionHash, hash)) broken();
      return creationId(receipt.logs, options.wallet).depositId;
    },
    async executionTerms(intent: RampIntent, rail: string) {
      const request = parseRamp(intent);
      if (!request.ok || request.value.kind !== "intent") broken();
      const evidence = await makerEvidence(request.value, rail);
      const { offer } = normalizePeerMakerEvidence(
        evidence,
        request.value,
        config,
        rail,
        now(),
        options.wallet,
      );
      if (offer.availability.state !== "available") broken();
      return {
        minimum: evidence.bounds.minimum,
        maximum: evidence.bounds.maximum,
        conversionRate: evidence.rate.numerator,
        validUntil: offer.availability.valid_until,
        capabilityRevision: offer.capability_revision,
      };
    },
    async rebuild(mapping: ProtectedMakerMapping, pendingWithdrawalHash?: string) {
      if (!mapping.creationTxHash) return { state: "pending" as const };
      if (mapping.depositId !== null && BigInt(mapping.legRevision) % 2n === 1n) {
        if (!pendingWithdrawalHash) return { state: "pending" as const };
        try {
          const { tx, result } = await receipt(pendingWithdrawalHash, options.wallet);
          if (
            !tx.to ||
            !same(tx.to, escrow) ||
            tx.value !== 0n ||
            !["success", "reverted"].includes(result.status)
          )
            broken();
          const decoded = decodeFunctionData({ abi: escrowAbi, data: tx.input });
          if (
            !["removeFunds", "withdrawDeposit"].includes(decoded.functionName) ||
            !decoded.args ||
            BigInt(String(decoded.args[0])) !== BigInt(mapping.depositId)
          )
            broken();
        } catch {
          checkPeerAbort(options.signal);
          return { state: "pending" as const };
        }
      }
      try {
        const { tx, result } = await receipt(mapping.creationTxHash, options.wallet);
        if (!tx.to || !same(tx.to, escrow) || tx.value !== 0n || result.status !== "success")
          return { state: "pending" as const };
        const call = decodeFunctionData({ abi: escrowAbi, data: tx.input });
        if (call.functionName !== "createDeposit") broken();
        const creation = creationId(result.logs, options.wallet);
        if (mapping.depositId !== null && mapping.depositId !== creation.depositId) broken();
        const currency = createdCurrency(call.args?.[0]);
        return { state: "confirmed" as const, ...creation, ...(currency ? { currency } : {}) };
      } catch {
        checkPeerAbort(options.signal);
        return { state: "pending" as const };
      }
    },
  };
  return {
    reads: {
      readiness: (intent: RampIntent, rail: string, signal?: AbortSignal) =>
        scoped(signal, (s) => s.reads.readiness(intent, rail)),
      allowance: (owner: string, amount: string, signal?: AbortSignal) =>
        scoped(signal, (s) => s.reads.allowance(owner, amount)),
      reconcile: (
        hash: string,
        action: Parameters<PeerMakerIO["reconcile"]>[1],
        owner: string,
        expected: MakerPreparedTransaction,
        signal?: AbortSignal,
      ) => scoped(signal, (s) => s.reads.reconcile(hash, action, owner, expected)),
      deposit: (id: string, owner: string, signal?: AbortSignal) =>
        scoped(signal, (s) => s.reads.deposit(id, owner)),
    },
    createdDeposit: (hash: Hex, signal?: AbortSignal) =>
      scoped(signal, (s) => s.createdDeposit(hash)),
    executionTerms: (intent: RampIntent, rail: string, signal?: AbortSignal) =>
      scoped(signal, (s) => s.executionTerms(intent, rail)),
    makerEvidence: (
      intent: RampIntent,
      rail: string,
      signal?: AbortSignal,
    ): ReturnType<typeof result.makerEvidence> =>
      scoped(signal, (s) => s.makerEvidence(intent, rail)),
    rebuild: (
      mapping: ProtectedMakerMapping,
      hash?: string,
      signal?: AbortSignal,
    ): ReturnType<NonNullable<PeerMakerIO["rebuild"]>> =>
      scoped(signal, (s) => s.rebuild(mapping, hash)),
  };
}
