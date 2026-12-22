// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MoveResult } from "../hooks/useHeldMove.js";
import type { HeldPayment } from "../hooks/useStealthScanner.js";
import { WALLET_DECLINED } from "../lib/signFailure.js";
import { CLAIM_COPY } from "./claimCopy.js";
import { HeldFunds } from "./HeldFunds.js";

const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const row = (n: number): HeldPayment => ({
  chainId: 8453,
  address: `0x${String(n).repeat(40)}`,
  source: `0x${String(n + 1).repeat(40)}`,
  token: BASE_USDC,
  amount: BigInt(n) * 1_000_000n,
});

const props = {
  amountLine: (r: HeldPayment) => `${String(r.amount / 1_000_000n)} USDC`,
  authority: {},
  walletChainId: 8453,
  disabled: false,
};

function deferred() {
  let resolve!: (result: MoveResult) => void;
  const promise = new Promise<MoveResult>((done) => (resolve = done));
  return { promise, resolve };
}

afterEach(() => cleanup());

describe("Held privately", () => {
  it("says the move links the address before moving", async () => {
    const onMove = vi.fn(async (): Promise<MoveResult> => ({ moved: true, txHash: "0x01" }));
    render(<HeldFunds {...props} held={[row(1)]} onMove={onMove} />);
    expect(screen.queryByText(CLAIM_COPY.moveWarning)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.moveToWallet }));
    expect(screen.getByText(CLAIM_COPY.moveWarning)).toBeTruthy();
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.move }));
    expect(await screen.findByText(CLAIM_COPY.moved)).toBeTruthy();
    expect(onMove).toHaveBeenCalledWith(row(1));
    expect(screen.queryByText(CLAIM_COPY.moveWarning)).toBeNull();
  });

  it("names the chain to switch to when the wallet is on another one", () => {
    render(<HeldFunds {...props} walletChainId={1} held={[row(1)]} onMove={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.moveToWallet }));
    expect(screen.getByRole("button", { name: CLAIM_COPY.switchTo("Base") })).toBeTruthy();
  });

  it.each([
    ["no_gas", CLAIM_COPY.moveNoGas],
    ["failed", CLAIM_COPY.moveFailed],
    ["switch", CLAIM_COPY.moveFailed],
    ["pending", CLAIM_COPY.movePending],
    ["locked", CLAIM_COPY.moveLocked],
    ["too_little", CLAIM_COPY.moveTooLittle],
    ["nothing", CLAIM_COPY.moveNothing],
    ["declined", WALLET_DECLINED],
  ] as const)("keeps the row and says why (%s)", async (reason, line) => {
    render(
      <HeldFunds {...props} held={[row(1)]} onMove={async () => ({ moved: false, reason })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.moveToWallet }));
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.move }));
    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByText(CLAIM_COPY.keepTabOpen)).toBeNull();
    expect(screen.getByText("1 USDC")).toBeTruthy();
    expect(screen.getByRole("button", { name: CLAIM_COPY.move })).toBeTruthy();
  });

  it("moves several rows one at a time", async () => {
    const first = deferred();
    const onMove = vi.fn((_row: HeldPayment) => first.promise);
    render(<HeldFunds {...props} held={[row(1), row(2)]} onMove={onMove} />);
    const [one, two] = screen.getAllByRole("button", { name: CLAIM_COPY.moveToWallet });
    fireEvent.click(one!);
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.move }));
    expect(screen.getByRole("button", { name: "..." })).toBeTruthy();
    expect(screen.getByText(CLAIM_COPY.keepTabOpen)).toBeTruthy();
    expect((two as HTMLButtonElement).disabled).toBe(true);

    first.resolve({ moved: true, txHash: "0x01" });
    expect(await screen.findByText(CLAIM_COPY.moved)).toBeTruthy();
    expect(screen.queryByText(CLAIM_COPY.keepTabOpen)).toBeNull();
    expect((two as HTMLButtonElement).disabled).toBe(false);
    onMove.mockResolvedValueOnce({ moved: true, txHash: "0x02" });
    fireEvent.click(two!);
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.move }));
    await waitFor(() => expect(screen.getAllByText(CLAIM_COPY.moved)).toHaveLength(2));
    expect(onMove.mock.calls.map(([r]) => r.address)).toEqual([row(1).address, row(2).address]);
  });

  it("offers no move without a wallet, and drops results for a new scope", async () => {
    const { rerender } = render(<HeldFunds {...props} held={[row(1)]} />);
    expect(screen.queryByRole("button", { name: CLAIM_COPY.moveToWallet })).toBeNull();

    rerender(
      <HeldFunds
        {...props}
        held={[row(1)]}
        onMove={async () => ({ moved: false, reason: "failed" })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.moveToWallet }));
    fireEvent.click(screen.getByRole("button", { name: CLAIM_COPY.move }));
    expect(await screen.findByText(CLAIM_COPY.moveFailed)).toBeTruthy();
    rerender(<HeldFunds {...props} authority={{}} held={[row(1)]} onMove={vi.fn()} />);
    const region = within(screen.getByRole("region", { name: CLAIM_COPY.held }));
    expect(region.queryByText(CLAIM_COPY.moveFailed)).toBeNull();
  });
});
