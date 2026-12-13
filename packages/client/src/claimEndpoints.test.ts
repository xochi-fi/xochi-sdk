/**
 * Stealth claims are client-signed: `claim/prepare` serves the operation, the
 * stealth key signs it locally, `claim/submit` relays the signature. The
 * server-signed `/xochi/claim` must never be reached. Riddler refuses it off
 * 8453 and 1 (410 `server_sign_chain_refused`), and it fails the local-signing
 * rule on every chain, so no chain this client claims on may route there.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createXochiClient, trustedStealthChains } from "./index.js";

/** A server-signed claim path: `/xochi/claim` or the Worker's bare `/api/stealth/claim`. */
const SERVER_SIGNED_CLAIM = /\/(?:xochi|api\/stealth)\/claim(?![\w/-])/;
/** The same path inside a string or template literal, so prose that names it is not code that calls it. */
const SERVER_SIGNED_CLAIM_LITERAL =
  /["'`][^"'`\n]*\/(?:xochi|api\/stealth)\/claim(?![\w/-])[^"'`\n]*["'`]/;
const CLIENT_SIGNED_CLAIM = new Set(["/api/stealth/claim/prepare", "/api/stealth/claim/submit"]);

/** Every chain the client scans and claims on, plus chains it must never treat differently. */
const CHAINS = [...new Set([...trustedStealthChains(), 42161, 10, 137, 1, 8453])];

describe("stealth claim endpoints", () => {
  it("recognises the server-signed paths and only those", () => {
    expect(SERVER_SIGNED_CLAIM.test("/xochi/claim")).toBe(true);
    expect(SERVER_SIGNED_CLAIM.test("https://w.test/api/stealth/claim?chainId=42161")).toBe(true);
    expect(SERVER_SIGNED_CLAIM.test("/xochi/claim/prepare")).toBe(false);
    expect(SERVER_SIGNED_CLAIM.test("/api/stealth/claim/submit")).toBe(false);
    expect(SERVER_SIGNED_CLAIM_LITERAL.test('send("/xochi/claim", body)')).toBe(true);
    expect(SERVER_SIGNED_CLAIM_LITERAL.test("const p = `${base}/api/stealth/claim`;")).toBe(true);
    expect(SERVER_SIGNED_CLAIM_LITERAL.test('send("/api/stealth/claim/prepare", body)')).toBe(
      false,
    );
    expect(SERVER_SIGNED_CLAIM_LITERAL.test("// the server-signed /xochi/claim is refused")).toBe(
      false,
    );
  });

  it("covers Arbitrum One among the claim chains", () => {
    expect(trustedStealthChains()).toContain(42161);
  });

  it.each(CHAINS)("claims on chain %i through prepare and submit only", async (chainId) => {
    const urls: string[] = [];
    const c = createXochiClient({
      baseUrl: "https://api.example.test/",
      fetch: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ success: true, userOpHash: "0x01", chainId }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
      retry: { baseDelayMs: 0 },
    });
    await c.prepareStealthClaim({ counterfactualAddress: "0xC", recipientAddress: "0xR", chainId });
    await c.submitStealthClaim({ userOpHash: "0x01", signature: "0x02" });
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect(url).not.toMatch(SERVER_SIGNED_CLAIM);
      expect(CLIENT_SIGNED_CLAIM.has(new URL(url).pathname)).toBe(true);
    }
  });

  // The transport has no server-signed claim method today; this keeps one from
  // arriving through any other source file in the package.
  it("names no server-signed claim path in the shipped source", () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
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
    expect(scanned.some((path) => path.endsWith("transport/client.ts"))).toBe(true);
    expect(offenders).toEqual([]);
  });
});
