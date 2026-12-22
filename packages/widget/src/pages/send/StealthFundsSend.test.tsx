// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { zeroAddress, type Address } from "viem";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";
import { CLAIM_COPY } from "../../components/claimCopy.js";
import { StealthFundsSend, type StealthFundsSendProps } from "./StealthFundsSend.js";
import { SendPanel } from "./SendPanel.js";

const rpc = vi.hoisted(() => ({ mainnetClient: {}, clientFor: () => undefined }));
// Name resolution itself (ENS, gateways, registry) is covered in recipient.test.ts.
const resolve = vi.hoisted(() => vi.fn());

vi.mock("../../lib/recipient/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/recipient/index.js")>()),
  resolveRecipient: resolve,
}));

vi.mock("wagmi", () => ({
  useAccount: () => ({ isConnected: true, chainId: 1 }),
  useConfig: () => ({ chains: [{ id: 8453 }] }),
}));
vi.mock("./useSendRecipient.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useSendRecipient.js")>()),
  useRecipientDeps: () => rpc,
}));
vi.mock("./SendForm.js", () => ({
  SendForm: () => (
    <label>
      From wallet <input />
    </label>
  ),
}));
vi.mock("./Receive.js", () => ({ Receive: () => null }));

const recipient = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const payment: ChainStealthPayment = {
  chainId: 8453,
  tokenAddress: token,
  amount: "1234567",
  stealthPrivKey: new Uint8Array(),
  announcement: {
    schemeId: 1,
    stealthAddress: other,
    caller: other,
    ephemeralPubKey: "0x",
    metadata: "0x",
    blockNumber: 1,
    txHash: "0x1234",
    logIndex: 0,
  },
};

function openSend(input = "recipient.eth", destinations?: readonly ("address" | "stealth")[]) {
  const review = {
    destination: recipient,
    chainId: 8453,
    token,
    amount: 1234567n,
    fee: 0n,
    expiresAt: Date.now() + 30_000,
  } as const;
  const claim = {
    preparePayout: vi.fn(async (_payment: ChainStealthPayment, _address: Address) => ({
      success: true as const,
      data: review,
    })),
    confirmPayout: vi.fn(async () => ({ success: true })),
    discardPayout: vi.fn(),
    authority: {},
    settledPayments: new Set<ChainStealthPayment>(),
    payments: [payment],
    held: [],
    hasScanned: true,
    error: null,
    scanError: null,
    isClaiming: false,
    isConfirming: false,
  } satisfies StealthFundsSendProps["claim"];
  const scan = vi.fn();
  render(
    <SendPanel
      active
      receive={false}
      onReceiveChange={vi.fn()}
      showQuote={false}
      quoteMount={null}
      onCloseQuote={vi.fn()}
      onQuote={vi.fn()}
      destinations={destinations}
      stealthFunds={{ claim, scan, scanning: false }}
    />,
  );
  expect(screen.getByRole("textbox", { name: "From wallet" })).toBeTruthy();
  if (destinations?.includes("address") !== false) {
    fireEvent.click(screen.getByRole("button", { name: "Stealth funds" }));
    const option = screen.getByRole<HTMLOptionElement>("option", {
      name: /1\.234567 USDC on Base/,
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Stealth payment" }), {
      target: { value: option.value },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Recipient address or name" }), {
      target: { value: input },
    });
  }
  expect(scan).not.toHaveBeenCalled();
  expect(claim.preparePayout).not.toHaveBeenCalled();
  expect(claim.confirmPayout).not.toHaveBeenCalled();
  return { claim, review };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const resolved = (address: Address, networkMismatch = false) => ({
  status: "resolved",
  recipient: { kind: "ens", input: "recipient.eth", name: "recipient.eth", address },
  ...(networkMismatch && { networkMismatch: true }),
});

it("shows the reviewed destination, network, token, exact net amount and fee before explicit confirmation", async () => {
  resolve.mockResolvedValue(resolved(recipient));
  const { claim, review } = openSend();
  fireEvent.click(screen.getByRole("button", { name: "Review transfer" }));
  const confirm = await screen.findByRole("button", { name: "Confirm transfer" });
  expect(
    screen.getByText("This transfer links the Stealth payment to the destination on-chain."),
  ).toBeTruthy();
  expect(screen.getByText("Base", { exact: true })).toBeTruthy();
  expect(screen.getByText("1.234567 USDC", { exact: true })).toBeTruthy();
  expect(screen.getByText("0 USDC (gas sponsored)", { exact: true })).toBeTruthy();
  expect(screen.getByText(recipient, { exact: true })).toBeTruthy();
  expect(claim.preparePayout).toHaveBeenCalledWith(payment, recipient);
  expect(claim.confirmPayout).not.toHaveBeenCalled();
  // Resolved for the payment's chain, with no bare-word reading (Public only).
  expect(resolve).toHaveBeenCalledWith("recipient.eth", rpc, expect.anything(), 8453, undefined);
  fireEvent.click(confirm);
  await screen.findByText("Transfer sent.");
  expect(claim.confirmPayout).toHaveBeenCalledExactlyOnceWith(review, payment, recipient);
});

it.each([
  ["missing.eth", { status: "not_found", reason: "Recipient not found." }, "Recipient not found."],
  ["mismatch.eth", resolved(recipient, true), "This name points to another address on Base."],
  ["@shielded", resolved(recipient), "This funding source supports Public delivery only."],
  ["st:eth:0xdead", resolved(recipient), "This funding source supports Public delivery only."],
])("blocks %s before asking for a quote", async (input, lookup, message) => {
  resolve.mockResolvedValue(lookup);
  const { claim } = openSend(input);
  fireEvent.click(screen.getByRole("button", { name: "Review transfer" }));
  await screen.findByText(message);
  expect(claim.preparePayout).not.toHaveBeenCalled();
  expect(claim.confirmPayout).not.toHaveBeenCalled();
});

it("resolves the name again at confirm and refuses a changed destination", async () => {
  resolve.mockResolvedValue(resolved(recipient));
  const { claim } = openSend();
  fireEvent.click(screen.getByRole("button", { name: "Review transfer" }));
  const confirm = await screen.findByRole("button", { name: "Confirm transfer" });
  resolve.mockResolvedValue(resolved(other));
  fireEvent.click(confirm);
  await screen.findByText("The resolved destination changed. Review the transfer again.");
  expect(claim.confirmPayout).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Review transfer" })).toBeTruthy();
});

it("sends a gateway name to the reviewed address without resolving it again", async () => {
  // A gateway that mints a new address on every query (e.g. *.fkey.id).
  const minted = [recipient, other];
  resolve.mockImplementation(async () => ({
    status: "resolved",
    recipient: {
      kind: "ens",
      input: "alice.fkey.id",
      name: "alice.fkey.id",
      address: minted.shift() ?? zeroAddress,
      gatewayAddress: true,
    },
  }));
  const { claim, review } = openSend("alice.fkey.id");
  fireEvent.click(screen.getByRole("button", { name: "Review transfer" }));
  const confirm = await screen.findByRole("button", { name: "Confirm transfer" });
  expect(claim.preparePayout).toHaveBeenCalledWith(payment, recipient);
  fireEvent.click(confirm);
  await screen.findByText("Transfer sent.");
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(claim.confirmPayout).toHaveBeenCalledExactlyOnceWith(review, payment, recipient);
});

it("refuses a gateway name whose only resolution fails", async () => {
  resolve.mockResolvedValue({ status: "unavailable", reason: "Recipient lookup unavailable." });
  const { claim } = openSend("alice.fkey.id");
  fireEvent.click(screen.getByRole("button", { name: "Review transfer" }));
  await screen.findByText("Recipient lookup unavailable.");
  expect(claim.preparePayout).not.toHaveBeenCalled();
  expect(claim.confirmPayout).not.toHaveBeenCalled();
});

it("keeps the funding source hidden when Public delivery is unavailable", () => {
  openSend("", ["stealth"]);
  expect(screen.queryByRole("button", { name: "Stealth funds" })).toBeNull();
});

it("sends held funds to the Claims tab instead of saying nothing was found", () => {
  const claim = {
    preparePayout: vi.fn(),
    confirmPayout: vi.fn(),
    discardPayout: vi.fn(),
    authority: {},
    settledPayments: new Set<ChainStealthPayment>(),
    payments: [],
    held: [{ chainId: 8453, address: other, source: recipient, token, amount: 1n }],
    hasScanned: true,
    error: null,
    scanError: null,
    isClaiming: false,
    isConfirming: false,
  } satisfies StealthFundsSendProps["claim"];
  const { rerender } = render(<StealthFundsSend claim={claim} scan={vi.fn()} scanning={false} />);
  expect(screen.getByText(CLAIM_COPY.heldOnClaims)).toBeTruthy();
  expect(screen.queryByText("No eligible Stealth payments found.")).toBeNull();

  rerender(<StealthFundsSend claim={{ ...claim, held: [] }} scan={vi.fn()} scanning={false} />);
  expect(screen.getByText("No eligible Stealth payments found.")).toBeTruthy();
});
