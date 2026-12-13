/**
 * The widget claims stealth payouts client-signed only: `claim/prepare`, sign
 * locally, `claim/submit`. Riddler refuses the server-signed `/xochi/claim` off
 * 8453 and 1 (410 `server_sign_chain_refused`), and it fails the local-signing
 * rule on every chain, so no source file may name it (or the Worker's bare
 * `/api/stealth/claim`) as a request path. The behaviour on Arbitrum One is held
 * by `useStealthClaim.authority.test.tsx`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** A server-signed claim path inside a string or template literal. */
const SERVER_SIGNED_CLAIM_LITERAL =
  /["'`][^"'`\n]*\/(?:xochi|api\/stealth)\/claim(?![\w/-])[^"'`\n]*["'`]/;

describe("stealth claim endpoints in the widget source", () => {
  it("recognises the server-signed paths and only those", () => {
    expect(SERVER_SIGNED_CLAIM_LITERAL.test('apiPost("/xochi/claim", body)')).toBe(true);
    expect(SERVER_SIGNED_CLAIM_LITERAL.test("apiPost(`/api/stealth/claim?c=${id}`)")).toBe(true);
    expect(SERVER_SIGNED_CLAIM_LITERAL.test('apiPost("/api/stealth/claim/prepare", b)')).toBe(
      false,
    );
    expect(SERVER_SIGNED_CLAIM_LITERAL.test("// never /xochi/claim")).toBe(false);
  });

  it("names no server-signed claim path", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const offenders: string[] = [];
    const scanned: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          scanned.push(path);
          readFileSync(path, "utf8")
            .split("\n")
            .forEach((line, i) => {
              if (SERVER_SIGNED_CLAIM_LITERAL.test(line)) offenders.push(`${path}:${i + 1}`);
            });
        }
      }
    };
    walk(root);
    expect(scanned.some((path) => path.endsWith("hooks/useStealthClaim.ts"))).toBe(true);
    expect(offenders).toEqual([]);
  });
});
