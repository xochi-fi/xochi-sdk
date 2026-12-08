// @vitest-environment jsdom

/**
 * Candidate D's recipient menu, recipient sub-page and wallet sheet (D6), on
 * the real SwapPanel (`look: "candidate-d"`):
 *   - the To card's recipient is a menu button whose choices follow the
 *     settlement; keys open it on the checked choice, Escape returns;
 *   - "Enter …" opens the focus-trapped sub-page "Recipient, To" with Cancel
 *     and Done, Done only for a checked recipient;
 *   - "Connect another wallet" appears only when a browser wallet announces
 *     itself (EIP-6963), reads that wallet's address and hands it to the
 *     sub-page; the From wallet's own address is refused;
 *   - the wallet chip opens the sheet (address with Copy, network, balance);
 *     Disconnect asks first, Cancel focused, and the chip's own Disconnect
 *     opens straight onto that question;
 *   - on Trade, the top-row account chip gives way to the card's wallet
 *     while Candidate D's Swap is shown.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, TEST_ACCOUNT } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget } from "../../config.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 2, waits: 3 }) });

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
beforeEach(() => {
  intentAPI.clearQuoteCache();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OTHER = "0x00000000000000000000000000000000000000aa";
const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;

const trigger = (): HTMLElement => screen.getByRole("button", { name: /^To:/ });
const menuItems = (): string[] =>
  within(screen.getByRole("menu", { name: "Recipient" }))
    .getAllByRole("menuitemradio")
    .map((item) => item.textContent ?? "");

/** A browser wallet announcing itself (EIP-6963) with `accounts`. */
const announce = (accounts: string[]): (() => void) => {
  const provider = { request: vi.fn(async () => accounts) };
  const onRequest = (): void => {
    window.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", {
        detail: {
          info: { uuid: "other-wallet", name: "Other Wallet", icon: "data:,", rdns: "test.other" },
          provider,
        },
      }),
    );
  };
  window.addEventListener("eip6963:requestProvider", onRequest);
  return () => window.removeEventListener("eip6963:requestProvider", onRequest);
};

describe("Candidate D recipient menu", () => {
  it("offers Public's choices, opens on the checked one, and closes back", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const button = trigger();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.textContent).toContain("Your wallet");
    fireEvent.keyDown(button, { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).toEqual(["Enter name or address", "Use From address"]);
    const checked = screen.getByRole("menuitemradio", { checked: true });
    expect(checked.textContent).toBe("Use From address");
    await waitFor(() => expect(document.activeElement).toBe(checked));
    fireEvent.keyDown(checked, { key: "Home" });
    expect(document.activeElement?.textContent).toBe("Enter name or address");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("offers Stealth's own choices", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    fireEvent.click(screen.getByRole("radio", { name: /^Stealth/ }));
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: /^Stealth/ }).getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
    fireEvent.click(trigger());
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).toEqual(["Generate new stealth address", "Enter stealth-meta-address"]);
  });

  it("opens the recipient sub-page with Cancel and Done, Done only once checked", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Enter name or address" }));
    const page = await screen.findByRole("dialog", { name: "Recipient, To" }, WAIT);
    const field = within(page).getByLabelText("Name or address");
    await waitFor(() => expect(document.activeElement).toBe(field));
    const done = within(page).getByRole("button", { name: "Done" }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    // The head's back control and the footer's both cancel.
    const cancels = within(page).getAllByRole("button", { name: "Cancel" });
    expect(cancels).toHaveLength(2);
    fireEvent.click(cancels.at(-1)!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers another browser wallet's address, never the From wallet's", async () => {
    const stop = announce([OTHER]);
    try {
      await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
      fireEvent.click(trigger());
      fireEvent.click(await screen.findByRole("menuitemradio", { name: "Connect another wallet" }));
      const list = await screen.findByRole("dialog", { name: "Connect Wallet, To" }, WAIT);
      fireEvent.click(within(list).getByRole("button", { name: /Other Wallet/ }));
      const page = await screen.findByRole("dialog", { name: "Recipient, To" }, WAIT);
      expect((within(page).getByLabelText("Name or address") as HTMLInputElement).value).toBe(
        OTHER,
      );
    } finally {
      stop();
    }
    cleanup();

    const stopSame = announce([TEST_ACCOUNT]);
    try {
      await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
      fireEvent.click(trigger());
      fireEvent.click(await screen.findByRole("menuitemradio", { name: "Connect another wallet" }));
      const list = await screen.findByRole("dialog", { name: "Connect Wallet, To" }, WAIT);
      fireEvent.click(within(list).getByRole("button", { name: /Other Wallet/ }));
      await waitFor(() =>
        expect(within(list).getByRole("status").textContent).toMatch(/From wallet's address/),
      );
      expect(screen.queryByRole("dialog", { name: "Recipient, To" })).toBeNull();
    } finally {
      stopSame();
    }
  });

  it("offers no other wallet when none announces itself", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    fireEvent.click(trigger());
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).not.toContain("Connect another wallet");
  });
});

describe("Candidate D wallet sheet", () => {
  it("shows the address with Copy, the network and the balance", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await screen.findAllByText(/^Balance: 125\.43 USDC$/, {}, WAIT);
    fireEvent.click(screen.getByRole("button", { name: `Wallet ${short}, details` }));
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    expect(within(sheet).getByText(TEST_ACCOUNT)).toBeTruthy();
    expect(within(sheet).getByText("Base")).toBeTruthy();
    expect(within(sheet).getByText("125.43 USDC")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Copy" }));
    await waitFor(() =>
      expect(within(sheet).getByRole("status").textContent).toBe("Address copied."),
    );
    expect(writeText).toHaveBeenCalledWith(TEST_ACCOUNT);
  });

  it("asks before disconnecting, Cancel first, and disconnects on Disconnect", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const chip = screen.getByRole("button", { name: `Wallet ${short}, details` });
    fireEvent.click(chip);
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    fireEvent.click(within(sheet).getByRole("button", { name: "Disconnect" }));
    const confirm = await screen.findByRole("dialog", { name: /^Disconnect, / }, WAIT);
    expect(confirm.textContent).toContain(short);
    const cancel = within(confirm).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);
    // Back to the details, not out.
    expect(await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT)).toBeTruthy();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(chip));

    // The chip's own Disconnect opens straight onto the question.
    fireEvent.click(screen.getByRole("button", { name: "Disconnect wallet" }));
    const direct = await screen.findByRole("dialog", { name: /^Disconnect, / }, WAIT);
    await act(async () => {
      fireEvent.click(within(direct).getAllByRole("button", { name: "Disconnect" }).at(-1)!);
    });
    await waitFor(() => {
      const head = document.querySelector(".cd-field__head") as HTMLElement;
      expect(within(head).getByRole("button", { name: "Connect wallet" })).toBeTruthy();
    }, WAIT);
  });
});

describe("Candidate D account chip", () => {
  it("gives the top-row chip way to the Swap card's wallet, and keeps it elsewhere", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    expect(document.querySelector(".widget-bar .account-chip")).toBeNull();
    expect(screen.getByRole("group", { name: "Wallet" })).toBeTruthy();
    const bar = screen.getByRole("tablist", { name: "Widget sections" });
    fireEvent.click(within(bar).getByRole("tab", { name: "Activity" }));
    await waitFor(() => expect(document.querySelector(".widget-bar .account-chip")).not.toBeNull());
  });
});
