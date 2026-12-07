/**
 * Client for World's verify API, `POST {base}/api/v4/verify/{rp_id}`
 * (docs.world.org, "Developer Portal API", Verify). The IDKit result goes as
 * the holder's browser produced it; there is no API key (the RP signature in
 * the request the proof answers is the RP's credential).
 *
 * - `200` with `success: true`, and the answer's `environment` and `action`
 *   (when present) equal to ours: verified.
 * - Any other `4xx` (World's `{ success: false, code, detail }`): the proof is
 *   refused (`WorldIdRejected`).
 * - `5xx`, a timeout (10 s), a network error or an answer that does not parse:
 *   World is unavailable (`WorldIdUnavailable`); the holder may retry.
 */

import { z } from "zod";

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

  /** Verify `idkitResult` (forwarded unchanged); throws `WorldIdRejected` or `WorldIdUnavailable`. */
  async verify(idkitResult: unknown): Promise<void> {
    let response: Response;
    try {
      response = await fetch(this.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(idkitResult),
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
      throw new WorldIdUnavailable("World verify answer does not parse");
    }
    const { environment, action } = success.data;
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
