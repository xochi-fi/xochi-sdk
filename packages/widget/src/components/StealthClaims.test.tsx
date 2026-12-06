// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainStealthPayment } from "../hooks/useStealthScanner.js";
import { StealthClaims } from "./StealthClaims.js";

const wallet = "0x0000000000000000000000000000000000000001";
const oneTimeAddress = "0x1234567890123456789012345678901234567890";
const mainnetUsdc = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const baseUsdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const baseDai = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";

function payment(chainId: number, tokenAddress: string, amount: string, logIndex: number) {
  return {
    chainId,
    tokenAddress,
    amount,
    stealthPrivKey: new Uint8Array(32),
    announcement: {
      stealthAddress: oneTimeAddress,
      blockNumber: 10,
      txHash: "0x10",
      logIndex,
      schemeId: 1,
      caller: wallet,
      ephemeralPubKey: "0x",
      metadata: "0x",
    },
  } satisfies ChainStealthPayment;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Stealth funds", () => {
  it("distinguishes unscanned, scanning, incomplete, and scanned empty", () => {
    const onAction = vi.fn();
    const props = {
      payments: [],
      isClaiming: false,
      action: "scan" as const,
      onAction,
      walletAddress: wallet,
      authority: {},
      waiting: [],
      error: null,
      onClaim: vi.fn(),
      onClaimAll: vi.fn(),
    };
    const { rerender } = render(
      <StealthClaims {...props} busy={null} scanError={null} hasScanned={false} />,
    );
    expect(screen.getByText(/have not been scanned/)).toBeTruthy();

    rerender(<StealthClaims {...props} busy="scanning" scanError={null} hasScanned={false} />);
    expect(screen.getByText(/Scanning for Stealth payments/)).toBeTruthy();

    rerender(
      <StealthClaims {...props} busy={null} scanError="A network timed out" hasScanned={false} />,
    );
    expect(screen.getByText(/Scan incomplete/)).toBeTruthy();
    expect(screen.queryByText("No stealth payments found")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry scan" }));
    expect(onAction).toHaveBeenCalledOnce();

    rerender(<StealthClaims {...props} busy={null} scanError={null} hasScanned />);
    expect(screen.getByText("No stealth payments found")).toBeTruthy();
  });

  it("groups held balances by token and network, copies the full address, and claims to the wallet", async () => {
    const first = payment(1, mainnetUsdc, "1250000", 0);
    const onClaim = vi.fn().mockResolvedValue({ success: true });
    const onClaimAll = vi.fn().mockResolvedValue({ claimed: 4, failed: 0, pending: 0 });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const props = {
      payments: [
        first,
        payment(1, mainnetUsdc, "2000000", 1),
        payment(8453, baseUsdc, "3000000", 0),
        payment(8453, baseDai, "4000000000000000000", 1),
      ],
      isClaiming: false,
      action: "scan" as const,
      busy: null,
      onAction: vi.fn(),
      walletAddress: wallet,
      authority: {},
      waiting: [],
      error: null,
      scanError: "Some balances are unavailable",
      hasScanned: false,
      onClaim,
      onClaimAll,
    };
    const { rerender } = render(<StealthClaims {...props} />);
    const mainnet = within(screen.getByRole("region", { name: "USDC on Ethereum" }));
    expect(mainnet.getByText("1.25 USDC")).toBeTruthy();
    expect(mainnet.getByText("2 USDC")).toBeTruthy();
    expect(mainnet.getAllByRole("button", { name: "Claim" })).toHaveLength(2);
    expect(mainnet.getByRole("heading").querySelectorAll("img")).toHaveLength(2);
    expect(
      within(screen.getByRole("region", { name: "USDC on Base" })).getByText("3 USDC"),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "DAI on Base" })).getByText("4 DAI"),
    ).toBeTruthy();
    expect(screen.getByText(/Scan incomplete/)).toBeTruthy();

    const details = mainnet.getAllByText("Payment details")[0].closest("details")!;
    expect(details.open).toBe(false);
    details.open = true;
    expect(within(details).getByText(oneTimeAddress)).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "Copy address" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(oneTimeAddress));
    await within(details).findByText("Copied");

    fireEvent.click(mainnet.getAllByRole("button", { name: "Claim" })[0]);
    await waitFor(() => expect(onClaim).toHaveBeenCalledWith(first, wallet));
    await mainnet.findByText("Claimed");
    fireEvent.click(screen.getByRole("button", { name: "Claim All (4)" }));
    expect(onClaimAll).toHaveBeenCalledWith(wallet);

    rerender(
      <StealthClaims {...props} authority={{}} payments={[]} scanError={null} action="unlock" />,
    );
    expect(screen.getByText(/Keys locked/)).toBeTruthy();
    expect(screen.queryByText("1.25 USDC")).toBeNull();
    expect(screen.queryByText("No stealth payments found")).toBeNull();
  });
});
