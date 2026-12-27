// @vitest-environment jsdom

/** The Wrap modal's slider: from 0 to the exact balance; the balance itself is only text. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { WrapModal } from "./WrapModal.js";
import { apiStub, renderTrade } from "../pages/trade/harness.js";
import { WAIT, testBudget } from "../test/waitBudget.js";

/** 1 ETH beside the harness's own token balance. */
vi.mock("../hooks/usePublicBalances.js", async (original) => {
  const { usePublicBalances } = await original<typeof import("../hooks/usePublicBalances.js")>();
  return {
    usePublicBalances: () => {
      const read = usePublicBalances();
      return {
        ...read,
        readBalanceOf: (...[chain, token]: Parameters<typeof read.readBalanceOf>) =>
          token === "native" ? 10n ** 18n : read.readBalanceOf(chain, token),
      };
    },
  };
});

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 1 }) });

beforeEach(() => {
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("unwraps up to every last wei", async () => {
  await renderTrade(<WrapModal open unwrapOnly onClose={() => undefined} />, {
    connected: true,
    walletChainId: 8453,
    tokenBalance: 1_234_567_890_123_456_789n,
  });
  const slider = await screen.findByRole<HTMLInputElement>("slider", {}, WAIT);
  const amount = screen.getByLabelText<HTMLInputElement>("Unwrap amount");
  fireEvent.change(slider, { target: { value: slider.max } });
  expect(amount.value).toBe("1.234567890123456789");
  fireEvent.change(slider, { target: { value: "1" } });
  expect(amount.value).toBe("0.01");
  fireEvent.change(amount, { target: { value: "5" } });
  expect(slider.value).toBe(slider.max);
  expect(screen.queryByRole("button", { name: /1\.234568 WETH/ })).toBeNull();
});

it("wraps up to the balance less the gas it leaves", async () => {
  await renderTrade(<WrapModal open onClose={() => undefined} />, {
    connected: true,
    walletChainId: 8453,
  });
  const slider = await screen.findByRole<HTMLInputElement>("slider", {}, WAIT);
  fireEvent.change(slider, { target: { value: slider.max } });
  expect(screen.getByLabelText<HTMLInputElement>("Wrap amount").value).toBe("0.9995");
});

it("puts the typed text back when a drag turns out to scroll", async () => {
  await renderTrade(<WrapModal open onClose={() => undefined} />, {
    connected: true,
    walletChainId: 8453,
  });
  const slider = await screen.findByRole<HTMLInputElement>("slider", {}, WAIT);
  const amount = screen.getByLabelText<HTMLInputElement>("Wrap amount");
  fireEvent.change(amount, { target: { value: "0.50" } });
  fireEvent.pointerDown(slider, { clientX: 0, button: 0 });
  fireEvent.pointerMove(window, { clientX: 50 });
  fireEvent.change(slider, { target: { value: "1" } });
  expect(amount.value).not.toBe("0.50");
  fireEvent.pointerCancel(window);
  expect(amount.value).toBe("0.50");
});

it("has no slider without a wallet", async () => {
  await renderTrade(<WrapModal open onClose={() => undefined} />, { connected: false });
  await screen.findByLabelText("Wrap amount", {}, WAIT);
  expect(screen.queryByRole("slider")).toBeNull();
});
