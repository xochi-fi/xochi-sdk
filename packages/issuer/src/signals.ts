/**
 * Compliance signals (proof type 0x09, `COMPLIANCE_MULTI_SIGNED`): ask every
 * configured provider's signing daemon (`@xochi/provider` daemon,
 * `POST /sign-multi`, loopback, its signals bearer key) to sign its own slot
 * of the same signals for one holder, concurrently, and keep only answers
 * that check out:
 *
 * - the payload hash equals the slot digest computed here
 *   (`computeSlotPayloadHash`) for this provider's slot, so a daemon cannot
 *   sign something else;
 * - `signerPubkeyHash` is the hash of the returned public key and equals the
 *   deployment's registered hash for that provider (what the Oracle checks);
 * - the signature verifies over the digest for that public key.
 *
 * A daemon that is down, slow (`TIMEOUT_MS`), refuses, or answers anything
 * that fails a check counts as not signed; the caller decides whether enough
 * signed. Provider ids are public (they end up in the proof), so failures
 * are logged by provider id.
 *
 * The signals are a test provider's: one fixed low score per slot. No
 * screening happens behind them, as no KYC happens behind the 0x04 test
 * credential.
 */

import type { Barretenberg } from "@aztec-foundation/bb.js";
import { canonicalProviderSetHash } from "@xochi/sdk";
import type { Deployment } from "@xochi/sdk/deployments";
import { bytesToHex, computeSignerPubkeyHash, computeSlotPayloadHash } from "@xochi/provider";
import { hexToBytes, recoverPublicKey, type Address, type Hex } from "viem";
import { z } from "zod";

import type { SignedSlot } from "../../widget/src/credential/request.ts";
import type { SignalProviderConfig } from "./config.ts";
import { formatError, type Logger } from "./log.ts";

const TIMEOUT_MS = 10_000;
/** A daemon's `/healthz` gets this long; slower reads as `unreachable`. */
const HEALTH_TIMEOUT_MS = 2_000;

/** The signals every slot carries: one provider score of 10 (low risk), full weight. */
export const TEST_SIGNALS: readonly number[] = [10, 0, 0, 0, 0, 0, 0, 0];
export const TEST_WEIGHTS: readonly number[] = [100, 0, 0, 0, 0, 0, 0, 0];

const hex = (bytes: number) =>
  z
    .string()
    .regex(new RegExp(`^0x[0-9a-fA-F]{${String(bytes * 2)}}$`))
    .transform((value) => value.toLowerCase() as Hex);

const SignMultiResponseSchema = z.object({
  signature: hex(64),
  pubkeyX: hex(32),
  pubkeyY: hex(32),
  signerPubkeyHash: hex(32),
  payloadHash: hex(32),
});

/** What every slot signs over, apart from its slot index. */
export interface SlotPayload {
  chainId: number;
  oracle: Address;
  jurisdictionId: number;
  providerSetHash: Hex;
  configHash: Hex;
  timestamp: number;
  submitter: Address;
}

export interface SignalProvider extends SignalProviderConfig {
  apiKey: string;
}

export interface CollectedSlots {
  slots: SignedSlot[];
  /** Provider ids that did not sign, with the reason (for the log). */
  failed: { providerId: number; reason: string }[];
}

/** The signature `r || s` verifies over `digest` for the public key `x || y`. */
async function verifies(digest: Hex, signature: Hex, pubkeyX: Hex, pubkeyY: Hex): Promise<boolean> {
  const expected = `0x04${pubkeyX.slice(2)}${pubkeyY.slice(2)}`;
  for (const v of ["1b", "1c"]) {
    try {
      const recovered = await recoverPublicKey({ hash: digest, signature: `${signature}${v}` });
      if (recovered.toLowerCase() === expected) return true;
    } catch {
      // Not a valid signature for this recovery bit: try the other one.
      continue;
    }
  }
  return false;
}

/**
 * The `provider_set_hash` every 0x09 slot signs: the deployment config's
 * canonical set (`canonicalProviderSetHash`: the config's provider expansion
 * in order, slotted with the config's own 8 weights, `weights`), not the
 * signal providers asked. A schema-2 deployment lists the sets its Oracle
 * binds to the config; one that does not list this set is refused, as the
 * Oracle would refuse every proof. A schema-1 deployment (the
 * `erc8262-testnet-v1` Oracle, no registry) lists none.
 */
export async function resolveSignalProviderSet(
  api: Barretenberg,
  deployment: Deployment,
  weights: readonly number[],
): Promise<Hex> {
  const { configHash, providerIds, providerSetHashes } = deployment.providerConfig;
  const hash = await canonicalProviderSetHash(api, { configHash, providerIds, weights });
  if (providerSetHashes !== undefined && !providerSetHashes.some((set) => set.hash === hash)) {
    throw new Error(
      `the deployment does not bind provider set ${hash} (config ${configHash}, ` +
        `providers ${providerIds.join(",")}); the Oracle would refuse every 0x09 proof`,
    );
  }
  return hash;
}

export class SignalCollector {
  private readonly providers: readonly SignalProvider[];
  private readonly api: Barretenberg;
  private readonly logger: Logger;
  /** The config's canonical provider set (`resolveSignalProviderSet`). */
  readonly providerSetHash: Hex;

  constructor(
    providers: readonly SignalProvider[],
    api: Barretenberg,
    logger: Logger,
    providerSetHash: Hex,
  ) {
    this.providers = providers;
    this.api = api;
    this.logger = logger;
    this.providerSetHash = providerSetHash;
  }

  get size(): number {
    return this.providers.length;
  }

  /**
   * One slot from one daemon, checked. Barretenberg is not concurrency-safe:
   * the caller runs this under the issuer's queue, and the daemon calls are
   * the only concurrent part.
   */
  private async request(provider: SignalProvider, payload: SlotPayload): Promise<unknown> {
    const response = await fetch(`${provider.daemonUrl}/sign-multi`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        slotIndex: provider.slotIndex,
        chainId: String(payload.chainId),
        oracleAddress: payload.oracle,
        jurisdictionId: payload.jurisdictionId,
        providerSetHash: payload.providerSetHash,
        configHash: payload.configHash,
        signals: TEST_SIGNALS,
        weights: TEST_WEIGHTS,
        timestamp: String(payload.timestamp),
        submitter: payload.submitter,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      let code = "?";
      try {
        const body = JSON.parse(text) as { code?: unknown };
        if (typeof body.code === "string") code = body.code;
      } catch {
        // A non-JSON refusal (a proxy's page): the status says enough.
        code = "non-JSON";
      }
      throw new Error(`daemon refused (${String(response.status)} ${code})`);
    }
    return JSON.parse(text) as unknown;
  }

  private async check(
    provider: SignalProvider,
    payload: SlotPayload,
    raw: unknown,
  ): Promise<SignedSlot> {
    const body = SignMultiResponseSchema.parse(raw);
    const digest = bytesToHex(
      await computeSlotPayloadHash(this.api, {
        slotIndex: provider.slotIndex,
        chainId: BigInt(payload.chainId),
        oracleAddress: BigInt(payload.oracle),
        jurisdictionId: payload.jurisdictionId,
        providerSetHash: BigInt(payload.providerSetHash),
        configHash: BigInt(payload.configHash),
        signals: TEST_SIGNALS.map(BigInt),
        weights: TEST_WEIGHTS.map(BigInt),
        timestamp: BigInt(payload.timestamp),
        submitter: BigInt(payload.submitter),
      }),
    ).toLowerCase() as Hex;
    if (body.payloadHash !== digest) throw new Error("daemon signed another digest");
    const keyHash = bytesToHex(
      await computeSignerPubkeyHash(this.api, hexToBytes(body.pubkeyX), hexToBytes(body.pubkeyY)),
    ).toLowerCase();
    if (keyHash !== body.signerPubkeyHash)
      throw new Error("daemon key hash does not match its key");
    if (keyHash !== provider.signerPubkeyHash.toLowerCase()) {
      throw new Error("daemon key is not the provider's registered signer");
    }
    if (!(await verifies(digest, body.signature, body.pubkeyX, body.pubkeyY))) {
      throw new Error("daemon signature does not verify");
    }
    return {
      providerId: String(provider.providerId),
      slotIndex: provider.slotIndex,
      signals: [...TEST_SIGNALS],
      weights: [...TEST_WEIGHTS],
      pubkeyX: body.pubkeyX,
      pubkeyY: body.pubkeyY,
      signature: body.signature,
      signerPubkeyHash: body.signerPubkeyHash,
    };
  }

  /** Every provider's slot that signed and checks out, in slot order, and who did not. */
  async collect(payload: SlotPayload): Promise<CollectedSlots> {
    const answers = await Promise.allSettled(
      this.providers.map((provider) => this.request(provider, payload)),
    );
    const slots: SignedSlot[] = [];
    const failed: CollectedSlots["failed"] = [];
    // Checked one at a time: Barretenberg is shared and not concurrency-safe.
    for (const [index, answer] of answers.entries()) {
      const provider = this.providers[index] as SignalProvider;
      try {
        if (answer.status === "rejected") throw answer.reason;
        slots.push(await this.check(provider, payload, answer.value));
      } catch (error) {
        const reason = formatError(error);
        failed.push({ providerId: provider.providerId, reason });
        this.logger.log("warn", "signal_provider_failed", {
          providerId: provider.providerId,
          error: reason,
        });
      }
    }
    return { slots, failed };
  }

  /** Each provider's daemon `/healthz`: `ok` or `unreachable`, by provider id. */
  async health(): Promise<Record<string, string>> {
    const results = await Promise.all(
      this.providers.map(async (provider) => {
        try {
          const response = await fetch(`${provider.daemonUrl}/healthz`, {
            signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
          });
          await response.text();
          return [String(provider.providerId), response.ok ? "ok" : "unavailable"] as const;
        } catch (error) {
          this.logger.log("warn", "signal_provider_health_failed", {
            providerId: provider.providerId,
            error: formatError(error),
          });
          return [String(provider.providerId), "unreachable"] as const;
        }
      }),
    );
    return Object.fromEntries(results);
  }
}
