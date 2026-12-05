/**
 * HTTP surface: `GET /healthz` and `POST /credentials` (with its CORS preflight).
 *
 * - CORS answers only the configured browser origins (`ISSUER_CORS_ORIGINS`),
 *   echoing the request's `Origin`; a request carrying any other `Origin` is
 *   refused (403) before its body is read. Requests without `Origin`
 *   (servers, curl) are not browser requests and pass.
 * - Each client IP has a request budget, spent before the body is read. The
 *   IP is the socket peer, or the header the TLS terminator sets
 *   (`ISSUER_CLIENT_IP_HEADER`, e.g. `cf-connecting-ip` behind Cloudflare).
 * - Bodies are capped at 16 KB.
 * - Error bodies are `{ "error": "<reason>" }`, the shape the widget reads.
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
import { SlidingWindowLimiter } from "./rate-limit.ts";

const MAX_BODY_BYTES = 16 * 1024;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new RequestRefused(413, "request too large");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    // The parser's message would echo client bytes; the status says enough.
    throw new RequestRefused(400, "body is not JSON");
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
  const ipLimiter = new SlidingWindowLimiter(
    config.rateLimits.perIp,
    config.rateLimits.windowSeconds * 1_000,
  );
  const allowedOrigins = new Set(config.corsOrigins);

  const clientIp = (req: IncomingMessage): string => {
    if (config.clientIpHeader !== undefined) {
      const value = req.headers[config.clientIpHeader];
      const first = (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim();
      if (first !== undefined && first !== "") return first;
    }
    return req.socket.remoteAddress ?? "unknown";
  };

  const corsHeaders = (origin: string | undefined): OutgoingHttpHeaders =>
    origin !== undefined && allowedOrigins.has(origin)
      ? {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "600",
          Vary: "Origin",
        }
      : { Vary: "Origin" };

  const handleHealth = async (res: ServerResponse): Promise<void> => {
    const report = await issuer.health();
    send(res, report.ok ? 200 : 503, {
      status: report.ok ? "ok" : "unavailable",
      checks: report.checks,
      chainId: config.deployment.chainId,
      providerId: config.providerId,
      publisher: issuer.publisher,
      credentialSigner: report.credentialSigner,
    });
  };

  const handleCredentials = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const origin = req.headers.origin;
    const cors = corsHeaders(origin);
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      send(res, 403, { error: "origin not allowed" }, cors);
      req.resume();
      return;
    }
    if (req.method === "OPTIONS") {
      send(res, 204, null, cors);
      return;
    }
    const ip = clientIp(req);
    const ipRef = logger.ipRef(ip);
    const budget = ipLimiter.take(ip, Date.now());
    if (!budget.allowed) {
      logger.log("warn", "rate_limited", { scope: "ip", ipRef });
      send(
        res,
        429,
        { error: "rate limited" },
        {
          ...cors,
          "Retry-After": String(budget.retryAfterSeconds),
        },
      );
      req.resume();
      return;
    }
    try {
      const issued = await issuer.submit(await readJson(req), ipRef);
      send(res, 200, issued, cors);
    } catch (error) {
      if (error instanceof RequestRefused) {
        if (error.status < 500 && error.status !== 429) {
          logger.log("info", "request_refused", {
            status: error.status,
            reason: error.message,
            ipRef,
          });
        }
        send(
          res,
          error.status,
          { error: error.message },
          {
            ...cors,
            ...(error.retryAfterSeconds === undefined
              ? {}
              : { "Retry-After": String(error.retryAfterSeconds) }),
          },
        );
        return;
      }
      throw error;
    }
  };

  return createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    const handled =
      req.method === "GET" && path === "/healthz"
        ? handleHealth(res)
        : path === "/credentials" && (req.method === "POST" || req.method === "OPTIONS")
          ? handleCredentials(req, res)
          : Promise.resolve(send(res, 404, { error: "not found" }));
    handled.catch((error: unknown) => {
      logger.log("error", "request_failed", { path, error: formatError(error) });
      if (!res.headersSent) send(res, 500, { error: "internal error" });
      else res.destroy();
    });
  });
}
