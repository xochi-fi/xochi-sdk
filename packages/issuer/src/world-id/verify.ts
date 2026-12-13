/**
 * Client for World's verify API, `POST {base}/api/v4/verify/{rp_id}`
 * (docs.world.org, "Developer Portal API", Verify). There is no API key (the
 * RP signature in the request the proof answers is the RP's credential).
 *
 * The body is rebuilt from the fields the issuer parsed and checked
 * (`worldVerifyBody`), never the holder's raw JSON, so nothing the issuer did
 * not check reaches World.
 *
 * The answer is read as World's OpenAPI documents it (docs.world.org,
 * api-reference/developer-portal/verify, `VerifyV4SuccessResponse`:
 * `success: true` and `results` required; `action`, `nullifier`,
 * `environment` optional; each `VerifyV4Result` is `{ identifier, success,
 * nullifier?, code?, detail? }`; nullifiers are plain strings, so hex or
 * decimal are both read):
 *
 * - `200` with `success: true`, a successful `orb` entry in `results`, at
 *   least one nullifier (top level or that entry) and every nullifier given
 *   equal to the one sent, and `environment` and `action` (when present)
 *   equal to ours: verified.
 * - `429`, `5xx`, a timeout (10 s), a network error or an answer that does
 *   not parse: World is unavailable (`WorldIdUnavailable`).
 * - Any other `4xx` (`VerifyV4ErrorResponse`, `{ success: false, code,
 *   detail, results? }`), or a `200` that does not verify our one response:
 *   refused (`WorldIdRejected`, with each result's `code`: World's 400
 *   `all_verifications_failed` names the reason only there, and
 *   `max_verifications_reached` or `nullifier_replayed` is `alreadyUsed`).
 *
 * Calls are bounded: at most `maxConcurrent` at once (`WorldIdBusy` past
 * that), and after `breakerThreshold` outages in a row the breaker answers
 * `WorldIdUnavailable` without calling World for `breakerCooloffMs`; a call
 * after the cool-off that fails opens it again, one that answers closes it.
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

/**
 * World's per-result codes for a human who already verified for this action
 * (docs.world.org, world-id/idkit/error-codes): not a bad proof, a used one.
 */
const WORLD_ALREADY_USED_CODES: ReadonlySet<string> = new Set([
  "max_verifications_reached",
  "nullifier_replayed",
]);

export class WorldIdRejected extends Error {
  /** World's `code` (e.g. `invalid_proof`), for the log; never sent to the holder. */
  readonly worldCode: string;
  /** Each result's `code` under it (World's 400 `all_verifications_failed` names them), for the log. */
  readonly resultCodes: readonly string[];
  constructor(worldCode: string, resultCodes: readonly string[] = []) {
    super(`World ID verification refused (${[worldCode, ...resultCodes].join(", ")})`);
    this.name = "WorldIdRejected";
    this.worldCode = worldCode;
    this.resultCodes = resultCodes;
  }

  /** World refused because this human already verified for the action, not for the proof. */
  get alreadyUsed(): boolean {
    return [this.worldCode, ...this.resultCodes].some((code) => WORLD_ALREADY_USED_CODES.has(code));
  }
}

export class WorldIdUnavailable extends Error {
  /** True when the circuit breaker answered without calling World. */
  readonly shortCircuited: boolean;
  constructor(message: string, options?: ErrorOptions & { shortCircuited?: boolean }) {
    super(message, options);
    this.name = "WorldIdUnavailable";
    this.shortCircuited = options?.shortCircuited ?? false;
  }
}

/** Too many World calls in flight; nothing was sent. */
export class WorldIdBusy extends Error {
  constructor() {
    super("too many World ID verifications in flight");
    this.name = "WorldIdBusy";
  }
}

/** A documented nullifier string: hex (`0x...`) or decimal. */
const nullifierString = z
  .string()
  .regex(/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/, "expected a hex or decimal nullifier");

const SuccessSchema = z.looseObject({
  success: z.literal(true),
  action: z.string().optional(),
  environment: z.string().optional(),
  nullifier: z.unknown().optional(),
  results: z.array(
    z.looseObject({
      identifier: z.string().optional(),
      success: z.boolean().optional(),
      nullifier: z.unknown().optional(),
    }),
  ),
});

const FailureSchema = z.looseObject({
  success: z.literal(false).optional(),
  code: z.string().max(128).optional(),
  results: z
    .array(z.looseObject({ code: z.string().max(128).optional() }))
    .max(16)
    .optional(),
});

/** The per-result codes of a failure body, when it parses. */
const resultCodes = (failure: z.infer<typeof FailureSchema>): string[] =>
  (failure.results ?? []).flatMap((entry) => (entry.code === undefined ? [] : [entry.code]));

export interface WorldIdVerifierOptions {
  /** `https://developer.world.org`, or a loopback fake in tests. */
  baseUrl: string;
  rpId: string;
  action: string;
  environment: string;
  timeoutMs?: number;
  /** World calls in flight at once (default 8). */
  maxConcurrent?: number;
  /** Outages in a row that open the breaker (default 5). */
  breakerThreshold?: number;
  /** How long an open breaker answers without calling World (default 30 s). */
  breakerCooloffMs?: number;
  /** Clock (ms); tests pass their own. */
  now?: () => number;
}

export class WorldIdVerifier {
  private readonly options: WorldIdVerifierOptions;
  private inFlight = 0;
  private consecutiveOutages = 0;
  private openUntil = 0;

  constructor(options: WorldIdVerifierOptions) {
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** World calls in flight now. */
  get callsInFlight(): number {
    return this.inFlight;
  }

  /** True while the breaker answers without calling World. */
  get breakerOpen(): boolean {
    return this.now() < this.openUntil;
  }

  /**
   * Verify `result` (`worldVerifyBody`); throws `WorldIdRejected`,
   * `WorldIdUnavailable` (also from the open breaker) or `WorldIdBusy`.
   */
  async verify(result: IdkitResult): Promise<void> {
    if (this.breakerOpen) {
      throw new WorldIdUnavailable("World ID breaker open", { shortCircuited: true });
    }
    if (this.inFlight >= (this.options.maxConcurrent ?? 8)) throw new WorldIdBusy();
    this.inFlight += 1;
    try {
      await this.call(result);
      this.consecutiveOutages = 0;
    } catch (error) {
      if (error instanceof WorldIdUnavailable) {
        this.consecutiveOutages += 1;
        if (this.consecutiveOutages >= (this.options.breakerThreshold ?? 5)) {
          this.openUntil = this.now() + (this.options.breakerCooloffMs ?? 30_000);
        }
      } else {
        this.consecutiveOutages = 0;
      }
      throw error;
    } finally {
      this.inFlight -= 1;
    }
  }

  private get url(): string {
    return `${this.options.baseUrl}/api/v4/verify/${encodeURIComponent(this.options.rpId)}`;
  }

  private async call(result: IdkitResult): Promise<void> {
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
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new WorldIdRejected(`http_${String(response.status)}`);
      }
      throw new WorldIdUnavailable(`World verify answered ${String(response.status)}, not JSON`, {
        cause: error,
      });
    }
    if (response.status >= 500 || response.status === 429) {
      throw new WorldIdUnavailable(`World verify answered ${String(response.status)}`);
    }
    if (response.status !== 200) {
      const failure = FailureSchema.safeParse(body);
      throw new WorldIdRejected(
        (failure.success ? failure.data.code : undefined) ?? `http_${String(response.status)}`,
        failure.success ? resultCodes(failure.data) : [],
      );
    }
    const success = SuccessSchema.safeParse(body);
    if (!success.success) {
      const failure = FailureSchema.safeParse(body);
      if (failure.success && failure.data.success === false) {
        throw new WorldIdRejected(failure.data.code ?? "not_verified", resultCodes(failure.data));
      }
      throw new WorldIdUnavailable("World verify answer does not parse");
    }
    const { environment, action, results } = success.data;
    const orb = results.filter((entry) => entry.identifier === "orb" && entry.success === true);
    if (orb.length !== 1) throw new WorldIdRejected("orb_not_verified");
    const given = [success.data.nullifier, orb[0]?.nullifier].filter(
      (value) => value !== undefined && value !== null,
    );
    if (given.length === 0) throw new WorldIdRejected("nullifier_missing");
    const sent = BigInt(result.responses[0]?.nullifier ?? "-1");
    for (const value of given) {
      const parsed = nullifierString.safeParse(value);
      if (!parsed.success || BigInt(parsed.data) !== sent) {
        throw new WorldIdRejected("nullifier_mismatch");
      }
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
