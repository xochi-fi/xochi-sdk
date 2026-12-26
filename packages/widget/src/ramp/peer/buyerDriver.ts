import { PEER_ENVIRONMENT } from "../../config.js";
import type { RampIntent, RampPreview } from "@xochi/client";
import {
  apiRequestIdentityAttestation,
  resolveFiatCurrencyBytes32,
  Zkp2pClient,
  DISPUTE_PROTECTION_POLICY_V2_ABI,
  getContracts,
  parseDeferredPayoutFromLogs,
  type PreparedTransaction,
} from "@zkp2p/sdk";
import {
  erc20Abi,
  formatUnits,
  parseEventLogs,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { z } from "zod";
import { boundedPeerRead, peerConfiguration } from "./discovery.js";
import { peerAttestationOrigin } from "./environment.js";
import { digest, normalizePeerQuotes } from "./normalization.js";
import type { PeerDiscoveryOptions } from "./types.js";
import type { PeerBuyerDriver, PeerResumeBinding, PeerResumeResult } from "./onramp.js";
import { handleForPayee } from "./payeeHash.js";
import {
  PeerContractWallet,
  peerIdentityAction,
  PeerIdentityRequired,
  PeerPresubmitFailure,
  type PeerIdentityCapture,
} from "./onramp.js";
import * as walletAuth from "./walletAuth.js";
import { isUserRejection } from "../../lib/signFailure.js";
import type { PeerCheckoutStage } from "./onramp.js";

const buyerEvents = [
  {
    type: "event",
    name: "IntentSignaled",
    inputs: [
      { name: "intentHash", type: "bytes32", indexed: true },
      { name: "escrow", type: "address", indexed: true },
      { name: "depositId", type: "uint256", indexed: true },
      { name: "paymentMethod", type: "bytes32", indexed: false },
      { name: "owner", type: "address", indexed: false },
      { name: "to", type: "address", indexed: false },
      { name: "amount", type: "uint256", indexed: false },
      { name: "fiatCurrency", type: "bytes32", indexed: false },
      { name: "conversionRate", type: "uint256", indexed: false },
      { name: "timestamp", type: "uint256", indexed: false },
      { name: "groupId", type: "bytes32", indexed: false },
      { name: "arbitrator", type: "address", indexed: false },
    ],
  },
  {
    type: "event",
    name: "IntentFulfilled",
    inputs: [
      { name: "intentHash", type: "bytes32", indexed: true },
      { name: "fundsTransferredTo", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "releasedBy", type: "address", indexed: false },
    ],
  },
] as const;
const uint = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .max(78);
const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const executionQuote = z.object({
  conversionRate: uint,
  signalIntentAmount: uint,
  intent: z.object({
    depositId: z.union([uint, z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)]),
    escrowAddress: address,
    payeeDetails: hex32,
    toAddress: address,
    processorName: z.string(),
    fiatCurrencyCode: z.string(),
  }),
});
const urls = {
  production: "https://api.zkp2p.xyz",
  preproduction: "https://api-preprod.zkp2p.xyz",
  staging: "https://api-staging.zkp2p.xyz",
};
// Provider-private correlation only: no intent/deposit/payee identifier or
// transaction handle is stored. Old purchases without this evidence fail closed.
const resumeCheckpoint = z.object({
  terms: hex32,
  payee: hex32,
  payAtomic: uint,
  receiveAtomic: uint,
  after: z.number().int().nonnegative().safe(),
  before: z.number().int().nonnegative().safe(),
});
const submissionWindowMs = 120_000;
const resumeKeyPrefix = "xochi:peer-buyer-binding:v1:";
const resumeKey = (id: string) => `${resumeKeyPrefix}${id}`;
const inWindow = (timestamp: string, window: { after: number; before: number }) =>
  Number(timestamp) >= Math.floor(window.after / 1000) &&
  Number(timestamp) <= Math.floor(window.before / 1000);
/**
 * A cancel this browser started for an intent, written before the wallet can
 * broadcast it. Keyed by a digest, not the intent hash. While it exists, no page
 * (a reload included) reveals that intent's payee again.
 */
const cancelKey = (hash: string) =>
  `xochi:peer-buyer-cancel:v1:${digest(["cancel", hash.toLowerCase()])}`;
function termsDigest(facts: {
  owner: string;
  to: string;
  escrow: string;
  depositId: bigint;
  amount: bigint;
  conversionRate: bigint;
  paymentMethod: string;
  fiatCurrency: string;
}): string {
  return digest([
    facts.owner.toLowerCase(),
    facts.to.toLowerCase(),
    facts.escrow.toLowerCase(),
    facts.depositId.toString(),
    facts.amount.toString(),
    facts.conversionRate.toString(),
    facts.paymentMethod.toLowerCase(),
    facts.fiatCurrency.toLowerCase(),
  ]);
}
interface Binding {
  intent: Pick<RampIntent, "recipient" | "fiat">;
  depositId: bigint;
  amount: bigint;
  expectedNetAmount: bigint;
  conversionRate: bigint;
  paymentMethod: string;
  payeeDetails: string;
  signalBlock: bigint;
  fulfillHash?: Hex;
  held?: { vault: Address; amount: bigint; block: bigint };
}
/** A receipt must contain the exact reviewed USDC amount paid to this recipient. */
export function peerRecipientTransfer(
  logs: Parameters<typeof parseEventLogs>[0]["logs"],
  token: string,
  recipient: string,
  amount: bigint,
  from?: string,
): boolean {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs }).some(
    (log) =>
      same(log.address, token) &&
      same(log.args.to, recipient) &&
      log.args.value === amount &&
      (!from || same(log.args.from, from)),
  );
}

interface PeerIndexedBuyerIntent {
  owner: string;
  toAddress: string;
  orchestratorAddress: string;
  paymentMethodHash?: string | null;
  fiatCurrency: string;
  signalTimestamp: string;
  amount: string;
  conversionRate: string;
  depositId: string;
  intentHash: string;
  signalTxHash: string;
  fulfillTxHash?: string | null;
  status: string;
}

type PeerChainBuyerIntent = Parameters<typeof termsDigest>[0] & {
  payeeId: Hex;
  timestamp: bigint;
};

const PRECISE_UNIT = 10n ** 18n;
/** How long one status read waits for a fulfillment sent from outside this page. */
const OUTSIDE_RECEIPT_WAIT_MS = 20_000;
/** Pauses between indexer checks for a fresh intent before its payee read is signed. */
const PAYEE_INDEX_WAIT_MS = [1_500, 3_000, 6_000];
/** The wallet prompt for the payee read, after which "Check status" takes over. */
const PAYEE_TIMEOUT_MS = 90_000;
/** An unanswered payee read "Check status" replaces (a dropped wallet session). */
const PAYEE_SUPERSEDE_MS = 180_000;
const feeEntry = z.object({ recipient: address, fee: uint });

/**
 * The payee handle in Peer's `GET /v2/makers/intent/:intentHash` answer. The
 * shape is not documented: the handle is read from `responseObject.offchainId`,
 * as Peer's other maker reads return it, and refused when Peer names a different
 * payee hash or rail than the intent recorded on-chain.
 */
export function intentPayee(
  json: unknown,
  expected: { payeeId: string; rail: string },
): string | undefined {
  const row = (json as { responseObject?: unknown } | undefined)?.responseObject;
  const refuse = (reason: "shape" | "payee_mismatch" | "rail_mismatch") => {
    // Key names only, never values: the shape is undocumented, and this is how a
    // refusal in the field shows what Peer sent.
    const keys = row && typeof row === "object" && !Array.isArray(row) ? Object.keys(row) : [];
    console.warn(
      `[xochi-widget] Peer intent payee refused ${JSON.stringify({ reason, keys: keys.slice(0, 20) })}`,
    );
    return undefined;
  };
  if (!row || typeof row !== "object" || Array.isArray(row)) return refuse("shape");
  const { offchainId, hashedOnchainId, processorName } = row as Record<string, unknown>;
  if (
    hashedOnchainId !== undefined &&
    (typeof hashedOnchainId !== "string" ||
      hashedOnchainId.toLowerCase() !== expected.payeeId.toLowerCase())
  )
    return refuse("payee_mismatch");
  if (processorName !== undefined && processorName !== expected.rail)
    return refuse("rail_mismatch");
  if (typeof offchainId !== "string" || !offchainId || offchainId.length > 512)
    return refuse("shape");
  return offchainId;
}

/** A signed-intent value Peer returned that the reviewed quote does not carry. */
type SignedIntentMismatch =
  | "signature_fields"
  | "fee_list"
  | "amount"
  | "conversion_rate"
  | "deposit"
  | "recipient"
  | "fee_entry"
  | "delivered"
  | "transaction";

/** A `/v3/sign` signature field that was missing or malformed. */
type SignatureField = "signedIntent" | "signatureExpiration" | "payerCommitment" | "offchainId";

/**
 * Refuse a signed intent before the wallet transaction. Logged as one plain
 * string (a collapsed console object hides it) with a bounded reason and, for
 * `signature_fields`, the field name only: never a value, address or Peer's
 * response.
 */
function signedIntentRefused(
  reason: SignedIntentMismatch,
  field?: SignatureField,
  values?: Record<string, string | number | string[]>,
): PeerPresubmitFailure {
  console.warn(
    `[xochi-widget] Peer signed intent refused ${JSON.stringify({
      reason,
      ...(field ? { field } : {}),
      ...(values ?? {}),
    })}`,
  );
  return new PeerPresubmitFailure("quote_changed");
}

const evenHex = /^0x(?:[0-9a-fA-F]{2})*$/;

/**
 * The signature fields of a `/v3/sign` response, as the SDK's `apiSignIntentV3`
 * reads them: the curator signature, its expiration (in `intentData`, else top
 * level; Peer may send a JSON number) and the OrchestratorV4 `payerCommitment`
 * (`0x` when none). `offchainId` is optional: Peer reveals a payee only to the
 * intent's owner once the intent exists (docs.peer.xyz/developer/server-side-integration),
 * so a response without it is read after the signal instead.
 */
export function signedIntentFields(response: walletAuth.PeerSignedIntent): {
  signature: Hex;
  expiration: string;
  payerCommitment: Hex;
  offchainId?: string;
} {
  if (
    typeof response.signedIntent !== "string" ||
    !/^0x(?:[0-9a-fA-F]{2})+$/.test(response.signedIntent)
  )
    throw signedIntentRefused("signature_fields", "signedIntent");
  const raw = response.intentData?.signatureExpiration ?? response.signatureExpiration;
  const expiration = typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : raw;
  if (typeof expiration !== "string" || !/^[1-9][0-9]{0,19}$/.test(expiration))
    throw signedIntentRefused("signature_fields", "signatureExpiration");
  const payerCommitment = response.intentData?.payerCommitment;
  if (typeof payerCommitment !== "string" || !evenHex.test(payerCommitment))
    throw signedIntentRefused("signature_fields", "payerCommitment");
  const { offchainId } = response;
  if (offchainId === undefined || offchainId === null || offchainId === "")
    return {
      signature: response.signedIntent,
      expiration,
      payerCommitment: payerCommitment as Hex,
    };
  if (typeof offchainId !== "string" || offchainId.length > 512)
    throw signedIntentRefused("signature_fields", "offchainId");
  return {
    signature: response.signedIntent,
    expiration,
    payerCommitment: payerCommitment as Hex,
    offchainId,
  };
}

/**
 * A signed unsigned integer equal to the quoted one. Peer may send a JSON number,
 * trusted only while it is a safe integer (a larger one was already rounded by
 * `JSON.parse`); any other spelling never matches.
 */
function sameUint(a: string | number, b: string): boolean {
  if (typeof a === "number" ? !Number.isSafeInteger(a) || a < 0 : !uint.safeParse(a).success)
    return false;
  return BigInt(a) === BigInt(b);
}

/**
 * Peer's signed `referralFees` are its service fee (split with any referrer), each
 * an 18-decimal fraction of the signaled amount, and `signalIntent` must carry them
 * exactly as signed (docs.peer.xyz/developer/server-side-integration). The signed
 * list is `intentData.referralFees`; the top-level `referralFees` is read only when
 * `intentData` has none, as Peer's SDK does (a list the request sends is checked
 * but never signed, so the two may differ). They are accepted only when
 * the USDC they leave the buyer is at least the reviewed receive amount: a larger
 * fee, a third party's included, leaves less and is refused before the wallet
 * transaction; a smaller one (or per-entry rounding up) leaves more and is the
 * buyer's gain. An empty list where the quote charged a fee is refused. The
 * intent values Peer signed must match the quote.
 */
export function signedReferralFees(
  response: walletAuth.PeerSignedIntent,
  quoted: { amount: string; conversionRate: string; depositId: string; recipient: string },
  receive: bigint,
): { recipient: Address; fee: bigint }[] {
  const data = response.intentData ?? {};
  const signed = z
    .array(feeEntry)
    .max(4)
    .safeParse(data.referralFees ?? response.referralFees ?? []);
  if (!signed.success) throw signedIntentRefused("fee_list");
  if (data.amount !== undefined && !sameUint(data.amount, quoted.amount))
    throw signedIntentRefused("amount");
  if (data.conversionRate !== undefined && !sameUint(data.conversionRate, quoted.conversionRate))
    throw signedIntentRefused("conversion_rate");
  if (data.depositId !== undefined && !sameUint(data.depositId, quoted.depositId))
    throw signedIntentRefused("deposit");
  if (
    data.recipientAddress !== undefined &&
    String(data.recipientAddress).toLowerCase() !== quoted.recipient.toLowerCase()
  )
    throw signedIntentRefused("recipient");
  const amount = BigInt(quoted.amount);
  let delivered = amount;
  const fees = signed.data.map(({ recipient, fee }) => {
    const value = BigInt(fee);
    if (value === 0n || value >= PRECISE_UNIT || /^0x0{40}$/i.test(recipient))
      throw signedIntentRefused("fee_entry");
    delivered -= (amount * value) / PRECISE_UNIT;
    return { recipient: recipient as Address, fee: value };
  });
  // Amounts and fee fractions only (public, no address): enough to see what Peer
  // signed against what the buyer reviewed.
  const values = {
    amount: amount.toString(),
    receive: receive.toString(),
    delivered: delivered.toString(),
    fees: fees.map(({ fee }) => fee.toString()),
  };
  // The quote charged a fee (it leaves less than the signal amount) but Peer signed
  // none: more likely a changed response than a waived fee, and Peer's gating
  // signature would not cover an empty list. Refused before any wallet prompt.
  if (fees.length === 0 && receive < amount)
    throw signedIntentRefused("fee_list", undefined, values);
  // Never less than the reviewed USDC. More is the buyer's gain (Peer signed a
  // smaller fee, or rounded up), never a reason to refuse.
  if (delivered < receive) throw signedIntentRefused("delivered", undefined, values);
  if (delivered > receive)
    console.warn(
      `[xochi-widget] Peer signed fees leave more than quoted ${JSON.stringify(values)}`,
    );
  return fees;
}

/**
 * A failed Peer `/v3/sign` request as a bounded presubmit code: the user's own
 * no, an unanswered request, or Peer's refusal. Logged with Peer's HTTP status
 * and `errorCode` only (never its message, the request or an address).
 */
function signFailure(error: unknown): PeerPresubmitFailure {
  if (isUserRejection(error)) return new PeerPresubmitFailure("approval_rejected");
  const timeout =
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError" || error instanceof TypeError);
  console.warn(
    "[xochi-widget] Peer /v3/sign failed",
    error instanceof walletAuth.PeerApiError
      ? { status: error.status, code: error.code ?? null }
      : { kind: timeout ? "timeout" : error instanceof Error ? error.name : "unknown" },
  );
  return new PeerPresubmitFailure(timeout ? "provider_timeout" : "provider_declined");
}

/** SDK wallet writes are prepared separately, then submitted through the connected wallet. */
export function createPeerBuyerDriver(
  options: PeerDiscoveryOptions & {
    wallet: WalletClient;
    publicClient: PublicClient;
    /** Protected correlation storage; never part of public summaries or events. */
    resumeStorage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> &
      Partial<Pick<Storage, "length" | "key">>;
    /** Trusted read ports for deterministic recovery tests. */
    /** Pauses between indexer checks before the payee read is signed. */
    payeeIndexWaitMs?: readonly number[];
    /** How long a just-signaled checkout waits on the payee read before "Check status". */
    payeeTimeoutMs?: number;
    /** How long a payee read may go unanswered before "Check status" starts a new one. */
    payeeSupersedeMs?: number;
    resumeReads?: {
      ownerIntents(): Promise<PeerIndexedBuyerIntent[]>;
      intent(hash: Hex): Promise<PeerChainBuyerIntent>;
      /** Absent: the signed Peer read runs (deterministic tests stub `fetch`). */
      payee?(intentHash: string): Promise<unknown>;
    };
  },
): PeerBuyerDriver {
  const config = peerConfiguration(options);
  const environment = options.environment ?? PEER_ENVIRONMENT;
  const escrowAbi = getContracts(8453, environment).abis.escrowV2;
  const orchestratorAbi = getContracts(8453, environment).abis.orchestratorV4;
  if (!escrowAbi) throw new Error("capabilities_unavailable");
  const account = options.wallet.account;
  if (!account || options.publicClient.chain?.id !== 8453) throw new Error("invalid_request");
  const sdk = new Zkp2pClient({
    walletClient: options.wallet,
    chainId: 8453,
    runtimeEnv: environment,
    baseApiUrl: urls[environment],
  });
  const bindings = new Map<string, Binding>();
  /** Owned intents (resumed, or signaled without a payee) whose handle is not read yet. */
  const resumePayees = new Map<
    string,
    {
      payeeId: string;
      rail: string;
      /** The on-chain payee is not yet confirmed to be the quote's. */
      verify?: boolean;
      /** A handle `/v3/sign` did carry, shown once the payee is confirmed. */
      known?: string;
    }
  >();
  /** One payee read per intent: in flight (since `startedAt`), or the handle it returned. */
  const payeeReads = new Map<
    string,
    { read: Promise<string | undefined>; startedAt: number; settled: boolean }
  >();
  /** The intent as the chain holds it (`resumeReads` in deterministic tests). */
  function liveIntent(hash: Hex): Promise<{ payeeId?: string; owner?: string }> {
    return options.resumeReads
      ? options.resumeReads.intent(hash)
      : sdk.getIntent(hash).then((row) => row.intent);
  }
  /**
   * Curator reveals a payee only once it has seen the intent, and a refused read
   * spends its signature (Peer accepts each signature once). Wait, without signing,
   * until Peer's indexer lists the just-signaled intent, then sign once whatever
   * happened: a refusal leaves the payee for "Check status".
   */
  async function awaitIndexed(hash: string): Promise<void> {
    for (const delay of [0, ...(options.payeeIndexWaitMs ?? PAYEE_INDEX_WAIT_MS)]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const rows = await (
        options.resumeReads?.ownerIntents() ?? sdk.indexer.getOwnerIntents(account!.address)
      ).catch((error: unknown) => {
        console.warn(
          `[xochi-widget] Peer indexer read failed ${JSON.stringify({
            kind: error instanceof Error ? error.name : "unknown",
          })}`,
        );
        return [];
      });
      if (rows.some((row) => same(row.intentHash, hash))) return;
    }
  }
  function cancelStarted(hash: string): boolean {
    try {
      return storage().getItem(cancelKey(hash)) !== null;
    } catch {
      // Unreadable storage: a cancel may be in flight, so reveal nothing.
      return true;
    }
  }
  /**
   * How an intent this page never fulfilled stands on-chain: still open, or
   * closed by another page (fulfilled in Peer's own app) or pruned (expired or
   * cancelled there). A closed intent reads with a zero owner; Peer's indexer
   * says how it closed, and a fulfillment is then held to the same receipt
   * checks as the widget's own. A failed read stays undecided (`unknown`); a
   * closed intent the indexer has not labelled yet is `settling`.
   */
  async function closedElsewhere(
    hash: string,
  ): Promise<"open" | "pruned" | "settling" | "unknown" | Hex> {
    let owner: string | undefined;
    try {
      owner = (await orchestratorIntent(hash as Hex)).owner;
    } catch (error) {
      console.warn(
        `[xochi-widget] Peer intent read failed ${JSON.stringify({
          kind: error instanceof Error ? error.name : "unknown",
        })}`,
      );
      return "unknown";
    }
    if (owner && !/^0x0{40}$/i.test(owner)) return "open";
    const rows = await (
      options.resumeReads?.ownerIntents() ?? sdk.indexer.getOwnerIntents(account!.address)
    ).catch((error: unknown) => {
      console.warn(
        `[xochi-widget] Peer indexer read failed ${JSON.stringify({
          kind: error instanceof Error ? error.name : "unknown",
        })}`,
      );
      return undefined;
    });
    const row = rows?.find((r) => same(r.intentHash, hash));
    if (row?.status === "PRUNED") return "pruned";
    if (
      row?.status === "FULFILLED" &&
      row.fulfillTxHash &&
      hex32.safeParse(row.fulfillTxHash).success
    )
      return row.fulfillTxHash as Hex;
    // Closed on-chain; how is not known yet (the indexer lags).
    return "settling";
  }
  /**
   * The handle to show for a payee: Peer's, in the form that hashes to the
   * intent's on-chain payee (so the buyer pays the account Peer will check). One
   * no form of which is that payee is shown as Peer gave it, and logged.
   */
  function payeeShown(handle: string, payeeHash: string): string {
    const verified = handleForPayee(handle, payeeHash);
    if (verified !== undefined) return verified;
    console.warn("[xochi-widget] Peer payee handle does not hash to the intent's payee");
    return handle;
  }
  async function readPayee(hash: string): Promise<string | undefined> {
    const lookup = resumePayees.get(hash);
    if (!lookup) return undefined;
    if (cancelStarted(hash)) {
      console.warn("[xochi-widget] Peer payee withheld: a cancel was started");
      return undefined;
    }
    if (lookup.verify) {
      // The intent read failed at signal time: its recorded payee must still be the
      // quote's before anything is shown.
      const live = await liveIntent(hash as Hex);
      if (
        !live.payeeId ||
        !hex32.safeParse(live.payeeId).success ||
        !same(live.payeeId, lookup.payeeId)
      ) {
        resumePayees.delete(hash);
        console.warn("[xochi-widget] Peer intent payee differs from the quote");
        return undefined;
      }
      lookup.verify = false;
    }
    let offchainId: unknown = lookup.known;
    if (offchainId === undefined) {
      if (options.resumeReads?.payee)
        offchainId = intentPayee(await options.resumeReads.payee(hash.toLowerCase()), lookup);
      else {
        const signer = walletSigner();
        if (!signer || !(await walletIsAccount())) return undefined;
        if (await isContractWallet().catch(() => true)) throw new PeerContractWallet();
        // Curator reveals a payee only to the wallet that owns the intent, keyed by
        // the intent (docs.peer.xyz server-side integration, step 5). The maker
        // route `/v2/makers/{rail}/{payeeHash}` needs a Peer API key: it answers
        // wallet auth with 401 maker_details_require_authentication.
        offchainId = intentPayee(
          await walletAuth.peerWalletFetch({
            ...signer,
            method: "GET",
            target: `/v2/makers/intent/${hash.toLowerCase()}`,
          }),
          lookup,
        );
      }
    }
    if (typeof offchainId !== "string" || !offchainId || offchainId.length > 512) return undefined;
    // A cancel may have started while this read awaited: show nothing.
    if (cancelStarted(hash)) return undefined;
    resumePayees.delete(hash);
    return payeeShown(offchainId, lookup.payeeId);
  }
  /**
   * The payee handle of an intent this wallet owns. One read per intent at a time:
   * a caller while it is in flight (the buyer's "Check status" after a timed-out
   * prompt) awaits the same read, and a read handle is kept, so no second wallet
   * prompt is asked for it. Only a read left unanswered for `PAYEE_SUPERSEDE_MS` (a
   * wallet that dropped the prompt) is superseded by a new one. `undefined` when unavailable.
   */
  function revealPayee(hash: string): Promise<string | undefined> {
    if (cancelStarted(hash)) return Promise.resolve(undefined);
    const current = payeeReads.get(hash);
    const stale =
      current &&
      !current.settled &&
      Date.now() - current.startedAt > (options.payeeSupersedeMs ?? PAYEE_SUPERSEDE_MS);
    if (current && !stale) return current.read;
    const entry = {
      read: Promise.resolve<string | undefined>(undefined),
      startedAt: Date.now(),
      settled: false,
    };
    const drop = () => {
      if (payeeReads.get(hash) === entry) payeeReads.delete(hash);
    };
    entry.read = readPayee(hash).then(
      (value) => {
        entry.settled = true;
        if (value === undefined) drop();
        return value;
      },
      (error: unknown) => {
        entry.settled = true;
        drop();
        throw error;
      },
    );
    payeeReads.set(hash, entry);
    return entry.read;
  }
  /**
   * Right after this wallet's own signal: the payee read, bounded so an
   * unanswered wallet prompt cannot hold the checkout. The read goes on; the
   * buyer's "Check status" (`revealPayee`) gets its answer with no new prompt.
   */
  async function revealSignaledPayee(hash: string): Promise<string | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = revealPayee(hash).catch((error: unknown) => {
      console.warn(
        `[xochi-widget] Peer payee read failed ${JSON.stringify(
          error instanceof walletAuth.PeerApiError
            ? { status: error.status, code: error.code ?? null }
            : { kind: error instanceof Error ? error.name : "unknown" },
        )}`,
      );
      return undefined;
    });
    try {
      return await Promise.race([
        read,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            console.warn('[xochi-widget] Peer payee read failed {"kind":"timeout"}');
            resolve(undefined);
          }, options.payeeTimeoutMs ?? PAYEE_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  function readCheckpoint(key: string): z.infer<typeof resumeCheckpoint> {
    return resumeCheckpoint.parse(JSON.parse(storage().getItem(key) ?? "null"));
  }
  /**
   * Submission windows of this browser's other purchases with the same terms.
   * `undefined` when the storage cannot be listed; throws on an unreadable one.
   */
  function repeatWindows(operationId: string, terms: string) {
    const store = storage();
    if (store.length === undefined || !store.key) return undefined;
    const windows: z.infer<typeof resumeCheckpoint>[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(resumeKeyPrefix) || key === resumeKey(operationId)) continue;
      const other = readCheckpoint(key);
      if (other.terms === terms) windows.push(other);
    }
    return windows;
  }
  /**
   * Re-find a signaled intent from the local resume checkpoint: indexer and chain
   * reads by the public owner address. The intent hash is re-derived here and
   * never persisted by the widget.
   */
  async function resumeFromCheckpoint(
    lookup: PeerResumeBinding,
  ): Promise<PeerResumeResult | undefined> {
    if (!lookup.operationId) return undefined;
    let checkpoint: z.infer<typeof resumeCheckpoint>;
    try {
      checkpoint = readCheckpoint(resumeKey(lookup.operationId));
    } catch {
      return undefined;
    }
    if (
      checkpoint.payAtomic !== lookup.payAtomic ||
      checkpoint.receiveAtomic !== lookup.receiveAtomic ||
      !Number.isSafeInteger(lookup.approvedAfter) ||
      checkpoint.after < lookup.approvedAfter ||
      checkpoint.before < checkpoint.after ||
      checkpoint.before - checkpoint.after > submissionWindowMs
    )
      return undefined;
    const rail = config.rails[lookup.rail];
    if (!rail) return undefined;
    const currency = resolveFiatCurrencyBytes32(lookup.currency);
    let rows = (
      await (options.resumeReads?.ownerIntents() ?? sdk.indexer.getOwnerIntents(account!.address))
    ).filter(
      (row) =>
        same(row.owner, account!.address) &&
        same(row.toAddress, lookup.wallet) &&
        same(row.orchestratorAddress, config.orchestrator) &&
        !!row.paymentMethodHash &&
        same(row.paymentMethodHash, rail.paymentMethodHash) &&
        same(row.fiatCurrency, currency) &&
        uint.safeParse(row.signalTimestamp).success &&
        inWindow(row.signalTimestamp, checkpoint) &&
        uint.safeParse(row.amount).success &&
        uint.safeParse(row.conversionRate).success &&
        uint.safeParse(row.depositId).success &&
        termsDigest({
          owner: row.owner,
          to: row.toAddress,
          escrow: config.escrow,
          depositId: BigInt(row.depositId),
          amount: BigInt(row.amount),
          conversionRate: BigInt(row.conversionRate),
          paymentMethod: row.paymentMethodHash,
          fiatCurrency: row.fiatCurrency,
        }) === checkpoint.terms,
    );
    // An identical repeat buy can signal inside this window too. A row is this
    // purchase's only when no other same-terms checkpoint's window covers it.
    // Ambiguity is never resolved by guessing: two candidates stay in doubt.
    if (rows.length > 1) {
      const repeats = repeatWindows(lookup.operationId, checkpoint.terms);
      if (!repeats) return undefined;
      rows = rows.filter((row) => !repeats.some((other) => inWindow(row.signalTimestamp, other)));
    }
    if (rows.length !== 1) return undefined;
    const row = rows[0];
    const hash = row.intentHash as Hex;
    if (!hex32.safeParse(hash).success || !hex32.safeParse(row.signalTxHash).success)
      return undefined;
    // Terminal indexer statuses are subject to the same receipt identity and
    // original economic binding as active intents. The orchestrator's event is the
    // proof, not the transaction's from/to: a smart account's go through a relayer.
    const receipt = await confirmed(row.signalTxHash as Hex);
    const event = parseEventLogs({
      abi: buyerEvents,
      eventName: "IntentSignaled",
      logs: receipt.logs,
    }).find((log) => same(log.address, config.orchestrator) && same(log.args.intentHash, hash));
    if (
      !event ||
      termsDigest(event.args) !== checkpoint.terms ||
      event.args.timestamp.toString() !== row.signalTimestamp
    )
      return undefined;
    if (row.status === "PRUNED") return { kind: "expired" };
    if (row.status === "FULFILLED") {
      if (!row.fulfillTxHash || !/^0x[0-9a-fA-F]{64}$/.test(row.fulfillTxHash)) return undefined;
      bindings.set(hash, {
        intent: {
          recipient: lookup.wallet,
          fiat: { kind: "fiat", currency: lookup.currency, decimals: 6 },
        },
        depositId: BigInt(row.depositId),
        amount: BigInt(row.amount),
        expectedNetAmount: BigInt(lookup.receiveAtomic),
        conversionRate: BigInt(row.conversionRate),
        paymentMethod: rail.paymentMethodHash,
        payeeDetails: "",
        signalBlock: receipt.blockNumber,
        fulfillHash: row.fulfillTxHash as Hex,
      });
      return { kind: "fulfilled", intentHash: hash };
    }
    if (row.status !== "SIGNALED") return undefined;
    const live = options.resumeReads
      ? await options.resumeReads.intent(hash)
      : (await sdk.getIntent(hash)).intent;
    if (
      !live.payeeId ||
      !hex32.safeParse(live.payeeId).success ||
      termsDigest(live) !== checkpoint.terms ||
      digest([checkpoint.terms, live.payeeId.toLowerCase()]) !== checkpoint.payee ||
      live.timestamp !== event.args.timestamp
    )
      return undefined;
    const period = await options.publicClient.readContract({
      address: config.escrow as Address,
      abi: escrowAbi!,
      functionName: "intentExpirationPeriod",
      blockNumber: receipt.blockNumber,
    });
    bindings.set(hash, {
      intent: {
        recipient: lookup.wallet,
        fiat: { kind: "fiat", currency: lookup.currency, decimals: 6 },
      },
      depositId: live.depositId,
      amount: live.amount,
      expectedNetAmount: BigInt(lookup.receiveAtomic),
      conversionRate: live.conversionRate,
      paymentMethod: live.paymentMethod,
      payeeDetails: live.payeeId,
      signalBlock: receipt.blockNumber,
    });
    // The payee handle is not read here: resume runs on load and never prompts.
    // `revealPayee` reads it, one wallet signature, when the buyer asks.
    resumePayees.set(hash, { payeeId: live.payeeId, rail: lookup.rail });
    const result: PeerResumeResult = {
      kind: "active",
      intentHash: hash,
      signaledAt: Number(live.timestamp) * 1000,
      expiresAt: Number(live.timestamp + BigInt(period as bigint)) * 1000,
    };
    return result;
  }
  /**
   * The intent as this deployment's orchestrator holds it: a single direct read,
   * so a network error throws instead of reading as some other source's revert.
   * A closed intent (cancelled, pruned or fulfilled) reads with a zero owner.
   */
  async function orchestratorIntent(
    hash: Hex,
  ): Promise<Partial<PeerChainBuyerIntent> & { owner?: string }> {
    if (options.resumeReads) return options.resumeReads.intent(hash);
    if (!orchestratorAbi) throw new Error("capabilities_unavailable");
    return (await options.publicClient.readContract({
      address: config.orchestrator as Address,
      abi: orchestratorAbi,
      functionName: "getIntent",
      args: [hash],
    })) as Partial<PeerChainBuyerIntent> & { owner?: string };
  }
  /**
   * Re-find the intent from the public signal transaction the summary kept, when
   * the local checkpoint cannot. The receipt must hold exactly one `IntentSignaled`
   * of this wallet's on this orchestrator, escrow, rail and currency, for at least
   * the reviewed USDC and, when a checkpoint is readable, with its exact `terms`.
   *
   * Over only on a positive close: the orchestrator no longer holds the intent AND
   * Peer's indexer says how (`PRUNED`: cancelled or expired; `FULFILLED`: paid
   * out, verified by `status()`). Anything else (`MANUALLY_RELEASED`, a lagging or
   * failing indexer, a failed read) stays unknown. An open intent resumes as
   * active only when no checkpoint exists: a checkpoint that was read and rejected
   * (another payee or other terms) is never overridden here.
   */
  async function resumeFromSignal(
    lookup: PeerResumeBinding,
    allowActive: boolean,
    terms?: string,
  ): Promise<PeerResumeResult | undefined> {
    try {
      const rail = config.rails[lookup.rail];
      if (!rail || !hex32.safeParse(lookup.signalTx).success) return undefined;
      const receipt = await confirmed(lookup.signalTx as Hex);
      const events = parseEventLogs({
        abi: buyerEvents,
        eventName: "IntentSignaled",
        logs: receipt.logs,
      }).filter(
        (log) =>
          same(log.address, config.orchestrator) &&
          same(log.args.owner, account!.address) &&
          same(log.args.to, lookup.wallet) &&
          same(log.args.escrow, config.escrow) &&
          same(log.args.paymentMethod, rail.paymentMethodHash) &&
          same(log.args.fiatCurrency, resolveFiatCurrencyBytes32(lookup.currency)) &&
          log.args.amount >= BigInt(lookup.receiveAtomic) &&
          (!terms || termsDigest(log.args) === terms),
      );
      if (events.length !== 1) return undefined;
      const event = events[0]!;
      const hash = event.args.intentHash;
      const live = await orchestratorIntent(hash);
      if (!live.owner || /^0x0{40}$/i.test(live.owner)) {
        const rows = await (
          options.resumeReads?.ownerIntents() ?? sdk.indexer.getOwnerIntents(account!.address)
        ).catch((error: unknown) => {
          console.warn(
            `[xochi-widget] Peer indexer read failed ${JSON.stringify({
              kind: error instanceof Error ? error.name : "unknown",
            })}`,
          );
          return undefined;
        });
        const row = rows?.find((r) => same(r.intentHash, hash)) as
          | PeerIndexedBuyerIntent
          | undefined;
        if (row?.status === "PRUNED") return { kind: "expired" };
        if (
          row?.status === "FULFILLED" &&
          row.fulfillTxHash &&
          hex32.safeParse(row.fulfillTxHash).success
        ) {
          bindings.set(hash, {
            intent: {
              recipient: lookup.wallet,
              fiat: { kind: "fiat", currency: lookup.currency, decimals: 6 },
            },
            depositId: event.args.depositId,
            amount: event.args.amount,
            expectedNetAmount: BigInt(lookup.receiveAtomic),
            conversionRate: event.args.conversionRate,
            paymentMethod: rail.paymentMethodHash,
            payeeDetails: "",
            signalBlock: receipt.blockNumber,
            fulfillHash: row.fulfillTxHash as Hex,
          });
          return { kind: "fulfilled", intentHash: hash };
        }
        return undefined;
      }
      if (
        !allowActive ||
        !same(live.owner, account!.address) ||
        !live.payeeId ||
        !hex32.safeParse(live.payeeId).success ||
        live.timestamp === undefined
      )
        return undefined;
      const period = await options.publicClient.readContract({
        address: config.escrow as Address,
        abi: escrowAbi!,
        functionName: "intentExpirationPeriod",
        blockNumber: receipt.blockNumber,
      });
      bindings.set(hash, {
        intent: {
          recipient: lookup.wallet,
          fiat: { kind: "fiat", currency: lookup.currency, decimals: 6 },
        },
        depositId: event.args.depositId,
        amount: event.args.amount,
        expectedNetAmount: BigInt(lookup.receiveAtomic),
        conversionRate: event.args.conversionRate,
        paymentMethod: rail.paymentMethodHash,
        payeeDetails: live.payeeId,
        signalBlock: receipt.blockNumber,
      });
      resumePayees.set(hash, { payeeId: live.payeeId.toLowerCase(), rail: lookup.rail });
      return {
        kind: "active",
        intentHash: hash,
        signaledAt: Number(live.timestamp) * 1000,
        expiresAt: Number(live.timestamp + BigInt(period as bigint)) * 1000,
      };
    } catch (error) {
      console.warn(
        `[xochi-widget] Peer resume by signal failed ${JSON.stringify({
          kind: error instanceof Error ? error.name : "unknown",
        })}`,
      );
      return undefined;
    }
  }
  function storage() {
    return options.resumeStorage ?? globalThis.localStorage;
  }
  async function validateWallet(prepared: PreparedTransaction): Promise<void> {
    if (
      prepared.chainId !== 8453 ||
      prepared.to.toLowerCase() !== config.orchestrator.toLowerCase() ||
      prepared.value !== 0n
    )
      throw new PeerPresubmitFailure("quote_changed");
    try {
      if (
        (await options.wallet.getChainId()) === 8453 &&
        (await options.wallet.getAddresses())[0]?.toLowerCase() === account!.address.toLowerCase()
      )
        return;
    } catch {
      // Wallet identity errors are local to validation and may contain private details.
    }
    throw new PeerPresubmitFailure("session_conflict");
  }
  function send(prepared: PreparedTransaction): Promise<Hex> {
    return options.wallet.sendTransaction({
      account: account!,
      chain: options.wallet.chain,
      to: prepared.to,
      data: prepared.data,
      value: prepared.value,
    });
  }
  /** The connected wallet is still this driver's account on Base, before any prompt. */
  async function walletIsAccount(): Promise<boolean> {
    try {
      return (
        (await options.wallet.getChainId()) === 8453 &&
        (await options.wallet.getAddresses())[0]?.toLowerCase() === account!.address.toLowerCase()
      );
    } catch {
      // Wallet identity errors may contain private details.
      return false;
    }
  }
  /**
   * Peer verifies wallet signatures for EOAs only (no ERC-1271/6492). Code at the
   * address means a contract wallet, except an EIP-7702 delegation designator
   * (0xef0100 + address), whose account still signs with its own key.
   */
  async function isContractWallet(): Promise<boolean> {
    const code = await options.publicClient.getCode({ address: account!.address });
    return !!code && code !== "0x" && !/^0xef0100[0-9a-f]{40}$/i.test(code);
  }
  /** Peer's wallet-signed API auth: one personal_sign per request, never reused. */
  function walletSigner(): walletAuth.PeerWalletSigner | undefined {
    const audience = walletAuth.peerWalletAudience(environment);
    return audience
      ? {
          baseUrl: urls[environment],
          audience,
          address: account!.address,
          signMessage: (message) => options.wallet.signMessage({ account: account!, message }),
          now: options.now,
        }
      : undefined;
  }
  async function confirmed(hash: Hex, timeout?: number) {
    const receipt = await options.publicClient.waitForTransactionReceipt({
      hash,
      confirmations: 2,
      ...(timeout === undefined ? {} : { timeout }),
    });
    if (receipt.status !== "success") throw new Error("provider_declined");
    return receipt;
  }
  function same(a: string, b: string) {
    return a.toLowerCase() === b.toLowerCase();
  }
  function paid(
    logs: Parameters<typeof parseEventLogs>[0]["logs"],
    recipient: string,
    amount: bigint,
    from?: string,
  ) {
    return peerRecipientTransfer(logs, config.settlement.asset_id, recipient, amount, from);
  }

  return {
    async enroll(rail: string, capture: PeerIdentityCapture) {
      const actionType = peerIdentityAction(rail);
      const signer = walletSigner();
      if (!actionType || !signer) throw new Error("provider_declined");
      // The attestation service signs the payment account to this wallet; no wallet prompt.
      const attested = (await apiRequestIdentityAttestation(
        {
          callerAddress: account!.address,
          encryptedSessionMaterial: capture.encryptedSessionMaterial,
          params: capture.params as never,
        },
        peerAttestationOrigin(environment),
        rail,
        actionType,
      ).catch(() => undefined)) as { responseObject?: unknown } | undefined;
      const identity = attested?.responseObject as
        | {
            platform?: unknown;
            actionType?: unknown;
            typedDataValue?: { callerAddress?: unknown };
          }
        | undefined;
      if (
        !identity ||
        identity.platform !== rail ||
        identity.actionType !== actionType ||
        typeof identity.typedDataValue?.callerAddress !== "string" ||
        !same(identity.typedDataValue.callerAddress, account!.address)
      )
        throw new Error("provider_declined");
      if (!(await walletIsAccount())) throw new Error("session_conflict");
      if (await isContractWallet().catch(() => true)) throw new PeerContractWallet();
      // Submitted unchanged, as Peer requires; the one wallet prompt of enrollment.
      await walletAuth.peerEnrollIdentity(identity, signer).catch(() => {
        throw new Error("provider_declined");
      });
    },
    async quote(intent, offer, signal) {
      if (!same(intent.recipient, account.address)) throw new Error("invalid_request");
      const now = options.now ?? Date.now;
      const selectionExpiry =
        offer.availability.state === "available" ? Date.parse(offer.availability.valid_until) : NaN;
      if (!(selectionExpiry > now())) throw new Error("quote_expired");
      const request = {
        fiatCurrency: intent.fiat.currency,
        user: account.address,
        recipient: intent.recipient,
        destinationChainId: 8453,
        destinationToken: config.settlement.asset_id,
        escrowAddresses: [config.escrow],
        amount:
          intent.exact.side === "fiat"
            ? formatUnits(BigInt(intent.exact.money.atomic), intent.fiat.decimals)
            : intent.exact.money.atomic,
        isExactFiat: intent.exact.side === "fiat",
        mode: "eligible" as const,
        quotePreference: "EXCLUSIVE_BUYER_TEE" as const,
        paymentPlatforms: [offer.rail.id],
        quotesToReturn: 1,
        includeNearbyQuotes: false,
      };
      const raw = await boundedPeerRead(async (readSignal) => {
        if (options.reads) return options.reads.quote(request, readSignal);
        const { amount, isExactFiat, quotesToReturn, ...body } = request;
        const response = await fetch(
          `${urls[environment]}/v3/quote/${isExactFiat ? "exact-fiat" : "exact-token"}?quotesToReturn=${quotesToReturn}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: readSignal,
            body: JSON.stringify({
              ...body,
              [isExactFiat ? "exactFiatAmount" : "exactTokenAmount"]: amount,
            }),
          },
        );
        if (!response.ok) throw new Error("capabilities_unavailable");
        return response.json();
      }, signal);
      const readAt = now();
      if (!(selectionExpiry > readAt)) throw new Error("quote_expired");
      const normalized = normalizePeerQuotes(raw, intent, config, readAt, offer.rail.id)[0];
      if (
        !normalized ||
        normalized.offer.availability.state !== "available" ||
        normalized.offer.capability_revision !== offer.capability_revision
      )
        throw new Error("quote_changed");
      const rows = z
        .object({ responseObject: z.object({ quotes: z.array(executionQuote).length(1) }) })
        .parse(raw).responseObject.quotes;
      const q = rows[0];
      if (
        !same(q.intent.escrowAddress, config.escrow) ||
        !same(q.intent.toAddress, intent.recipient) ||
        q.intent.processorName !== offer.rail.id
      )
        throw new Error("quote_changed");
      const preview: RampPreview = {
        contract_version: "ramp/1",
        kind: "preview",
        operation_id: crypto.randomUUID(),
        quote_id: crypto.randomUUID(),
        offer_id: offer.offer_id,
        capability_revision: offer.capability_revision,
        request_digest: digest(intent),
        pay: normalized.pay,
        receive: normalized.receive,
        fees: normalized.fees,
        expires_at: normalized.offer.availability.valid_until,
        leg_order: ["peer"],
        disclosures: normalized.offer.disclosures,
      };
      const expiresAt = Date.parse(preview.expires_at);
      const callerAddress = account.address;
      function requireFreshQuote() {
        const checkedAt = now();
        if (expiresAt <= checkedAt) throw new PeerPresubmitFailure("quote_expired");
        return checkedAt;
      }
      async function prepareSignal(progress?: (stage: PeerCheckoutStage) => void) {
        const signer = walletSigner();
        if (!signer) throw new Error("provider_declined");
        if (!(await walletIsAccount())) throw new PeerPresubmitFailure("session_conflict");
        // Before Peer's prompt: a contract wallet's signature would only be refused.
        if (await isContractWallet().catch(() => true)) throw new PeerContractWallet();
        requireFreshQuote();
        progress?.("sign");
        const response = await walletAuth
          .peerSignIntentV3(
            {
              processorName: offer.rail.id,
              payeeDetails: q.intent.payeeDetails,
              depositId: String(q.intent.depositId),
              amount: q.signalIntentAmount,
              toAddress: intent.recipient as Address,
              paymentMethod: config.rails[offer.rail.id].paymentMethodHash as Hex,
              fiatCurrency: resolveFiatCurrencyBytes32(intent.fiat.currency),
              conversionRate: q.conversionRate,
              chainId: "8453",
              orchestratorAddress: config.orchestrator as Address,
              escrowAddress: config.escrow as Address,
              callerAddress,
              referralFees: [],
            },
            signer,
          )
          .catch((error: unknown) => {
            // Peer gates signing on an enrolled payment account for this wallet and rail.
            if (
              error instanceof walletAuth.PeerApiError &&
              error.status === 403 &&
              error.code === "intent_identity_required" &&
              peerIdentityAction(offer.rail.id)
            )
              throw new PeerIdentityRequired();
            throw signFailure(error);
          });
        requireFreshQuote();
        const signedFields = signedIntentFields(response);
        const referralFees = signedReferralFees(
          response,
          {
            amount: q.signalIntentAmount,
            conversionRate: q.conversionRate,
            depositId: String(q.intent.depositId),
            recipient: intent.recipient,
          },
          BigInt(preview.receive.atomic),
        );
        const tx = await sdk.signalIntent.prepare({
          gatingServiceSignature: signedFields.signature,
          signatureExpiration: signedFields.expiration,
          payerCommitment: signedFields.payerCommitment,
          depositId: BigInt(q.intent.depositId),
          amount: q.signalIntentAmount,
          toAddress: intent.recipient as Address,
          processorName: offer.rail.id,
          payeeDetails: q.intent.payeeDetails,
          fiatCurrencyCode: intent.fiat.currency,
          conversionRate: q.conversionRate,
          escrowAddress: config.escrow as Address,
          orchestratorAddress: config.orchestrator as Address,
          referralFees,
        });
        requireFreshQuote();
        await validateWallet(tx).catch((error: unknown) => {
          if (error instanceof PeerPresubmitFailure && error.code === "quote_changed")
            throw signedIntentRefused("transaction");
          throw error;
        });
        return { tx, paymentRecipient: signedFields.offchainId };
      }
      return {
        preview,
        paymentRecipient: "",
        async signal(progress) {
          let approval: Awaited<ReturnType<typeof prepareSignal>>;
          const checkpointKey = resumeKey(preview.operation_id);
          let checkpointStore: ReturnType<typeof storage> | undefined;
          let expiryTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            const remainingMs = expiresAt - requireFreshQuote();
            approval = await Promise.race([
              prepareSignal(progress),
              new Promise<never>((_, reject) => {
                expiryTimer = setTimeout(
                  () => reject(new PeerPresubmitFailure("quote_expired")),
                  remainingMs,
                );
              }),
            ]);
            const terms = termsDigest({
              owner: account.address,
              to: intent.recipient,
              escrow: config.escrow,
              depositId: BigInt(q.intent.depositId),
              amount: BigInt(q.signalIntentAmount),
              conversionRate: BigInt(q.conversionRate),
              paymentMethod: config.rails[offer.rail.id].paymentMethodHash,
              fiatCurrency: resolveFiatCurrencyBytes32(intent.fiat.currency),
            });
            const payee = digest([terms, q.intent.payeeDetails.toLowerCase()]);
            // Write the recovery binding before the wallet can broadcast.
            const after = requireFreshQuote();
            checkpointStore = storage();
            checkpointStore.setItem(
              checkpointKey,
              JSON.stringify({
                terms,
                payee,
                payAtomic: preview.pay.atomic,
                receiveAtomic: preview.receive.atomic,
                after,
                before: Math.min(after + submissionWindowMs, expiresAt),
              }),
            );
            requireFreshQuote();
          } catch (error) {
            try {
              checkpointStore?.removeItem(checkpointKey);
            } catch {
              // Storage cleanup failure cannot turn a presubmit failure into a broadcast.
            }
            requireFreshQuote();
            if (
              error instanceof PeerPresubmitFailure ||
              error instanceof PeerIdentityRequired ||
              error instanceof PeerContractWallet
            )
              throw error;
            console.warn(
              "[xochi-widget] Peer checkout could not be prepared",
              error instanceof Error ? error.name : "unknown",
            );
            throw new PeerPresubmitFailure("provider_declined");
          } finally {
            clearTimeout(expiryTimer);
          }
          progress?.("send");
          let hash: Hex;
          try {
            hash = await send(approval.tx);
          } catch (error) {
            // Only the user's own no (4001) proves nothing was broadcast.
            if (!isUserRejection(error)) throw error;
            try {
              checkpointStore?.removeItem(checkpointKey);
            } catch {
              // The binding stays; a resume finds no intent and reads it expired.
            }
            throw new PeerPresubmitFailure("approval_rejected");
          }
          progress?.("confirm", hash);
          const receipt = await confirmed(hash);
          const events = parseEventLogs({
            abi: buyerEvents,
            eventName: "IntentSignaled",
            logs: receipt.logs,
          });
          const event = events.find(
            (log) =>
              same(log.address, config.orchestrator) &&
              same(log.args.owner, account.address) &&
              same(log.args.to, intent.recipient) &&
              same(log.args.escrow, config.escrow) &&
              log.args.depositId === BigInt(q.intent.depositId) &&
              log.args.amount === BigInt(q.signalIntentAmount) &&
              log.args.conversionRate === BigInt(q.conversionRate) &&
              same(log.args.paymentMethod, config.rails[offer.rail.id].paymentMethodHash) &&
              same(log.args.fiatCurrency, resolveFiatCurrencyBytes32(intent.fiat.currency)),
          );
          if (!event) throw new Error("peer_in_doubt");
          const intentExpiry = await options.publicClient.readContract({
            address: config.escrow as Address,
            abi: escrowAbi!,
            functionName: "intentExpirationPeriod",
            blockNumber: receipt.blockNumber,
          });
          bindings.set(event.args.intentHash, {
            intent,
            depositId: BigInt(q.intent.depositId),
            amount: BigInt(q.signalIntentAmount),
            expectedNetAmount: BigInt(preview.receive.atomic),
            conversionRate: BigInt(q.conversionRate),
            paymentMethod: event.args.paymentMethod,
            payeeDetails: q.intent.payeeDetails,
            signalBlock: receipt.blockNumber,
          });
          // The payee the intent recorded on-chain: the maker's deposit as it stood when
          // the transaction landed, which may differ from the quote's. Only that payee
          // is ever shown. A failed intent read leaves it to "Check status", which
          // verifies it first; any other payee leaves the purchase in doubt.
          const signaled = event.args.intentHash;
          const live = await liveIntent(signaled).catch((error: unknown) => {
            console.warn(
              `[xochi-widget] Peer intent read failed ${JSON.stringify({
                kind: error instanceof Error ? error.name : "unknown",
              })}`,
            );
            return undefined;
          });
          const matches =
            !!live?.payeeId &&
            hex32.safeParse(live.payeeId).success &&
            same(live.payeeId, q.intent.payeeDetails);
          let paymentRecipient: string | undefined;
          if (live && !matches)
            console.warn("[xochi-widget] Peer intent payee differs from the quote");
          else if (matches && approval.paymentRecipient)
            paymentRecipient = payeeShown(approval.paymentRecipient, q.intent.payeeDetails);
          else {
            resumePayees.set(signaled, {
              payeeId: q.intent.payeeDetails.toLowerCase(),
              rail: offer.rail.id,
              verify: !live,
              ...(approval.paymentRecipient ? { known: approval.paymentRecipient } : {}),
            });
            if (live) {
              // Peer signed without the payee: it reveals one only to the intent's
              // owner, which this wallet now is, in one more signature that follows
              // on its own. A failed read leaves it for the buyer's "Check status"
              // (onramp `revealPayment`), never a second intent.
              // Wait (no prompt) for Peer to see the intent: a refused read spends
              // its signature. Only then does the checkout ask to sign.
              await awaitIndexed(signaled);
              progress?.("reveal");
              paymentRecipient = await revealSignaledPayee(signaled);
            }
          }
          return {
            intentHash: event.args.intentHash,
            expiresAt: Number(event.args.timestamp + BigInt(intentExpiry as bigint)) * 1000,
            ...(paymentRecipient ? { paymentRecipient } : {}),
            signaledAt: Number(event.args.timestamp) * 1000,
          };
        },
      };
    },
    async resume(lookup) {
      if (!same(lookup.wallet, account.address)) return undefined;
      const found = await resumeFromCheckpoint(lookup).catch((error: unknown) => {
        console.warn(
          `[xochi-widget] Peer resume lookup failed ${JSON.stringify({
            kind: error instanceof Error ? error.name : "unknown",
          })}`,
        );
        return undefined;
      });
      if (found || !lookup.signalTx) return found;
      // A checkpoint that exists was read and rejected: the fallback may then only
      // find the intent closed, never reopen it for payment.
      let hasCheckpoint = false;
      let terms: string | undefined;
      try {
        hasCheckpoint =
          !!lookup.operationId && storage().getItem(resumeKey(lookup.operationId)) !== null;
        if (hasCheckpoint) terms = readCheckpoint(resumeKey(lookup.operationId!)).terms;
      } catch (error) {
        console.warn(
          `[xochi-widget] Peer resume checkpoint unreadable ${JSON.stringify({
            kind: error instanceof Error ? error.name : "unknown",
          })}`,
        );
        hasCheckpoint = true;
      }
      return resumeFromSignal(lookup, !hasCheckpoint, terms);
    },
    revealPayee,
    /** The intent's on-chain payee hash, when this page bound it. */
    payeeHash: (hash: string) => {
      const payee = bindings.get(hash)?.payeeDetails;
      return payee && hex32.safeParse(payee).success ? payee.toLowerCase() : undefined;
    },
    async cancel(hash, onSending) {
      // Only an intent this wallet owns, on this deployment's orchestrator.
      const live = await liveIntent(hash as Hex);
      if (!live.owner || !same(live.owner, account.address)) throw new Error("invalid_request");
      const tx = await sdk.cancelIntent.prepare({
        intentHash: hash as Hex,
        orchestratorAddress: config.orchestrator as Address,
      });
      await validateWallet(tx);
      // From here the wallet may broadcast: mark it first, so neither this page
      // nor a reload shows how to pay this intent again. No marker, no cancel.
      try {
        storage().setItem(cancelKey(hash), "1");
      } catch {
        throw new Error("provider_declined");
      }
      onSending?.();
      let sent: Hex;
      try {
        sent = await send(tx);
      } catch (error) {
        // Only the user's own no proves nothing was broadcast.
        if (isUserRejection(error)) {
          try {
            storage().removeItem(cancelKey(hash));
          } catch {
            // A stale marker only withholds a payee: safe.
          }
        }
        throw error;
      }
      await confirmed(sent);
      bindings.delete(hash);
      resumePayees.delete(hash);
      payeeReads.delete(hash);
    },
    async fulfill(hash, proof) {
      const binding = bindings.get(hash);
      if (!binding) throw new Error("invalid_request");
      const live = (await sdk.getIntent(hash as Hex)).intent;
      if (
        !same(live.owner, account.address) ||
        !same(live.to, binding.intent.recipient) ||
        !same(live.escrow, config.escrow) ||
        live.depositId !== binding.depositId ||
        live.amount !== binding.amount ||
        live.conversionRate !== binding.conversionRate ||
        !same(live.paymentMethod, binding.paymentMethod) ||
        !same(live.fiatCurrency, resolveFiatCurrencyBytes32(binding.intent.fiat.currency)) ||
        (live.payeeId !== undefined && !same(live.payeeId, binding.payeeDetails))
      )
        throw new Error("proof_failed");
      let tx: Awaited<ReturnType<typeof sdk.fulfillIntent.prepare>>;
      try {
        tx = await sdk.fulfillIntent.prepare({
          intentHash: hash as Hex,
          proof,
          orchestratorAddress: config.orchestrator as Address,
          attestationServiceUrl: peerAttestationOrigin(environment),
          attestationServiceFallbackUrls: [],
        });
      } catch (error) {
        // Peer's attestation answers before any transaction: nothing was sent.
        console.warn(
          "[xochi-widget] Peer attestation refused the payment",
          error instanceof Error ? error.name : "unknown",
        );
        throw new Error("attestation_refused");
      }
      try {
        await validateWallet(tx);
      } catch (error) {
        // Refused before the wallet sends: nothing reached Base.
        console.warn(
          "[xochi-widget] Peer fulfillment refused before sending",
          error instanceof Error ? error.name : "unknown",
        );
        throw new Error("fulfill_not_sent");
      }
      binding.fulfillHash = await send(tx);
      await confirmed(binding.fulfillHash);
    },
    async status(hash) {
      const binding = bindings.get(hash);
      if (!binding) return "unknown";
      // A cancel this browser may have sent (another tab included): never "pending",
      // which would put the intent back at its payment step.
      if (!binding.fulfillHash) {
        if (cancelStarted(hash)) return "unknown";
        const closed = await closedElsewhere(hash);
        if (closed === "open") return "pending";
        if (closed === "pruned") return "closed";
        if (closed === "unknown" || closed === "settling") return closed;
        // Adopted only once its receipt holds this intent's fulfillment: a wrong,
        // reverted or unmined hash is asked about again at the next read.
        let outside: Awaited<ReturnType<typeof confirmed>>;
        try {
          outside = await confirmed(closed, OUTSIDE_RECEIPT_WAIT_MS);
        } catch (error) {
          console.warn(
            `[xochi-widget] Peer outside fulfillment unreadable ${JSON.stringify({
              kind: error instanceof Error ? error.name : "unknown",
            })}`,
          );
          return "settling";
        }
        const ours = parseEventLogs({
          abi: buyerEvents,
          eventName: "IntentFulfilled",
          logs: outside.logs,
        }).some((log) => same(log.address, config.orchestrator) && same(log.args.intentHash, hash));
        if (!ours) return "settling";
        binding.fulfillHash = closed;
      }
      const receipt = await confirmed(binding.fulfillHash);
      const fulfilled = parseEventLogs({
        abi: buyerEvents,
        eventName: "IntentFulfilled",
        logs: receipt.logs,
      }).find((log) => same(log.address, config.orchestrator) && same(log.args.intentHash, hash));
      // At least the reviewed USDC (signed fees may leave the buyer more).
      if (!fulfilled || fulfilled.args.amount < binding.expectedNetAmount) return "unknown";
      const deferred = parseDeferredPayoutFromLogs(
        receipt.logs,
        hash as Hex,
        config.orchestrator as Address,
      );
      if (!deferred)
        return same(fulfilled.args.fundsTransferredTo, binding.intent.recipient) &&
          paid(receipt.logs, binding.intent.recipient, fulfilled.args.amount)
          ? "paid"
          : "unknown";
      if (
        !same(deferred.recipient, binding.intent.recipient) ||
        deferred.amount !== fulfilled.args.amount
      )
        return "unknown";
      binding.held = { vault: deferred.vault, amount: deferred.amount, block: receipt.blockNumber };
      const payout = await sdk.getPayoutStatus(hash as Hex);
      if (payout.state === "HELD" || payout.state === "CLAIMABLE") return "held";
      // RELEASED alone is ambiguous: a successful dispute closes the same lock.
      if (payout.state !== "RELEASED") return "held";
      const policy = getContracts(8453, environment).addresses.disputeProtectionPolicyV2;
      if (!policy) return "unknown";
      const event = DISPUTE_PROTECTION_POLICY_V2_ABI.find(
        (item) => item.type === "event" && item.name === "ProtectionReleased",
      ) as AbiEvent;
      const logs = await options.publicClient.getLogs({
        address: policy,
        event,
        args: { intentHash: hash as Hex },
        fromBlock: receipt.blockNumber,
        toBlock: "latest",
      });
      for (const log of logs) {
        if (!log.transactionHash) continue;
        const released = await confirmed(log.transactionHash);
        if (paid(released.logs, binding.intent.recipient, deferred.amount, deferred.vault))
          return "released";
      }
      return "unknown";
    },
  };
}
