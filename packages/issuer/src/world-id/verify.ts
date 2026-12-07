/**
 * Client for World's verify API, `POST {base}/api/v4/verify/{rp_id}`
 * (docs.world.org, "Developer Portal API", Verify). There is no API key (the
 * RP signature in the request the proof answers is the RP's credential).
 *
 * The body is rebuilt from the fields the issuer parsed and checked
 * (`worldVerifyBody`), never the holder's raw JSON, so nothing the issuer did
 * not check reaches World.
 *
 * - `200` with `success: true`, the answer's `nullifier` equal to the one
 *   sent, and its `environment` and `action` (when present) equal to ours:
 *   verified.
 * - Any other `4xx` (World's `{ success: false, code, detail }`): the proof is
 *   refused (`WorldIdRejected`).
 * - `5xx`, a timeout (10 s), a network error or an answer that does not parse:
 *   World is unavailable (`WorldIdUnavailable`); the holder may retry.
 */

import { z } from "zod";

import type { IdkitResult } from "./request.ts";

/** The verify body: exactly the checked fields of an `orbLegacy` result, in IDKit's order. */
export function worldVerifyBody(result: IdkitResult): Record<string, unknown> {
  return {
    protocol_version: result.protocol_version,
    nonce: result.nonce,
    action: result.action,
    environment: result.environment,
    responses: result.responses.map((response) => ({
      identifier: response.identifier,
      signal_hash: response.signal_hash,
      proof: response.proof,
      merkle_root: response.merkle_root,
      nullifier: response.nullifier,
    })),
  };
}

/** How long one verify call may take. */
export const WORLD_VERIFY_TIMEOUT_MS = 10_000;
/** How long the `/healthz` reachability probe may take. */
const WORLD_HEALTH_TIMEOUT_MS = 2_000;

export class WorldIdRejected extends Error {
  /** World's `code` (e.g. `invalid_proof`), for the log; never sent to the holder. */
  readonly worldCode: string;
  constructor(worldCode: string) {
    super(`World ID verification refused (${worldCode})`);
    this.name = "WorldIdRejected";
    this.worldCode = worldCode;
  }
}

export class WorldIdUnavailable extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WorldIdUnavailable";
  }
}

const SuccessSchema = z.looseObject({
  success: z.literal(true),
  action: z.string().optional(),
  environment: z.string().optional(),
  nullifier: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/),
});

const FailureSchema = z.looseObject({
  success: z.literal(false).optional(),
  code: z.string().max(128).optional(),
});

export interface WorldIdVerifierOptions {
  /** `https://developer.world.org`, or a loopback fake in tests. */
  baseUrl: string;
  rpId: string;
  action: string;
  environment: string;
  timeoutMs?: number;
}

export class WorldIdVerifier {
  private readonly options: WorldIdVerifierOptions;

  constructor(options: WorldIdVerifierOptions) {
    this.options = options;
  }

  private get url(): string {
    return `${this.options.baseUrl}/api/v4/verify/${encodeURIComponent(this.options.rpId)}`;
  }

  /** Verify `result` (`worldVerifyBody`); throws `WorldIdRejected` or `WorldIdUnavailable`. */
  async verify(result: IdkitResult): Promise<void> {
    let response: Response;
    try {
      response = await fetch(this.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(worldVerifyBody(result)),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? WORLD_VERIFY_TIMEOUT_MS),
        redirect: "error",
      });
    } catch (error) {
      throw new WorldIdUnavailable("World verify request failed", { cause: error });
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (response.status >= 400 && response.status < 500) {
        throw new WorldIdRejected(`http_${String(response.status)}`);
      }
      throw new WorldIdUnavailable(`World verify answered ${String(response.status)}, not JSON`, {
        cause: error,
      });
    }
    if (response.status >= 500) {
      throw new WorldIdUnavailable(`World verify answered ${String(response.status)}`);
    }
    if (response.status !== 200) {
      const failure = FailureSchema.safeParse(body);
      throw new WorldIdRejected(
        (failure.success ? failure.data.code : undefined) ?? `http_${String(response.status)}`,
      );
    }
    const success = SuccessSchema.safeParse(body);
    if (!success.success) {
      const failure = FailureSchema.safeParse(body);
      if (failure.success && failure.data.success === false) {
        throw new WorldIdRejected(failure.data.code ?? "not_verified");
      }
      if (failure.success && (body as { success?: unknown }).success === true) {
        // Verified, but without the nullifier it verified: nothing to bind.
        throw new WorldIdRejected("nullifier_missing");
      }
      throw new WorldIdUnavailable("World verify answer does not parse");
    }
    const { environment, action, nullifier } = success.data;
    if (BigInt(nullifier) !== BigInt(result.responses[0]?.nullifier ?? "-1")) {
      throw new WorldIdRejected("nullifier_mismatch");
    }
    if (environment !== undefined && environment !== this.options.environment) {
      throw new WorldIdRejected("environment_mismatch");
    }
    if (action !== undefined && action !== this.options.action) {
      throw new WorldIdRejected("action_mismatch");
    }
  }

  /**
   * Whether World's verify endpoint answers at all: `ok` for any answer below
   * 500 (a GET is not a verify call; World refuses it), `unavailable` for 5xx,
   * `unreachable` when nothing answers within 2 s.
   */
  async reachability(): Promise<"ok" | "unavailable" | "unreachable"> {
    try {
      const response = await fetch(this.url, {
        method: "GET",
        signal: AbortSignal.timeout(WORLD_HEALTH_TIMEOUT_MS),
        redirect: "manual",
      });
      await response.body?.cancel();
      return response.status >= 500 ? "unavailable" : "ok";
    } catch {
      return "unreachable";
    }
  }
}
