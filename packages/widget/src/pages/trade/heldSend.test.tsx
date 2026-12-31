// @vitest-environment jsdom

/** Send on a held row in Claims opens that payment's Send screen in Transfer > Stealth funds. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { CLAIM_COPY } from "../../components/StealthClaims.js";
import type { HeldPayment } from "../../lib/restealth.js";
import { markSent } from "../../lib/stealthSent.js";
import { heldId } from "../send/stealth/rows.js";
import { candidateD, sectionName } from "../../test/look.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, L1_STEALTH_CAPABILITIES, renderTrade } from "./harness.js";

const row = (amount: bigint, digit: string): HeldPayment => ({
  chainId: 8453,
  address: `0x${digit.repeat(40)}`,
  source: `0x${"9".repeat(40)}`,
  token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  amount,
});
const held = [
  row(3_000_000n, "1"),
  row(20_000_000n, "2"),
  { ...row(7n, "3"), token: `0x${"4".repeat(40)}` },
];

vi.mock("../../hooks/useStealthClaim.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../hooks/useStealthClaim.js")>();
  return {
    ...original,
    useStealthClaim: () => ({
      ...original.useStealthClaim(),
      held,
      keysReady: true,
      hasScanned: true,
    }),
  };
});

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

beforeEach(() => {
  const { capabilities, ...body } = (
    L1_STEALTH_CAPABILITIES as { body: { capabilities: Record<string, unknown> } }
  ).body;
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/capabilities": { body: { ...body, capabilities: { ...capabilities, heldMove: true } } },
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

const sendSecond = async () => {
  const region = within(await screen.findByRole("region", { name: CLAIM_COPY.held }, WAIT));
  fireEvent.click(region.getByRole("button", { name: "Send 20 USDC, Base" }));
};

it("opens the picked payment, once, and goes back to Claims", async () => {
  window.history.replaceState(null, "", "/embed?initialTab=claims");
  await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
  await screen.findByRole("region", { name: CLAIM_COPY.held }, WAIT);
  await sendSecond();

  expect(await screen.findByRole("heading", { name: "Send 20 USDC, Base" }, WAIT)).toBeTruthy();
  expect(
    screen
      .getByRole("tab", { name: new RegExp(`^${sectionName("Transfer")}`) })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.getByRole("button", { name: "Stealth funds", pressed: true })).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${sectionName("Activity")}`) }));
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${sectionName("Transfer")}`) }));
  expect(screen.queryByRole("heading", { name: "Send 20 USDC, Base" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send 20 USDC, Base" })).toBeTruthy();

  if (candidateD())
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${sectionName("Claims")}`) }));
  else fireEvent.click(screen.getByRole("button", { name: "Receive" }));
  await sendSecond();
  expect(screen.getByRole("heading", { name: "Send 20 USDC, Base" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("region", { name: CLAIM_COPY.held })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Stealth funds" }));
});

it("shows a sent payment as Sending, and no Send for a token it doesn't know", async () => {
  markSent(heldId(held[1]!), {});
  window.history.replaceState(null, "", "/embed?initialTab=claims");
  await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
  const region = within(await screen.findByRole("region", { name: CLAIM_COPY.held }, WAIT));
  expect(await region.findByRole("button", { name: "Send 3 USDC, Base" }, WAIT)).toBeTruthy();
  expect(region.getAllByRole("listitem")).toHaveLength(3);
  expect(region.getAllByRole("button", { name: /^Send/ })).toHaveLength(1);
  expect(region.getByText("Sending")).toBeTruthy();
});
