/**
 * One-line JSON logs on stdout (`level`, `event`, fields).
 *
 * Wallet addresses and client IPs are logged only as pseudonymous references:
 * `holderRef` / `ipRef` are the first 12 hex digits of an HMAC-SHA256 keyed
 * with the state directory's `log-salt`, enough to correlate one holder's or
 * one client's requests across lines and restarts, not to recover the address
 * without the salt. Request bodies, signatures, secrets and Merkle paths are
 * never logged. Published roots and transaction hashes are public on-chain and
 * are logged as they are.
 */

import { createHmac } from "node:crypto";

export type LogLevel = "info" | "warn" | "error";
export type LogFields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
  holderRef(address: string): string;
  ipRef(ip: string): string;
}

/** An error and its causes as one line, without stack traces. */
export function formatError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) {
      const short = (current as Error & { shortMessage?: unknown }).shortMessage;
      parts.push(`${current.name}: ${typeof short === "string" ? short : current.message}`);
      current = current.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join(" <- ");
}

export function createLogger(salt: Buffer, write: (line: string) => void = console.log): Logger {
  const ref = (kind: string, value: string): string =>
    createHmac("sha256", salt).update(`${kind}:${value}`).digest("hex").slice(0, 12);
  return {
    log(level, event, fields = {}) {
      write(JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields }));
    },
    holderRef: (address) => ref("holder", address.toLowerCase()),
    ipRef: (ip) => ref("ip", ip),
  };
}
