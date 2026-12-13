// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { toDiagFailureEvent, type XochiWidgetEvent } from "@xochi/widget-lib";

const sent: XochiWidgetEvent[] = [];
vi.mock("../../lib/hostBridge.js", () => ({
  hostBridge: {
    peerExtension: () => null,
    onPeerExtension: () => () => {},
    emit: (event: XochiWidgetEvent) => {
      if (event.name === "diag:failure" && toDiagFailureEvent(event) === null)
        throw new TypeError("refused");
      sent.push(event);
    },
  },
}));

const { ResumeOnramp } = await import("./ResumeOnramp.js");
type Summary = Parameters<typeof ResumeOnramp>[0]["summary"];

const ACCOUNT = "0x1111111111111111111111111111111111111111";

/** A summary handed to the view in memory: an unsubmitted one is never stored. */
function seed(expired: boolean): Summary {
  const at = new Date().toISOString();
  return {
    operation_id: "op_diag",
    direction: "onramp",
    wallet: ACCOUNT,
    rail: { id: "revolut", label: "revolut" },
    pay: { asset: { kind: "fiat", currency: "USD", decimals: 6 }, atomic: "6304792" as never },
    receive: {
      asset: {
        kind: "crypto",
        chain_id: "eip155:8453",
        asset_id: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        symbol: "USDC",
        decimals: 6,
      },
      atomic: "6000000" as never,
    },
    quote_expires_at: new Date(Date.now() + (expired ? -1 : 600_000)).toISOString(),
    submitted: false,
    state: "quoted",
    terminal: false,
    created_at: at,
    updated_at: at,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  sent.length = 0;
});
afterEach(cleanup);

it("reports a shown unsubmitted purchase once, by code only", () => {
  const summary = seed(false);
  const view = render(<ResumeOnramp summary={summary} connected={ACCOUNT} />);
  view.rerender(<ResumeOnramp summary={summary} connected={ACCOUNT} />);
  const diag = sent.filter((e) => e.name === "diag:failure");
  expect(diag).toEqual([
    { name: "diag:failure", kind: "stuck", flow: "buy", stage: "resume", code: "not_submitted" },
  ]);
  expect(JSON.stringify(diag)).not.toMatch(/0x|6304792|6000000|revolut|op_diag/);
});

it("names an expired quote, and reports nothing while the view is hidden", () => {
  const summary = seed(true);
  const view = render(<ResumeOnramp summary={summary} connected={ACCOUNT} visible={false} />);
  expect(sent.filter((e) => e.name === "diag:failure")).toEqual([]);
  view.rerender(<ResumeOnramp summary={summary} connected={ACCOUNT} visible />);
  expect(sent.filter((e) => e.name === "diag:failure")).toMatchObject([{ code: "quote_expired" }]);
});
