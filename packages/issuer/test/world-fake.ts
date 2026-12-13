/**
 * A local stand-in for World, as a real HTTP server (no mocking framework):
 *
 * - `app.prove(...)` plays World App answering an IDKit `orbLegacy` request:
 *   it checks the RP signature over the request (as World's protocol does,
 *   with World's own `computeRpSignatureMessage` from `@worldcoin/idkit-core`
 *   and the RP signer the portal registered), then returns an IDKit 3.0 Orb
 *   result whose `signal_hash` is World's `hashSignal(signal)` and whose
 *   nullifier is fixed per human and action;
 * - `POST /api/v4/verify/{rp_id}` plays World's verify API: a result it minted
 *   for that RP, unchanged, verifies (`200 { success: true, ... }`); anything
 *   else is `400 { success: false, code }`; `mode` makes it fail (`503`),
 *   refuse as World's OpenAPI example does (`all_verifications_failed` with
 *   a per-result `verification_error`), hang, or answer for another
 *   environment.
 *
 * The World side's hashing and RP message come from World's published
 * package, not from this repo's `src/world-id/rp.ts`, so a test that passes
 * through it holds the issuer to World's format.
 */

import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { hashSignal } from "@worldcoin/idkit-core/hashing";
import { computeRpSignatureMessage } from "@worldcoin/idkit-core/signing";
import { bytesToHex, keccak256, recoverMessageAddress, stringToBytes, type Address } from "viem";

export interface FakeRpContext {
  rp_id: string;
  nonce: string;
  created_at: number;
  expires_at: number;
  signature: string;
}

export interface FakeIdkitResult {
  protocol_version: "3.0";
  nonce: string;
  action: string;
  environment: string;
  responses: {
    identifier: "orb";
    signal_hash: string;
    proof: string;
    merkle_root: string;
    nullifier: string;
  }[];
}

export type FakeWorldMode =
  | "ok"
  | "down"
  | "rate-limited"
  | "verifier-error"
  | "hang"
  | "other-environment"
  | "other-nullifier"
  | "decimal-nullifier"
  | "results-nullifier-only";

/** The only fields a verify body may carry (the issuer rebuilds it from what it checked). */
const RESULT_KEYS = ["protocol_version", "nonce", "action", "environment", "responses"];
const RESPONSE_KEYS = ["identifier", "signal_hash", "proof", "merkle_root", "nullifier"];

interface Minted {
  rpId: string;
  result: string;
  rpSignatureValid: boolean;
}

export class FakeWorld {
  readonly verifyCalls: { rpId: string; body: unknown }[] = [];
  mode: FakeWorldMode = "ok";
  /** Answer every verify this many ms late (a slow World). */
  delayMs = 0;
  /** Per-call delays (ms), used in order before `delayMs`. */
  delays: number[] = [];
  private server: Server | undefined;
  private readonly minted = new Map<string, Minted>();
  private readonly hanging = new Set<() => void>();
  /** RP signer the portal registered, by rp_id. */
  private readonly rpSigners = new Map<string, Address>();

  readonly appId: string;
  readonly environment: string;

  constructor(appId: string, environment: string) {
    this.appId = appId;
    this.environment = environment;
  }

  /** The portal: register `rpId`'s signer (the address of its `signing_key`). */
  registerRp(rpId: string, signer: Address): void {
    this.rpSigners.set(rpId, signer);
  }

  get url(): string {
    const address = this.server?.address() as AddressInfo | undefined;
    if (address === undefined) throw new Error("fake World is not listening");
    return `http://127.0.0.1:${String(address.port)}`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const match = /^\/api\/v4\/verify\/([^/?]+)$/.exec(req.url ?? "");
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (match === null) return send(404, { success: false, code: "not_found" });
        if (req.method !== "POST") return send(405, { success: false, code: "method_not_allowed" });
        const rpId = decodeURIComponent(match[1] as string);
        let body: unknown;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return send(400, { success: false, code: "invalid_request" });
        }
        this.verifyCalls.push({ rpId, body });
        if (this.mode === "down") return send(503, { error: "service unavailable" });
        if (this.mode === "rate-limited") {
          return send(429, { success: false, code: "rate_limited", detail: "slow down" });
        }
        if (this.mode === "verifier-error") {
          // World's OpenAPI 400 example (VerifyV4ErrorResponse), plus a second
          // result with no usable code, as a malformed entry would arrive.
          return send(400, {
            success: false,
            code: "all_verifications_failed",
            detail: "All proof verifications failed.",
            results: [
              {
                identifier: "orb",
                success: false,
                code: "verification_error",
                detail: "On-chain proof verification failed.",
              },
              { identifier: "orb", success: false, code: null },
            ],
          });
        }
        if (this.mode === "hang") {
          const release = () => res.destroy();
          this.hanging.add(release);
          return;
        }
        const result = body as FakeIdkitResult;
        const keys = (value: unknown) => Object.keys(value as object).join(",");
        if (
          keys(result) !== RESULT_KEYS.join(",") ||
          !Array.isArray(result.responses) ||
          result.responses.some((response) => keys(response) !== RESPONSE_KEYS.join(","))
        ) {
          return send(400, { success: false, code: "unexpected_field" });
        }
        const proof = result.responses?.[0]?.proof;
        const minted = proof === undefined ? undefined : this.minted.get(proof);
        if (
          minted === undefined ||
          minted.rpId !== rpId ||
          minted.result !== JSON.stringify(body)
        ) {
          return send(400, { success: false, code: "invalid_proof", detail: "not verified" });
        }
        if (!minted.rpSignatureValid) {
          return send(400, { success: false, code: "invalid_rp_signature" });
        }
        // World's documented VerifyV4SuccessResponse: results required, nullifier a string.
        const sent = result.responses[0]?.nullifier as string;
        const nullifier =
          this.mode === "other-nullifier"
            ? `0x${"11".repeat(31)}`
            : this.mode === "decimal-nullifier"
              ? BigInt(sent).toString()
              : sent;
        const answer = () =>
          send(200, {
            success: true,
            action: result.action,
            ...(this.mode === "results-nullifier-only" ? {} : { nullifier }),
            created_at: new Date().toISOString(),
            environment: this.mode === "other-environment" ? "production" : result.environment,
            results: [{ identifier: "orb", success: true, nullifier }],
          });
        const delay = this.delays.shift() ?? this.delayMs;
        if (delay > 0) {
          setTimeout(answer, delay);
          return;
        }
        return answer();
      });
    });
    await new Promise<void>((done) => this.server?.listen(0, "127.0.0.1", done));
  }

  async stop(): Promise<void> {
    for (const release of this.hanging) release();
    this.hanging.clear();
    const server = this.server;
    if (server === undefined) return;
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }

  /**
   * World App answering `IDKit.request({ app_id, action, rp_context,
   * environment }).preset(orbLegacy({ signal }))` for the human `human`.
   * Refuses a context whose RP signature does not recover to the registered
   * signer (`invalid_rp_signature`), unless `acceptBadRpSignature` (a broken
   * app: World's verify API then refuses the result).
   */
  async prove(params: {
    action: string;
    rpContext: FakeRpContext;
    signal: string;
    human: string;
    environment?: string;
    acceptBadRpSignature?: boolean;
  }): Promise<FakeIdkitResult> {
    const { rpContext } = params;
    const registered = this.rpSigners.get(rpContext.rp_id);
    const message = computeRpSignatureMessage(
      Uint8Array.from(Buffer.from(rpContext.nonce.slice(2), "hex")),
      rpContext.created_at,
      rpContext.expires_at,
      params.action,
    );
    let recovered: Address | undefined;
    try {
      recovered = await recoverMessageAddress({
        message: { raw: message },
        signature: rpContext.signature as `0x${string}`,
      });
    } catch {
      recovered = undefined;
    }
    const now = Math.floor(Date.now() / 1_000);
    const rpSignatureValid =
      registered !== undefined &&
      recovered === registered &&
      rpContext.expires_at >= now &&
      rpContext.created_at <= now + 60;
    if (!rpSignatureValid && params.acceptBadRpSignature !== true) {
      throw new Error("invalid_rp_signature");
    }
    // Same human, app and action: same nullifier (World ID 3.0 scoping).
    const nullifier = `0x${(
      BigInt(keccak256(stringToBytes(`${params.human}|${this.appId}|${params.action}`))) >> 8n
    )
      .toString(16)
      .padStart(64, "0")}`;
    const result: FakeIdkitResult = {
      protocol_version: "3.0",
      nonce: rpContext.nonce,
      action: params.action,
      environment: params.environment ?? this.environment,
      responses: [
        {
          identifier: "orb",
          signal_hash: hashSignal(params.signal),
          proof: bytesToHex(randomBytes(256)),
          merkle_root: bytesToHex(randomBytes(31)),
          nullifier,
        },
      ],
    };
    this.minted.set(result.responses[0]?.proof as string, {
      rpId: rpContext.rp_id,
      result: JSON.stringify(result),
      rpSignatureValid,
    });
    return result;
  }
}
