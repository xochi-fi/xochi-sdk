/**
 * HTTP surface: `GET /healthz`, `GET /metrics`, `POST /credentials` and, when
 * signal providers are configured, `POST /compliance-signals`; on a World ID
 * instance also `POST /world-id/rp-context` and `POST /world-id/credentials`
 * (each with its CORS preflight).
 *
 * - CORS answers only the configured browser origins (`ISSUER_CORS_ORIGINS`),
 *   echoing the request's `Origin`; a request carrying any other `Origin` is
 *   refused (403) before its body is read. Requests without `Origin`
 *   (servers, curl) are not browser requests and pass.
 * - Clients are keyed by address (IPv6 on its /64, `client-address.ts`):
 *   the socket peer on a loopback-only deployment, or, behind the proxy, only
 *   the header it sets (`ISSUER_CLIENT_IP_HEADER`, `cf-connecting-ip` behind
 *   Cloudflare); a request without a valid address there is refused (400).
 * - A client whose reject budget is spent gets 429 before its body is read;
 *   every other budget is spent only after the signature verifies
 *   (`issuer.ts`).
 * - `GET /metrics` serves Prometheus text (`metrics.ts`).
 * - Bodies are capped at 16 KB.
 * - Every refusal is the widget's version-1 refusal body (`request.ts`,
 *   `credentialRefusalBody`): a stable `code`, a reason, and for rate limits
 *   and a busy queue `retryAfterSeconds` plus the same `Retry-After` header.
 */

import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";

import type { IssuerConfig } from "./config.ts";
import { RequestRefused, type CredentialIssuer } from "./issuer.ts";
import { formatError, type Logger } from "./log.ts";
import { clientKey } from "./client-address.ts";
import { COMPLIANCE_SIGNALS_PATH } from "../../widget/src/credential/request.ts";
import {
  WORLD_ID_CREDENTIALS_PATH,
  WORLD_ID_RP_CONTEXT_PATH,
  issuerRefusalBody,
} from "./world-id/request.ts";

const MAX_BODY_BYTES = 16 * 1024;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new RequestRefused(413, "MALFORMED", "request too large");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    // The parser's message would echo client bytes; the status says enough.
    throw new RequestRefused(400, "MALFORMED", "body is not JSON");
  }
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: OutgoingHttpHeaders = {},
): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(status === 204 ? undefined : JSON.stringify(body));
}

export function createIssuerServer(
  config: IssuerConfig,
  issuer: CredentialIssuer,
  logger: Logger,
): Server {
  const allowedOrigins = new Set(config.corsOrigins);

  /**
   * The client's rate-limit key. Behind the proxy only its header counts: a
   * request without a valid address there did not come through the proxy and
   * is refused, never keyed on the proxy's own address.
   */
  const clientAddress = (req: IncomingMessage): string | null => {
    if (config.clientIpHeader === undefined) return clientKey(req.socket.remoteAddress ?? "");
    const value = req.headers[config.clientIpHeader];
    const first = (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim() ?? "";
    return clientKey(first);
  };

  const corsHeaders = (origin: string | undefined): OutgoingHttpHeaders =>
    origin !== undefined && allowedOrigins.has(origin)
      ? {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "600",
          // The widget shows the retry time; a cross-origin read needs this.
          "Access-Control-Expose-Headers": "Retry-After",
          Vary: "Origin",
        }
      : { Vary: "Origin" };

  const handleHealth = async (res: ServerResponse): Promise<void> => {
    // Concurrent: the signal daemons' short-timeout report never delays the 0x04 one.
    const [report, signalProviders, worldId] = await Promise.all([
      issuer.health(),
      issuer.signalHealth(),
      issuer.worldIdHealth(),
    ]);
    send(res, report.ok ? 200 : 503, {
      status: report.ok ? "ok" : "unavailable",
      checks: report.checks,
      chainId: config.deployment.chainId,
      providerId: config.providerId,
      publisher: issuer.publisher,
      credentialSigner: report.credentialSigner,
      holders: report.holders,
      maxHolders: report.maxHolders,
      ...(signalProviders === undefined ? {} : { signalProviders }),
      ...(worldId === undefined ? {} : { worldId }),
    });
  };

  const handleMetrics = (res: ServerResponse): void => {
    res.writeHead(200, {
      "Content-Type": "text/plain; version=0.0.4",
      "Cache-Control": "no-store",
    });
    res.end(issuer.metrics.render());
  };

  const refuse = (res: ServerResponse, error: RequestRefused, cors: OutgoingHttpHeaders) => {
    issuer.metrics.increment("xochi_issuer_requests_total", { status: String(error.status) });
    send(res, error.status, issuerRefusalBody(error.code, error.message, error.retryAfterSeconds), {
      ...cors,
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { "Retry-After": String(error.retryAfterSeconds) }),
    });
  };

  /** Every POST route (0x04, 0x09, World ID): same gate, own handler. */
  const handleSigned = async (
    req: IncomingMessage,
    res: ServerResponse,
    answer: (body: unknown, key: string, ipRef: string) => Promise<unknown>,
  ): Promise<void> => {
    const origin = req.headers.origin;
    const cors = corsHeaders(origin);
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      req.resume();
      refuse(res, new RequestRefused(403, "ORIGIN_NOT_ALLOWED", "origin not allowed"), cors);
      return;
    }
    if (req.method === "OPTIONS") {
      send(res, 204, null, cors);
      return;
    }
    const key = clientAddress(req);
    if (key === null) {
      req.resume();
      logger.log("warn", "no_client_address", {});
      refuse(
        res,
        new RequestRefused(400, "CLIENT_ADDRESS_MISSING", "missing client address"),
        cors,
      );
      return;
    }
    const ipRef = logger.ipRef(key);
    try {
      issuer.checkRejectBudget(key);
      let body: unknown;
      try {
        body = await readJson(req);
      } catch (error) {
        if (error instanceof RequestRefused) issuer.chargeReject(key);
        throw error;
      }
      const issued = await answer(body, key, ipRef);
      issuer.metrics.increment("xochi_issuer_requests_total", { status: "200" });
      send(res, 200, issued, cors);
    } catch (error) {
      if (!(error instanceof RequestRefused)) throw error;
      if (error.status === 429) req.resume();
      if (error.status < 500 && error.status !== 429) {
        logger.log("info", "request_refused", {
          status: error.status,
          code: error.code,
          reason: error.message,
          ipRef,
        });
      }
      refuse(res, error, cors);
    }
  };

  return createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    // Every refusal carries CORS for an allowed origin, so the widget can read its code.
    const cors = corsHeaders(req.headers.origin);
    const signedRoute = req.method === "POST" || req.method === "OPTIONS";
    const handled =
      req.method === "GET" && path === "/healthz"
        ? handleHealth(res)
        : req.method === "GET" && path === "/metrics"
          ? Promise.resolve(handleMetrics(res))
          : path === "/credentials" && signedRoute
            ? handleSigned(req, res, (body, key, ipRef) => issuer.handle(body, key, ipRef))
            : path === `/${COMPLIANCE_SIGNALS_PATH}` && signedRoute && issuer.signalsEnabled
              ? handleSigned(req, res, (body, key, ipRef) => issuer.handleSignals(body, key, ipRef))
              : path === `/${WORLD_ID_RP_CONTEXT_PATH}` && signedRoute && issuer.worldIdEnabled
                ? handleSigned(req, res, (body, key) => issuer.handleRpContext(body, key))
                : path === `/${WORLD_ID_CREDENTIALS_PATH}` && signedRoute && issuer.worldIdEnabled
                  ? handleSigned(req, res, (body, key, ipRef) =>
                      issuer.handleWorldId(body, key, ipRef),
                    )
                  : Promise.resolve(
                      send(res, 404, issuerRefusalBody("NOT_FOUND", "not found"), cors),
                    );
    handled.catch((error: unknown) => {
      logger.log("error", "request_failed", { path, error: formatError(error) });
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // An unexpected failure is still a coded refusal (INTERNAL), counted like any other.
      refuse(res, new RequestRefused(500, "INTERNAL", "internal error"), cors);
    });
  });
}
