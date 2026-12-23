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
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { createXochiClient, trustedStealthChains } from "./index.js";

/** A server-signed claim path: `/xochi/claim` or the Worker's bare `/api/stealth/claim`. */
const SERVER_SIGNED_CLAIM = /\/(?:xochi|api\/stealth)\/claim(?![\w/-])/;
const CLIENT_SIGNED_CLAIM = new Set(["/api/stealth/claim/prepare", "/api/stealth/claim/submit"]);

/**
 * A string or template fragment that could build a server-signed claim path:
 * a `/claim` path segment not followed by `/prepare` or `/submit` (`"/xochi/claim"`,
 * `"/claim?x"`), or a fragment ending in a claim path's prefix, which a
 * concatenation, join or template would complete (`"/xochi/" + "claim"`,
 * `["/xochi", "claim"].join("/")`, `` `/api/stealth/${p}` ``).
 */
const CLAIM_FRAGMENT =
  /\/claim(?=$|[/?#])(?!\/(?:prepare|submit)(?=$|[/?#]))|\/(?:xochi|api\/stealth)\/?$/;

/** Every string literal and template fragment in a source file, with its line. */
function stringFragments(path: string): { text: string; line: number }[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const out: { text: string; line: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      out.push({ text: node.text, line });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function fragmentsOf(code: string): string[] {
  const source = ts.createSourceFile("x.ts", code, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      out.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const flagged = (code: string): boolean => fragmentsOf(code).some((t) => CLAIM_FRAGMENT.test(t));

/** Every chain the client scans and claims on, plus chains it must never treat differently. */
const CHAINS = [...new Set([...trustedStealthChains(), 42161, 10, 137, 1, 8453])];
/** The chains Riddler still serves the server-signed `/xochi/claim` on. */
const SERVER_SIGN_CHAINS = new Set([1, 8453]);

/**
 * A Worker that answers like Riddler does per chain: prepare echoes the chain it
 * was asked for, and a server-signed claim is refused (410) off 8453 and 1 and
 * recorded as reached on every chain.
 */
function riddlerLikeWorker() {
  const reached: { path: string; chainId: unknown }[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    reached.push({ path, chainId: body.chainId });
    const reply = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (SERVER_SIGNED_CLAIM.test(path)) {
      return SERVER_SIGN_CHAINS.has(Number(body.chainId))
        ? reply(200, { success: true, txHash: "0x01" })
        : reply(410, { success: false, error: "server_sign_chain_refused" });
    }
    if (path === "/api/stealth/claim/prepare") {
      return reply(200, { success: true, userOpHash: "0x01", chainId: body.chainId });
    }
    if (path === "/api/stealth/claim/submit") return reply(200, { success: true, txHash: "0x02" });
    return reply(404, { success: false });
  };
  return { fetch, reached };
}

describe("stealth claim endpoints", () => {
  it("recognises the server-signed paths and only those", () => {
    expect(SERVER_SIGNED_CLAIM.test("/xochi/claim")).toBe(true);
    expect(SERVER_SIGNED_CLAIM.test("https://w.test/api/stealth/claim?chainId=42161")).toBe(true);
    expect(SERVER_SIGNED_CLAIM.test("/xochi/claim/prepare")).toBe(false);
    expect(SERVER_SIGNED_CLAIM.test("/api/stealth/claim/submit")).toBe(false);
  });

  it("flags a claim path however the source spells it", () => {
    expect(flagged('send("/xochi/claim", body)')).toBe(true);
    expect(flagged('send("/xochi/" + "claim", body)')).toBe(true);
    expect(flagged('send(["/xochi", "claim"].join("/"), body)')).toBe(true);
    expect(flagged("send(`/api/stealth/${'claim'}`, body)")).toBe(true);
    expect(flagged("const p = `${base}/api/stealth/claim?c=${id}`;")).toBe(true);
    expect(flagged('send("/api/stealth/claim/prepare", body)')).toBe(false);
    expect(flagged('send("/api/stealth/claim/submit", body)')).toBe(false);
    expect(flagged('send("/api/stealth/announcements", body)')).toBe(false);
    expect(flagged('const e = "claim_pending";')).toBe(false);
    expect(flagged('const kind = "claim";')).toBe(false);
    expect(flagged('const venue = "xochi";')).toBe(false);
    expect(flagged('export * from "./claim.js";')).toBe(false);
    expect(flagged("// the server-signed /xochi/claim is refused")).toBe(false);
  });

  it("covers Arbitrum One, Polygon and Robinhood among the claim chains", () => {
    expect(trustedStealthChains()).toEqual(expect.arrayContaining([42161, 137, 4663]));
  });

  it("the stub refuses a server-signed claim off 8453 and 1, as Riddler does", async () => {
    const { fetch } = riddlerLikeWorker();
    const post = (chainId: number) =>
      fetch("https://api.example.test/xochi/claim", {
        method: "POST",
        body: JSON.stringify({ chainId }),
      });
    expect((await post(42161)).status).toBe(410);
    expect((await post(10)).status).toBe(410);
    expect((await post(8453)).status).toBe(200);
  });

  it.each(CHAINS)("claims on chain %i through prepare and submit only", async (chainId) => {
    const { fetch, reached } = riddlerLikeWorker();
    const c = createXochiClient({
      baseUrl: "https://api.example.test/",
      fetch,
      retry: { baseDelayMs: 0 },
    });
    const prepared = await c.prepareStealthClaim({
      counterfactualAddress: "0xC",
      recipientAddress: "0xR",
      chainId,
    });
    // The prepare is bound to this chain and served for it.
    expect(prepared).toMatchObject({ ok: true, data: { chainId } });
    expect(await c.submitStealthClaim({ userOpHash: "0x01", signature: "0x02" })).toMatchObject({
      ok: true,
    });
    expect(reached).toEqual([
      { path: "/api/stealth/claim/prepare", chainId },
      { path: "/api/stealth/claim/submit", chainId: undefined },
    ]);
    for (const { path } of reached) expect(CLIENT_SIGNED_CLAIM.has(path)).toBe(true);
  });

  // Every string and template fragment in the shipped source, so a server-signed
  // path built by concatenation, join or a template is caught too.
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
          for (const { text, line } of stringFragments(path)) {
            if (CLAIM_FRAGMENT.test(text))
              offenders.push(`${path}:${line} ${JSON.stringify(text)}`);
          }
        }
      }
    };
    walk(root);
    expect(scanned.some((path) => path.endsWith("transport/client.ts"))).toBe(true);
    expect(offenders).toEqual([]);
  });
});
