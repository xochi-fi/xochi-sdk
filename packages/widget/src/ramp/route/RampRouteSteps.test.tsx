// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RampAction } from "@xochi/client";
import { moneyAmount, RampRouteSteps, type RampRouteStepsProps } from "./RampRouteSteps.js";
import { routeHarness, ROUTE_RECEIVED } from "../../test/routePort.js";

type Harness = Awaited<ReturnType<typeof routeHarness>>;
const RAIL = { id: "revolut", label: "Revolut" };
const noop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

let settled = Promise.resolve();
/** The card over the real ramp client and an in-memory route. */
function Route({ h, ...props }: { h: Harness } & Partial<RampRouteStepsProps>) {
  const [snapshot, setSnapshot] = useState(h.snapshot);
  const [pending, setPending] = useState<RampAction>();
  async function run(action: RampAction) {
    setPending(action);
    const context = () => ({
      expected_revision: snapshot.revision,
      idempotency_key: crypto.randomUUID(),
    });
    const offered = snapshot.xochi
      ? snapshot
      : await h.client.offerRoute(snapshot.operation_id, context());
    setSnapshot(
      await h.client.recover(offered.operation_id, "xochi", action, {
        ...context(),
        expected_revision: offered.revision,
      }),
    );
    setPending(undefined);
  }
  const preview = h.leg.preview(snapshot.operation_id);
  return (
    <RampRouteSteps
      mode="Public"
      form={<input aria-label="Move to" />}
      formReady
      {...props}
      snapshot={snapshot}
      rail={RAIL}
      received={ROUTE_RECEIVED}
      target={{ symbol: "USDT", chainId: 1, amount: preview && moneyAmount(preview.receive) }}
      preview={preview}
      pending={pending}
      onAction={(action) => {
        settled = run(action);
      }}
    />
  );
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(button(name));
    await settled;
  });
};
const card = () => screen.getByRole("region", { name: "Move" });

it("shows nothing until the purchase is confirmed and no longer held", async () => {
  const h = await routeHarness();
  const props = { rail: RAIL, received: ROUTE_RECEIVED, mode: "Public" as const, onAction: noop };
  const view = render(
    <RampRouteSteps
      {...props}
      snapshot={{
        ...h.snapshot,
        peer: { name: "peer", state: "processing", recoverable: false, payout_state: "held" },
      }}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(
    <RampRouteSteps
      {...props}
      snapshot={{ ...h.snapshot, peer: { name: "peer", state: "in_doubt", recoverable: true } }}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(<RampRouteSteps {...props} snapshot={h.snapshot} />);
  expect(card().textContent).toContain("25 USDC bought");
  expect(button("Get quote")).toBeTruthy();
  expect(h.driver.quotes).toBe(0);
});

it("quotes on one tap, moves on the next, and counts the quote down", async () => {
  const h = await routeHarness();
  render(<Route h={h} onDone={noop} transaction={{ chainId: 1, hash: `0x${"ab".repeat(32)}` }} />);
  await click("Get quote");
  expect(card().textContent).toContain("24.5");
  expect(card().textContent).toContain("0:30");
  expect(screen.getByText("Exact amount or full refund.")).toBeTruthy();
  expect(h.driver.executions).toBe(0);
  await click("Confirm move");
  expect(screen.getByRole("status").textContent).toContain("24.5 USDT received");
  expect(screen.getByRole("link", { name: /View transaction/ })).toBeTruthy();
  expect(button("New purchase")).toBeTruthy();
  expect(h.driver.executions).toBe(1);
  expect(h.peer.calls).toBe(0);
});

it("folds the form after a failed quote, says where the USDC is, and retries", async () => {
  const h = await routeHarness();
  h.driver.failQuote = true;
  render(<Route h={h} mode="Stealth" recipientValue={`st:eth:0x${"02".repeat(66)}`} />);
  expect(screen.getByLabelText("Move to")).toBeTruthy();
  await click("Get quote");
  expect(screen.getByRole("alert").textContent).toBe("Move failed");
  expect(card().textContent).toContain("25 USDC in wallet");
  expect(screen.queryByLabelText("Move to")).toBeNull();
  // The mode and the recipient the retry will use stay on the card.
  expect(card().querySelector(".mode-tag")?.textContent).toContain("Stealth");
  expect(screen.getByTitle(`st:eth:0x${"02".repeat(66)}`)).toBeTruthy();
  fireEvent.click(button("Edit"));
  expect(screen.getByLabelText("Move to")).toBeTruthy();
  h.driver.failQuote = false;
  await click("New quote");
  expect(h.driver.quotes).toBe(2);
  expect(h.driver.executions).toBe(0);
  await click("Confirm move");
  expect(h.driver.executions).toBe(1);
  expect(h.peer.calls).toBe(0);
});

it("keeps the USDC in the wallet on request, and calls nothing", async () => {
  const h = await routeHarness();
  render(<Route h={h} />);
  await click("Keep USDC");
  expect(screen.getByRole("status").textContent).toContain("25 USDC in wallet");
  expect(h.driver.quotes + h.driver.executions + h.peer.calls).toBe(0);
});

it("never confirms an expired quote; it offers a new one", async () => {
  const h = await routeHarness();
  render(<Route h={h} />);
  await click("Get quote");
  await act(async () => {
    vi.advanceTimersByTime(30_001);
    h.driver.now += 30_001;
  });
  expect(screen.queryByRole("button", { name: "Confirm move" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Quote expired");
  await click("New quote");
  expect(button("Confirm move").disabled).toBe(false);
  expect(h.driver.quotes).toBe(2);
  expect(h.driver.executions).toBe(0);
});

it("offers only a check when funds may have moved", async () => {
  const h = await routeHarness();
  h.driver.result = {
    name: "xochi",
    state: "in_doubt",
    recoverable: true,
    failure_code: "xochi_in_doubt",
  };
  render(<Route h={h} />);
  await click("Get quote");
  await click("Confirm move");
  expect(screen.getByRole("alert").textContent).toBe("25 USDC may have moved");
  expect(card().textContent).not.toContain("in wallet");
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Check status"]);
  await click("Check status");
  expect(h.driver.polls).toBe(1);
  expect(h.driver.executions).toBe(1);
  expect(h.driver.quotes).toBe(1);
});

it("ends a Stealth move on the claim, without linking its payment", async () => {
  const h = await routeHarness();
  const onOpen = vi.fn();
  render(<Route h={h} mode="Stealth" claim={{ onOpen }} onDone={noop} />);
  await click("Get quote");
  await click("Confirm move");
  expect(screen.getByRole("status").textContent).toContain("24.5 USDT to claim");
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(button("Open Claim"));
  expect(onOpen).toHaveBeenCalledOnce();
});
