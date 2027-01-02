/**
 * The widget claims stealth payouts client-signed only: `claim/prepare`, sign
 * locally, `claim/submit`. Riddler refuses the server-signed `/xochi/claim` off
 * 8453 and 1 (410 `server_sign_chain_refused`), and it fails the local-signing
 * rule on every chain, so no source file may build it (or the Worker's bare
 * `/api/stealth/claim`) as a request path, however it is spelled. The held move
 * (`claim/held/prepare`, `claim/held/submit`) is client-signed the same way,
 * as is what `claim/held/cashout/prepare` builds. The behaviour
 * on Arbitrum One is held by `useStealthClaim.authority.test.tsx`; the same scan
 * over `@xochi/client` is its `src/claimEndpoints.test.ts`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A string or template fragment that could build a server-signed claim path:
 * a `/claim` path segment not followed by a client-signed route, or a fragment
 * ending in a claim path's prefix (`/xochi`, `/api/stealth`), which a
 * concatenation, join or template would complete.
 */
const CLAIM_FRAGMENT =
  /\/claim(?=$|[/?#])(?!\/(?:(?:held\/)?(?:prepare|submit)|held\/cashout\/prepare)(?=$|[/?#]))|\/(?:xochi|api\/stealth)\/?$/;

/** Every string literal and template fragment in a source, with its line. */
function stringFragments(fileName: string, code: string): { text: string; line: number }[] {
  const source = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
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

const flagged = (code: string): boolean =>
  stringFragments("x.tsx", code).some(({ text }) => CLAIM_FRAGMENT.test(text));

describe("stealth claim endpoints in the widget source", () => {
  it("flags a claim path however the source spells it", () => {
    expect(flagged('apiPost("/xochi/claim", body)')).toBe(true);
    expect(flagged('apiPost("/xochi/" + "claim", body)')).toBe(true);
    expect(flagged('apiPost(["/api/stealth", "claim"].join("/"), body)')).toBe(true);
    expect(flagged("apiPost(`/api/stealth/${'claim'}`, body)")).toBe(true);
    expect(flagged("apiPost(`/api/stealth/claim?c=${id}`)")).toBe(true);
    expect(flagged('apiPost("/api/stealth/claim/prepare", b)')).toBe(false);
    expect(flagged('const ENDPOINT = "/api/stealth/claim/submit";')).toBe(false);
    expect(flagged('const HELD = "/api/stealth/claim/held/prepare";')).toBe(false);
    expect(flagged('const SALE = "/api/stealth/claim/held/cashout/prepare";')).toBe(false);
    expect(flagged('apiPost("/api/stealth/claim/held/cashout", b)')).toBe(true);
    expect(flagged('apiPost("/api/stealth/claim/held", b)')).toBe(true);
    expect(flagged("apiGet(`/api/stealth/announcements?${params}`)")).toBe(false);
    expect(flagged('const kind = "claim";')).toBe(false);
    expect(flagged("// never /xochi/claim")).toBe(false);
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
          for (const { text, line } of stringFragments(path, readFileSync(path, "utf8"))) {
            if (CLAIM_FRAGMENT.test(text))
              offenders.push(`${path}:${line} ${JSON.stringify(text)}`);
          }
        }
      }
    };
    walk(root);
    expect(scanned.some((path) => path.endsWith("hooks/useStealthClaim.ts"))).toBe(true);
    expect(offenders).toEqual([]);
  });
});
