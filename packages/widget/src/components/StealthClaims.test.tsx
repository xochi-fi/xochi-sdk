// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainStealthPayment } from "../hooks/useStealthScanner.js";
import { belowAnnouncedPayout } from "../lib/stealthPaymentAmount.js";
import { CLAIM_COPY, StealthClaims } from "./StealthClaims.js";
import { SWEEP_TRY_AGAIN } from "../hooks/useStealthClaim.js";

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
  vi.useRealTimers();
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

    // Private by default (item 416): no wallet crosses into the claim.
    expect(
      screen.getByRole("radio", { name: CLAIM_COPY.private }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByText(CLAIM_COPY.walletWarning)).toBeNull();
    fireEvent.click(mainnet.getAllByRole("button", { name: "Claim" })[0]);
    await waitFor(() => expect(onClaim).toHaveBeenCalledWith(first, "private"));
    await mainnet.findByText("Claimed");

    // "My wallet" is the opt-in, and says what it costs.
    fireEvent.click(screen.getByRole("radio", { name: CLAIM_COPY.wallet }));
    expect(screen.getByText(CLAIM_COPY.walletWarning)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Claim all (4)" }));
    expect(onClaimAll).toHaveBeenCalledWith(wallet, { now: false });

    rerender(
      <StealthClaims {...props} authority={{}} payments={[]} scanError={null} action="unlock" />,
    );
    expect(screen.getByText(/Keys locked/)).toBeTruthy();
    expect(screen.queryByText("1.25 USDC")).toBeNull();
    expect(screen.queryByText("No stealth payments found")).toBeNull();
  });

  it("shows a bulk sponsor refusal on its payment row and leaves other claims available", () => {
    const refused = payment(1, mainnetUsdc, "1000000", 0);
    const props = {
      payments: [
        refused,
        payment(1, mainnetUsdc, "2000000", 1),
        payment(1, mainnetUsdc, "3000000", 2),
      ],
      isClaiming: false,
      action: "scan" as const,
      busy: null,
      onAction: vi.fn(),
      walletAddress: wallet,
      authority: {},
      waiting: [],
      error: null,
      scanError: null,
      hasScanned: true,
      onClaim: vi.fn(),
      onClaimAll: vi.fn(),
    };
    const { rerender } = render(<StealthClaims {...props} />);
    expect(screen.getByRole("button", { name: "Claim all (3)" })).toBeTruthy();
    rerender(<StealthClaims {...props} requiresClaimCli={(candidate) => candidate === refused} />);
    const row = screen.getByText("1 USDC").closest(".stealth-claim-item") as HTMLElement;
    expect(within(row).getByRole("link", { name: "Standalone claim guide" })).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Claim" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Claim all (2)" })).toBeTruthy();
  });

  it("counts only actionable rows and collapses already-claimed rows into Leftovers", async () => {
    const reconciled = payment(1, mainnetUsdc, "1000000", 0);
    const discoveredElsewhere = payment(1, mainnetUsdc, "2000000", 1);
    const props = {
      payments: [reconciled, discoveredElsewhere],
      isClaiming: false,
      action: "scan" as const,
      busy: null,
      onAction: vi.fn(),
      walletAddress: wallet,
      authority: {},
      waiting: [],
      error: null,
      scanError: null,
      hasScanned: true,
      isAlreadyClaimed: (candidate: ChainStealthPayment) => candidate === reconciled,
      onClaim: vi.fn().mockResolvedValue({
        success: false,
        error: "Already claimed",
        errorCategory: "claim_already_claimed",
      }),
      onClaimAll: vi.fn(),
    };

    render(<StealthClaims {...props} />);

    expect(screen.getByLabelText("1 waiting to claim").textContent).toBe("1 claimable");
    // Not a payment row: one collapsed line under Leftovers.
    expect(screen.queryByText("1 USDC")).toBeNull();
    const leftovers = screen.getByText(`${CLAIM_COPY.leftovers} (1)`).closest("details")!;
    expect(leftovers.open).toBe(false);
    expect(
      within(leftovers).getByText(`${CLAIM_COPY.alreadyClaimed} · 1 USDC left · Ethereum`),
    ).toBeTruthy();
    // A balance is still there: it is the user's, just not this payment's.
    expect(within(leftovers).getByText(new RegExp(CLAIM_COPY.leftover))).toBeTruthy();
    expect(within(leftovers).getByRole("link", { name: "Standalone claim guide" })).toBeTruthy();
    expect(within(leftovers).queryByRole("button", { name: "Claim" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Claim" }));
    await waitFor(() => expect(screen.getByText(`${CLAIM_COPY.leftovers} (2)`)).toBeTruthy());
    expect(screen.queryByText(/claimable/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a balance it could not read with Retry scan, not Claim, and does not count it", () => {
    const unread = { ...payment(1, mainnetUsdc, "1", 0), amount: undefined };
    const onAction = vi.fn();
    render(
      <StealthClaims
        payments={[unread, payment(1, mainnetUsdc, "2000000", 1)]}
        isClaiming={false}
        action="scan"
        busy={null}
        onAction={onAction}
        walletAddress={wallet}
        authority={{}}
        waiting={[]}
        error={null}
        scanError={null}
        hasScanned
        onClaim={vi.fn()}
        onClaimAll={vi.fn()}
      />,
    );
    const row = screen.getByText("Balance unavailable").closest(".stealth-claim-item")!;
    expect(within(row as HTMLElement).queryByRole("button", { name: "Claim" })).toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Retry scan" }));
    expect(onAction).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("1 waiting to claim").textContent).toBe("1 claimable");
    expect(screen.queryByRole("button", { name: /Claim all/ })).toBeNull();
  });

  it.each([
    ["record_missing", CLAIM_COPY.recordMissing],
    ["cant_claim", CLAIM_COPY.cantClaim],
  ] as const)("says why a %s row can't be claimed, with the guide", (block, line) => {
    const refused = payment(1, mainnetUsdc, "1000000", 0);
    render(
      <StealthClaims
        payments={[refused]}
        isClaiming={false}
        action="scan"
        busy={null}
        onAction={vi.fn()}
        walletAddress={wallet}
        authority={{}}
        waiting={[]}
        error={null}
        scanError={null}
        hasScanned
        requiresClaimCli={() => true}
        claimBlock={() => block}
        onClaim={vi.fn()}
        onClaimAll={vi.fn()}
      />,
    );
    const row = screen.getByText("1 USDC").closest(".stealth-claim-item") as HTMLElement;
    expect(within(row).getByText(line, { exact: false })).toBeTruthy();
    expect(within(row).getByRole("link", { name: "Standalone claim guide" })).toBeTruthy();
    expect(within(row).queryByText(/Sponsored claiming is unavailable/)).toBeNull();
    expect(screen.queryByText(/claimable/)).toBeNull();
  });

  it.each([
    ["claim_not_indexed", CLAIM_COPY.notIndexed, true],
    ["claim_reverted", CLAIM_COPY.reverted, true],
    // Item 533: the balance fell under the payment between the read and the prepare.
    ["claim_payout_balance_short", "The live balance cannot cover the verified payout.", true],
    // Review nit: a failed balance read says so, with a rescan.
    ["claim_balance_unread", "Balance unavailable", true],
    [
      "claim_sweep_unavailable",
      "Claims are temporarily unavailable. Please try again shortly.",
      false,
    ],
    [
      "claim_service_unavailable",
      "Claims are temporarily unavailable. Please try again shortly.",
      false,
    ],
  ] as const)(
    "shows a %s failure as text under the row, not a tooltip",
    async (category, line, rescan) => {
      const target = payment(1, mainnetUsdc, "1000000", 0);
      const onAction = vi.fn();
      render(
        <StealthClaims
          payments={[target]}
          isClaiming={false}
          action="scan"
          busy={null}
          onAction={onAction}
          walletAddress={wallet}
          authority={{}}
          waiting={[]}
          error={null}
          scanError={null}
          hasScanned
          onClaim={vi.fn().mockResolvedValue({
            success: false,
            error: "Claims are temporarily unavailable. Please try again shortly.",
            errorCategory: category,
          })}
          onClaimAll={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Claim" }));
      const reason = await screen.findByText(line);
      expect(reason.className).toBe("stealth-claim-reason");
      expect(screen.queryByText("!")).toBeNull();
      const retry = within(reason).queryByRole("button", { name: "Retry scan" });
      expect(retry !== null).toBe(rescan);
      if (retry) {
        fireEvent.click(retry);
        expect(onAction).toHaveBeenCalledOnce();
      }
      // The Claim button stays: none of these is permanent.
      expect(screen.getByRole("button", { name: "Claim" })).toBeTruthy();
    },
  );

  describe("Sweep leftovers (item 533)", () => {
    const claimed = payment(1, mainnetUsdc, "1000000", 0);
    const props = (extra: Partial<Parameters<typeof StealthClaims>[0]> = {}) =>
      ({
        payments: [claimed],
        isClaiming: false,
        action: "scan" as const,
        busy: null,
        onAction: vi.fn(),
        walletAddress: wallet,
        authority: {},
        waiting: [],
        error: null,
        scanError: null,
        hasScanned: true,
        isAlreadyClaimed: () => true,
        onClaim: vi.fn(),
        onClaimAll: vi.fn(),
        ...extra,
      }) satisfies Parameters<typeof StealthClaims>[0];
    const leftovers = () => screen.getByText(`${CLAIM_COPY.leftovers} (1)`).closest("details")!;

    it("sweeps a leftovers row to the claim's destination and says Swept", async () => {
      const onSweepLeftovers = vi
        .fn()
        .mockResolvedValue({ success: true, txHash: `0x${"35".repeat(32)}` });
      render(<StealthClaims {...props({ onSweepLeftovers, sweepBlock: () => null })} />);

      // No payment row to claim, but the destination choice applies to the sweep.
      expect(screen.queryByText(/claimable/)).toBeNull();
      expect(screen.getByRole("radiogroup")).toBeTruthy();
      fireEvent.click(within(leftovers()).getByRole("button", { name: CLAIM_COPY.sweepLeftovers }));
      expect(onSweepLeftovers).toHaveBeenCalledWith(claimed, "private");
      expect(await within(leftovers()).findByText(CLAIM_COPY.swept)).toBeTruthy();
      expect(
        within(leftovers()).queryByRole("button", { name: CLAIM_COPY.sweepLeftovers }),
      ).toBeNull();
    });

    it("sweeps to the wallet when My wallet is chosen", () => {
      const onSweepLeftovers = vi.fn().mockResolvedValue({ success: true });
      render(<StealthClaims {...props({ onSweepLeftovers })} />);
      fireEvent.click(screen.getByRole("radio", { name: CLAIM_COPY.wallet }));
      fireEvent.click(within(leftovers()).getByRole("button", { name: CLAIM_COPY.sweepLeftovers }));
      expect(onSweepLeftovers).toHaveBeenCalledWith(claimed, wallet);
    });

    it.each([
      ["below_minimum", CLAIM_COPY.tooLittleToSweep],
      ["nothing_to_move", CLAIM_COPY.nothingToSweep],
      ["requires_claim", CLAIM_COPY.cantClaim],
    ] as const)("shows a %s account as one line, not a button", (block, line) => {
      render(<StealthClaims {...props({ onSweepLeftovers: vi.fn(), sweepBlock: () => block })} />);
      expect(within(leftovers()).getByText(line)).toBeTruthy();
      expect(
        within(leftovers()).queryByRole("button", { name: CLAIM_COPY.sweepLeftovers }),
      ).toBeNull();
      expect(screen.queryByRole("radiogroup")).toBeNull();
    });

    it("keeps the button after a retryable refusal, with the generic retry line", async () => {
      const onSweepLeftovers = vi.fn().mockResolvedValue({
        success: false,
        error: "Claims are temporarily unavailable. Please try again shortly.",
        errorCategory: "claim_sweep_unavailable",
      });
      render(<StealthClaims {...props({ onSweepLeftovers, sweepBlock: () => null })} />);
      fireEvent.click(within(leftovers()).getByRole("button", { name: CLAIM_COPY.sweepLeftovers }));
      expect(await within(leftovers()).findByText(SWEEP_TRY_AGAIN)).toBeTruthy();
      expect(
        within(leftovers()).getByRole("button", { name: CLAIM_COPY.sweepLeftovers }),
      ).toBeTruthy();
    });

    it.each([
      ["raw error text", { error: "TypeError: fetch failed" }, SWEEP_TRY_AGAIN],
      ["no text", {}, SWEEP_TRY_AGAIN],
      [
        "a fixed hook line",
        {
          error: "Unable to verify the Stealth funds transfer.",
          errorCategory: "claim_op_unverified",
        },
        "Unable to verify the Stealth funds transfer.",
      ],
      [
        "a mapped category",
        { error: "Server prose.", errorCategory: "claim_sweep_nothing_to_move" },
        CLAIM_COPY.nothingToSweep,
      ],
    ] as const)("shows a fixed line for a failed sweep with %s", async (_label, failure, line) => {
      const onSweepLeftovers = vi.fn().mockResolvedValue({ success: false, ...failure });
      render(<StealthClaims {...props({ onSweepLeftovers, sweepBlock: () => null })} />);
      fireEvent.click(within(leftovers()).getByRole("button", { name: CLAIM_COPY.sweepLeftovers }));
      expect(await within(leftovers()).findByText(line)).toBeTruthy();
      expect(within(leftovers()).queryByText("TypeError: fetch failed")).toBeNull();
      expect(within(leftovers()).queryByText("Server prose.")).toBeNull();
    });

    it("offers no sweep without the action", () => {
      render(<StealthClaims {...props()} />);
      expect(
        within(leftovers()).queryByRole("button", { name: CLAIM_COPY.sweepLeftovers }),
      ).toBeNull();
    });
  });

  it("does not flag a full-balance claim that moved more than announced", async () => {
    const target = payment(1, mainnetUsdc, "1000000", 0);
    const authority = {};
    const { rerender } = render(
      <StealthClaims
        payments={[target]}
        isClaiming={false}
        action="scan"
        busy={null}
        onAction={vi.fn()}
        walletAddress={wallet}
        authority={authority}
        waiting={[]}
        error={null}
        scanError={null}
        hasScanned
        onClaim={vi.fn().mockResolvedValue({
          success: true,
          txHash: "0x1",
          payout: { token: mainnetUsdc, amount: 5n, announcedAmount: 1n, fullBalance: true },
        })}
        onClaimAll={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Claim" }));
    expect(await screen.findByText("Claimed")).toBeTruthy();
    expect(screen.queryByText("amount differs")).toBeNull();
    rerender(
      <StealthClaims
        payments={[]}
        isClaiming={false}
        action="scan"
        busy={null}
        onAction={vi.fn()}
        walletAddress={wallet}
        authority={authority}
        waiting={[]}
        error={null}
        scanError={null}
        hasScanned
        onClaim={vi.fn()}
        onClaimAll={vi.fn()}
      />,
    );
    expect(screen.getByText("Payment claimed.")).toBeTruthy();
    expect(screen.queryByText(/claimed amount differs/)).toBeNull();
  });

  it("routes a balance below the announced amount to the standalone claim, uncounted", () => {
    // Base 0xfeeecb2f...14fc after its claim: 1.983259 USDC announced, 198 units of
    // poisoning dust left. Fee-on-transfer and over-announced payments read the same.
    const announced = 1_983_259n;
    const dust = {
      ...payment(8453, baseUsdc, "198", 0),
      announcement: {
        ...payment(8453, baseUsdc, "198", 0).announcement,
        metadata:
          "0x96" +
          baseUsdc.slice(2).toLowerCase() +
          "a9059cbb" +
          announced.toString(16).padStart(64, "0") +
          "13e9ed32155810fdbd067d4522c492d6f68e5944" +
          "0".repeat(64),
      },
    } satisfies ChainStealthPayment;
    const full = payment(8453, baseUsdc, "2000000", 1);
    expect(belowAnnouncedPayout(dust)).toBe(true);

    render(
      <StealthClaims
        payments={[dust, full]}
        isClaiming={false}
        action="scan"
        busy={null}
        onAction={vi.fn()}
        walletAddress={wallet}
        authority={{}}
        waiting={[]}
        error={null}
        scanError={null}
        hasScanned
        requiresClaimCli={belowAnnouncedPayout}
        onClaim={vi.fn()}
        onClaimAll={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("1 waiting to claim").textContent).toBe("1 claimable");
    const row = screen.getByText("0.000198 USDC").closest(".stealth-claim-item") as HTMLElement;
    expect(within(row).getByText(new RegExp(CLAIM_COPY.belowAnnounced.slice(0, 40)))).toBeTruthy();
    expect(within(row).getByRole("link", { name: "Standalone claim guide" })).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Claim" })).toHaveLength(1);
  });

  it("claim all is private and spaced by default; Claim all now is an opt-in with a warning", async () => {
    const onClaimAll = vi.fn().mockResolvedValue({ claimed: 2, failed: 0, pending: 0 });
    const onStopClaimAll = vi.fn();
    const props = {
      payments: [payment(1, mainnetUsdc, "1", 0), payment(1, mainnetUsdc, "2", 1)],
      isClaiming: false,
      action: "scan" as const,
      busy: null,
      onAction: vi.fn(),
      walletAddress: wallet,
      authority: {},
      waiting: [],
      error: null,
      scanError: null,
      hasScanned: true,
      onClaim: vi.fn(),
      onClaimAll,
      onStopClaimAll,
    };
    const { rerender } = render(<StealthClaims {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Claim all (2)" }));
    expect(onClaimAll).toHaveBeenLastCalledWith("private", { now: false });

    expect(screen.queryByText(CLAIM_COPY.claimAllNowWarning)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: CLAIM_COPY.claimAllNow }));
    expect(screen.getByText(CLAIM_COPY.claimAllNowWarning)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Claim all (2)" }));
    expect(onClaimAll).toHaveBeenLastCalledWith("private", { now: true });

    rerender(<StealthClaims {...props} claimAllProgress={{ spaced: true, remaining: 1 }} />);
    expect(screen.getByText(/Claiming privately…/)).toBeTruthy();
    expect(screen.getByText(/1 left/)).toBeTruthy();
    for (const button of screen.getAllByRole("button", { name: "Claim" }))
      expect(button).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.stop }));
    expect(onStopClaimAll).toHaveBeenCalledOnce();
  });

  it("ages a local check to stale and only offers Claim after an eligible scan", () => {
    vi.useFakeTimers();
    const props = {
      payments: [],
      isClaiming: false,
      action: "scan" as const,
      busy: null,
      onAction: vi.fn(),
      walletAddress: wallet,
      authority: {},
      waiting: [],
      error: null,
      scanError: null,
      hasScanned: true,
      onClaim: vi.fn().mockResolvedValue({ success: true }),
      onClaimAll: vi.fn(),
    };
    const arrival = {
      id: "one",
      chainId: 42161,
      status: "waiting" as const,
      checkedAt: Date.now(),
    };
    const { rerender } = render(<StealthClaims {...props} arriving={[arrival]} />);
    act(() => vi.advanceTimersByTime(180000));
    expect(screen.getByText("Status out of date")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    rerender(<StealthClaims {...props} arriving={[arrival]} busy="scanning" />);
    expect(screen.getByRole("button", { name: "Checking…" })).toHaveProperty("disabled", true);
    const matched = payment(42161, "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "25000000", 0);
    const confirmed = { ...arrival, status: "confirmed" as const, checkedAt: Date.now() };
    rerender(<StealthClaims {...props} arriving={[confirmed]} />);
    expect(screen.getByText("Payment not yet verified")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    const ready = {
      ...confirmed,
      status: "ready" as const,
      token: matched.tokenAddress,
      amount: matched.amount,
    };
    rerender(
      <StealthClaims
        {...props}
        walletAddress={undefined}
        payments={[matched]}
        arrivalFor={() => ready}
      />,
    );
    expect(screen.getByText(/Reconnect your wallet/)).toBeTruthy();
    expect(screen.queryByText("Payment not yet verified")).toBeNull();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    rerender(
      <StealthClaims
        {...props}
        hasScanned={false}
        scanError="Base unavailable"
        payments={[matched]}
        arrivalFor={() => ready}
      />,
    );
    expect(screen.getByText(/Scan incomplete/)).toBeTruthy();
    expect(screen.getByText("Ready to claim")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Claim" }));
    expect(props.onClaim).toHaveBeenCalledWith(matched, "private");
  });

  it("says a payment is arriving instead of nothing found, and lists held funds", () => {
    const props = {
      payments: [],
      isClaiming: false,
      action: "scan" as const,
      busy: null,
      onAction: vi.fn(),
      walletAddress: wallet,
      authority: {},
      waiting: [],
      error: null,
      scanError: null,
      hasScanned: true,
      onClaim: vi.fn(),
      onClaimAll: vi.fn(),
    };
    const { rerender } = render(<StealthClaims {...props} />);
    expect(screen.getByText("No stealth payments found")).toBeTruthy();

    const arrival = {
      chainId: 42161,
      id: "first",
      status: "waiting" as const,
      checkedAt: Date.now(),
    };
    rerender(<StealthClaims {...props} arriving={[arrival]} />);
    expect(screen.getByText("Waiting for Ethereum")).toBeTruthy();
    expect(screen.getByText(/No need to resend/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(props.onAction).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.queryByText("No stealth payments found")).toBeNull();
    rerender(<StealthClaims {...props} arriving={[arrival, { ...arrival, id: "second" }]} />);
    expect(screen.getAllByText("Waiting for Ethereum")).toHaveLength(2);

    rerender(
      <StealthClaims
        {...props}
        held={[
          {
            chainId: 8453,
            address: oneTimeAddress,
            source: oneTimeAddress,
            token: baseUsdc,
            amount: 3_000_000n,
          },
        ]}
      />,
    );
    const held = within(screen.getByRole("region", { name: CLAIM_COPY.held }));
    expect(held.getByText("3 USDC")).toBeTruthy();
    expect(held.getByText("Base")).toBeTruthy();
    expect(held.getByRole("button", { name: oneTimeAddress })).toBeTruthy();
    expect(screen.queryByText("No stealth payments found")).toBeNull();
    expect(held.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(held.queryByRole("link")).toBeNull();
    expect(held.queryByRole("button", { name: /^Send/ })).toBeNull();
  });

  it("offers Send, or why not, on each held row", () => {
    const row = (amount: bigint, address: string) => ({
      chainId: 8453,
      address,
      source: oneTimeAddress,
      token: baseUsdc,
      amount,
    });
    const unknown = { ...row(7n, `0x${"3".repeat(40)}`), token: `0x${"4".repeat(40)}` };
    const sending = row(8_000_000n, `0x${"5".repeat(40)}`);
    const held = [row(3_000_000n, oneTimeAddress), row(5_000_000n, wallet), sending, unknown];
    const onSendHeld = vi.fn();
    const onCashOutHeld = vi.fn();
    const onView = vi.fn();
    const onRetrySales = vi.fn();
    render(
      <StealthClaims
        payments={[]}
        isClaiming={false}
        action="scan"
        busy={null}
        onAction={vi.fn()}
        walletAddress={wallet}
        error={null}
        scanError={null}
        authority={{}}
        hasScanned
        waiting={[]}
        onClaim={vi.fn()}
        onClaimAll={vi.fn()}
        held={held}
        heldSendable={(row) =>
          row === unknown
            ? null
            : { status: row === sending ? "Sending" : null, cashOut: row !== held[0] }
        }
        onSendHeld={onSendHeld}
        onCashOutHeld={onCashOutHeld}
        sales={[
          {
            id: "sale:1",
            chainId: 8453,
            amount: 9_000_000n,
            info: { symbol: "USDC", decimals: 6 },
            tag: "Selling",
            onView,
          },
        ]}
        salesUnchecked
        onRetrySales={onRetrySales}
      />,
    );
    const region = within(screen.getByRole("region", { name: CLAIM_COPY.held }));
    expect(
      region.getAllByRole("button", { name: /^Send/ }).map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Send 3 USDC, Base", "Send 5 USDC, Base"]);
    expect(region.getByText("Sending")).toBeTruthy();
    fireEvent.click(region.getByRole("button", { name: "Send 5 USDC, Base" }));
    expect(onSendHeld).toHaveBeenCalledExactlyOnceWith(held[1]);
    // One payment can be cashed out: not the one being sent, nor one the list refuses.
    fireEvent.click(region.getByRole("button", { name: /^Cash out/ }));
    expect(onCashOutHeld).toHaveBeenCalledExactlyOnceWith(held[1]);
    fireEvent.click(region.getByRole("button", { name: "View 9 USDC, Base" }));
    expect(onView).toHaveBeenCalledOnce();
    expect(region.getByText("Sales not checked.")).toBeTruthy();
    fireEvent.click(region.getByRole("button", { name: "Try again" }));
    expect(onRetrySales).toHaveBeenCalledOnce();
  });
});
