/**
 * Records the order screens (`flowStates.tsx`), or holds them against their
 * fixture. `candidateDSweep.browser.test.tsx` audits the same markup in
 * Chromium: text size, contrast, 44 px targets, no sideways scroll.
 *
 * Clock times, countdowns, release days and generated ids are fixed first. Update with
 * `UPDATE_FIXTURES=1`.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import { intentAPI } from "../lib/intentAPI.js";
import { clearRecentFailures } from "../lib/recentFailures.js";
import { clearWalletSession } from "../lib/walletSession.js";
import { FLOW_STATES } from "./flowStates.js";

export function recordFlowStates(fixture: string, pick: (name: string) => boolean): void {
  const FIXTURE = join(process.cwd(), `src/test/fixtures/${fixture}.json`);

  const update = process.env.UPDATE_FIXTURES === "1";
  const stored = existsSync(FIXTURE)
    ? (JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, string>)
    : {};
  const captured: Record<string, string> = {};
  const realFetch = globalThis.fetch;

  const reset = () => {
    cleanup();
    clearWalletSession();
    clearRecentFailures();
    intentAPI.clearQuoteCache();
    window.localStorage.clear();
    window.history.replaceState({}, "", "/");
    globalThis.fetch = realFetch;
  };
  beforeEach(reset);
  afterEach(reset);
  afterAll(() => {
    if (update) writeFileSync(FIXTURE, `${JSON.stringify(captured, null, 2)}\n`);
  });

  /** The page as <body> holds it, with what the clock and the run decide fixed. */
  function shown(): string {
    const copy = document.body.cloneNode(true) as HTMLElement;
    for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
    for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
    // A payment QR encodes the run's random payee: its modules, not its size, vary.
    for (const path of Array.from(copy.querySelectorAll(".onramp-guide__qr path")))
      path.setAttribute("d", "M0 0h1v1H0z");
    for (const time of Array.from(copy.querySelectorAll("time"))) {
      time.setAttribute("datetime", "2026-06-01T12:00:00.000Z");
      if (/\d:\d\d/.test(time.textContent ?? "")) time.textContent = "Jun 1, 12:00 PM";
    }
    const ids = new Map<string, string>();
    return (
      copy.innerHTML
        // Peer's payee is a random synthetic handle.
        .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "synthetic-payee")
        .replace(/[0-9a-f]{8}-[0-9a-f]…[0-9a-f]{8}/g, "synthetic-…tic-payee")
        .replace(/_r_[0-9a-z]+_/g, (id) => {
          if (!ids.has(id)) ids.set(id, `id${ids.size}`);
          return ids.get(id)!;
        })
        // The half of the day a run falls in is not part of the screen: AM and PM both read PM.
        .replace(/\b\d{1,2}:\d\d\b(?!\.\d)(?:[ \u202f][AP]M\b)?/g, (time) =>
          /M$/.test(time) ? "0:20 PM" : "0:20",
        )
        .replace(/\b\d+ ?s\b(?=[^a-z"=-])/g, "20 s")
        // Counted in days from the run.
        .replace(/Est\. release [A-Z][a-z]{2} \d{1,2}\b/g, "Est. release Jan 7")
    );
  }

  it.each(Object.entries(FLOW_STATES).filter(([name]) => pick(name)))(
    "matches %s",
    async (name, open) => {
      await open();
      captured[name] = shown();
      if (!update) expect(captured[name]).toBe(stored[name]);
    },
  );
}
