// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { CANTON_MAINNET_CHAIN_ID } from "@xochi/client";
import { afterEach, expect, it, vi } from "vitest";
import type { WidgetSettings } from "../../config.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  { metatarz: undefined, chainId: CANTON_MAINNET_CHAIN_ID, available: false },
  { metatarz: { network: "canton:testnet" }, chainId: CANTON_MAINNET_CHAIN_ID, available: false },
  { metatarz: { network: "canton:mainnet" }, chainId: 8453, available: false },
  { metatarz: { network: "canton:mainnet" }, chainId: CANTON_MAINNET_CHAIN_ID, available: true },
] as const)(
  "reads Metatarz only when $metatarz.network matches chain $chainId",
  async ({ metatarz, chainId, available }) => {
    vi.resetModules();
    const request = vi.fn(() => Promise.reject(new Error("closed")));
    vi.stubGlobal("canton", {
      isMetatarzWallet: true,
      request,
      on: vi.fn(),
      removeListener: vi.fn(),
    });
    const { configureWidget } = await import("../../config.js");
    const { useCantonRecipientFill } = await import("./useCantonRecipientFill.js");
    configureWidget({
      apiUrl: "https://api.example.test",
      metatarz: metatarz as WidgetSettings["metatarz"],
      solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
      depositAttestationSigner: "",
    });
    const { result } = renderHook(() => useCantonRecipientFill(chainId, "", false));
    expect(result.current.available).toBe(available);
    const apply = vi.fn();
    await act(() => result.current.fill(apply));
    expect(apply).not.toHaveBeenCalled();
    expect(request.mock.calls.length > 0).toBe(available);
  },
);
