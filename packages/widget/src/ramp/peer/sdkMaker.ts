import { atomic, type RampIntent } from "@xochi/client";
import {
  APIError,
  getGatingServiceAddress,
  NetworkError,
  resolveFiatCurrencyBytes32,
} from "@zkp2p/sdk";
import { encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import {
  boundedPeerRead,
  checkPeerAbort,
  PeerReadAborted,
  peerConfiguration,
} from "./discovery.js";
import {
  MakerSetupRequired,
  MakerWithdrawalBlocked,
  type PeerMakerIO,
  type MakerReadiness,
  type MakerPreparedTransaction,
} from "./offramp.js";
import { followingRate } from "./marketRate.js";
import { peerPayeeHash } from "./payeeHash.js";
import { IDENTITY_RAILS, paysOut } from "./payouts.js";
import type { PeerDiscoveryOptions } from "./types.js";
import { PEER_ENVIRONMENT } from "../../config.js";

/** Apps whose payee is known to be the hash of the account as sent (README "Payee hash"). */
const HASHED_AS_SENT: readonly string[] = ["revolut", "xmoney"];

/** Only unsigned SDK methods are admitted; no wallet client, key, send or signature method. */
export interface UnsignedMakerSDK {
  registerPayeeDetails(input: {
    processorNames: string[];
    payeeData: { offchainId: string }[];
  }): Promise<{ hashedOnchainIds: string[] }>;
  prepareCreateDeposit(input: {
    token: Address;
    escrowAddress: Address;
    amount: bigint;
    intentAmountRange: { min: bigint; max: bigint };
    processorNames: string[];
    payeeDetailsHashes: string[];
    conversionRates: { currency: string; conversionRate: string }[][];
    /** The three together replace the payee hashes and conversion rates above. */
    paymentMethodsOverride?: Hex[];
    paymentMethodDataOverride?: { intentGatingService: Address; payeeDetails: string; data: Hex }[];
    currenciesOverride?: ({ code: Hex } & NonNullable<ReturnType<typeof followingRate>>)[][];
    retainOnEmpty: boolean;
    referralCode?: string;
  }): Promise<{ prepared: MakerPreparedTransaction }>;
  removeFunds: {
    prepare(input: {
      depositId: bigint;
      amount: bigint;
      escrowAddress: Address;
    }): Promise<MakerPreparedTransaction>;
  };
  withdrawDeposit: {
    prepare(input: {
      depositId: bigint;
      escrowAddress: Address;
    }): Promise<MakerPreparedTransaction>;
  };
}
export interface MakerExecutionTerms {
  /** What one buyer may take, and the market rate, independently of buyer quotes. */
  minimum: string;
  maximum: string;
  conversionRate: string;
  validUntil: string;
}

const registrationRefusalStatuses = new Set([400, 401, 403, 409, 422]);

function isSetupCode(code: unknown): boolean {
  return (
    code === "SELLER_AUTOPILOT_REQUIRED" ||
    code === "SELLER_CREDENTIAL_REQUIRED" ||
    code === "IDENTITY_ATTESTATION_REQUIRED"
  );
}

function isRegistrationSetupRefusal(error: APIError): boolean {
  if (error.status === undefined || !registrationRefusalStatuses.has(error.status)) return false;
  const details = error.details;
  if (!details || typeof details !== "object" || !Object.hasOwn(details, "responseBody"))
    return false;
  const body = (details as { responseBody?: unknown }).responseBody;
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const fields = body as { errorCode?: unknown; code?: unknown };
  if (Object.hasOwn(fields, "errorCode")) return isSetupCode(fields.errorCode);
  return Object.hasOwn(fields, "code") && isSetupCode(fields.code);
}

/** The payee hash Peer answers for `account`: the deposit pays whoever it names. */
export async function registerPayee(
  sdk: Pick<UnsignedMakerSDK, "registerPayeeDetails">,
  rail: string,
  account: string,
): Promise<string> {
  // The SDK posts to /v2/makers/create.
  const { hashedOnchainIds } = await sdk.registerPayeeDetails({
    processorNames: [rail],
    payeeData: [{ offchainId: account }],
  });
  const [hash] = hashedOnchainIds;
  if (
    hashedOnchainIds.length !== 1 ||
    !/^0x[0-9a-fA-F]{64}$/.test(hash!) ||
    // Checked where the rule is known.
    (HASHED_AS_SENT.includes(rail) && hash!.toLowerCase() !== peerPayeeHash(account))
  )
    throw new Error("provider_declined");
  return hash!;
}

/**
 * Construct the SDK-backed write preparation port. The application's trusted read layer supplies
 * authoritative chain/indexer reconciliation and oracle/account reads. Missing reads fail closed;
 * no packaged catalog, guessed seller status or buyer price is substituted for maker evidence.
 */
export function createSDKMakerIO(options: {
  sdk: UnsignedMakerSDK;
  discovery?: PeerDiscoveryOptions;
  reads: Pick<PeerMakerIO, "readiness" | "allowance" | "reconcile" | "deposit">;
  executionTerms(
    intent: RampIntent,
    rail: string,
    signal?: AbortSignal,
  ): Promise<MakerExecutionTerms & { capabilityRevision: string }>;
}): PeerMakerIO {
  const config = peerConfiguration(options.discovery);
  const now = options.discovery?.now ?? Date.now;
  const escrow = config.escrow as Address;
  const token = config.settlement.asset_id as Address;
  async function guarded<T>(run: () => Promise<T>, registration = false): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof PeerReadAborted) throw error;
      // Unreachable is not a refusal: callers word it apart and may retry.
      if (error instanceof NetworkError) throw new Error("provider_timeout");
      if (registration && error instanceof APIError) {
        if (isRegistrationSetupRefusal(error)) throw new MakerSetupRequired();
        throw new Error("provider_declined");
      }
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const explicitRefusal =
        !registration &&
        error instanceof Error &&
        /(?:seller autopilot|seller credential|identity attestation).*(?:required|must be enabled)|(?:requires?|must enable|must link).*(?:seller autopilot|seller credential|identity attestation)/i.test(
          error.message,
        );
      if (explicitRefusal || isSetupCode(code)) throw new MakerSetupRequired();
      if (code === "ACTIVE_INTENT_BLOCKS_WITHDRAWAL") throw new MakerWithdrawalBlocked();
      throw new Error("provider_declined");
    }
  }
  return {
    ...options.reads,
    async readiness(intent, rail, signal): Promise<MakerReadiness> {
      const ready = await boundedPeerRead(
        (bound) => options.reads.readiness(intent, rail, bound),
        signal,
      );
      checkPeerAbort(signal);
      // The identity requirement is independently documented even when catalog metadata omits it.
      return {
        ...ready,
        requiresIdentityAttestation:
          ready.requiresIdentityAttestation || IDENTITY_RAILS.includes(rail),
      };
    },
    registerOwnPayee(rail, ownAccount) {
      // The response and the original account stay in this port.
      return guarded(() => registerPayee(options.sdk, rail, ownAccount), true);
    },
    async prepareApproval(amount): Promise<MakerPreparedTransaction> {
      return {
        chainId: 8453,
        to: token,
        value: 0n,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [escrow, BigInt(atomic(amount))],
        }),
      };
    },
    prepareDeposit(input, signal) {
      checkPeerAbort(signal);
      return guarded(async () => {
        const terms = await boundedPeerRead(
          (bound) => options.executionTerms(input.intent, input.rail, bound),
          signal,
        );
        checkPeerAbort(signal);
        const amount = BigInt(atomic(input.amount));
        const min = BigInt(atomic(terms.minimum)),
          max = BigInt(atomic(terms.maximum));
        const rate = BigInt(atomic(terms.conversionRate));
        if (
          terms.capabilityRevision !== input.capabilityRevision ||
          min === 0n ||
          min > max ||
          amount < min ||
          amount > max ||
          rate === 0n ||
          Date.parse(terms.validUntil) <= now() ||
          !Number.isFinite(Date.parse(terms.validUntil))
        )
          throw new Error("capability_unavailable");
        const { currency } = input.intent.fiat;
        if (!paysOut(config.rails, input.rail, currency)) throw new Error("capability_unavailable");
        const following = followingRate(currency, rate);
        const result = await options.sdk.prepareCreateDeposit({
          token,
          escrowAddress: escrow,
          amount,
          intentAmountRange: { min, max: max < amount ? max : amount },
          processorNames: [input.rail],
          payeeDetailsHashes: [input.payeeHash],
          // USD: the SDK's manual-rate path encodes a fixed rate with no oracle.
          conversionRates: [following ? [] : [{ currency, conversionRate: terms.conversionRate }]],
          // EUR and GBP: that path takes no oracle, so the encoded parts are given whole.
          ...(following && {
            paymentMethodsOverride: [config.rails[input.rail].paymentMethodHash as Hex],
            paymentMethodDataOverride: [
              {
                intentGatingService: getGatingServiceAddress(
                  8453,
                  options.discovery?.environment ?? PEER_ENVIRONMENT,
                ),
                payeeDetails: input.payeeHash,
                data: "0x" as const,
              },
            ],
            currenciesOverride: [[{ code: resolveFiatCurrencyBytes32(currency), ...following }]],
          }),
          // Else the escrow sends a last 0.1 USDC or less to Peer when a buyer leaves it.
          retainOnEmpty: true,
        });
        checkPeerAbort(signal);
        return result.prepared;
      });
    },
    prepareWithdrawal(depositId, amount, full) {
      return guarded(() =>
        full
          ? options.sdk.withdrawDeposit.prepare({
              depositId: BigInt(atomic(depositId)),
              escrowAddress: escrow,
            })
          : options.sdk.removeFunds.prepare({
              depositId: BigInt(atomic(depositId)),
              amount: BigInt(atomic(amount)),
              escrowAddress: escrow,
            }),
      );
    },
  };
}
