// @vitest-environment jsdom

/**
 * Candidate D's recipient menu, recipient sub-page and wallet sheet (D6), on
 * the real SwapPanel (`look: "candidate-d"`):
 *   - the To card's recipient is a menu button whose choices follow the
 *     settlement; keys open it on the checked choice, Escape returns;
 *   - "Enter …" opens the focus-trapped sub-page "Recipient, To" with Cancel
 *     and Done, Done only for a checked recipient;
 *   - the menu offers only what classic's sheet offers (no wallet connect);
 *     Cancel keeps the previous recipient; Tab wraps and Escape returns;
 *   - the wallet chip opens the sheet (address with Copy, or a selection to
 *     copy by hand; network, switched from a list in the sheet; balance);
 *     Disconnect asks first, Cancel focused, and the chip's own Disconnect
 *     opens straight onto that question;
 *   - on Trade, the top-row account chip gives way to the card's wallet
 *     while Candidate D's Swap is shown.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { RecipientMenu } from "./RecipientMenu.js";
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

const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;
const META =
  "st:eth:0x0378e5ded02b8d6dd3613cce1ae68138aeab4bb41da113e01fc92c5b6a735e7a6102b41dfecfb89ce7052c0feb6077aab98e5242d98ae1449ac33a39003647e2deef";

const trigger = (): HTMLElement => screen.getByRole("button", { name: /^To:/ });
const menuItems = (): string[] =>
  within(screen.getByRole("menu", { name: "Recipient" }))
    .getAllByRole("menuitemradio")
    .map((item) => item.textContent ?? "");

describe("Candidate D recipient menu", () => {
  it("offers Public's choices, opens on the checked one, and closes back", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const button = trigger();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    // Public pays the wallet itself: the button and the checked row name it
    // by the same words, with its address.
    expect(button.textContent).toContain("Your wallet");
    fireEvent.keyDown(button, { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).toEqual(["Your wallet", "Enter name or address"]);
    const checked = screen.getByRole("menuitemradio", { checked: true });
    expect(checked.textContent).toBe("Your wallet");
    await waitFor(() => expect(document.activeElement).toBe(checked));
    fireEvent.keyDown(checked, { key: "End" });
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
    expect(menuItems()).toEqual(["New Stealth address", "Stealth address or name"]);
  });

  it("keeps Receive with Stealth secondary to the recipient choices", async () => {
    const triggerRef = createRef<HTMLButtonElement>();
    const receive = vi.fn();
    render(
      <RecipientMenu
        label="New Stealth address"
        mode="stealth"
        current="self"
        connected
        disabled={false}
        onChoose={() => undefined}
        onReceiveWithStealth={receive}
        triggerRef={triggerRef}
      />,
    );
    const button = screen.getByRole("button", { name: /^To:/ });
    fireEvent.keyDown(button, { key: "ArrowUp" });
    const action = await screen.findByRole("menuitem", { name: "Receive with Stealth" });
    expect(menuItems()).toEqual(["New Stealth address", "Stealth address or name"]);
    await waitFor(() => expect(document.activeElement).toBe(action));
    fireEvent.click(action);
    expect(receive).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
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

  it("offers only classic's choices: no wallet connect, Enter alone while disconnected", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />);
    fireEvent.click(trigger());
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).toEqual(["Enter name or address"]);
  });

  it("checks nothing while disconnected with no recipient, and opens on the first choice", async () => {
    // current "self" (the wallet) is not a choice without a wallet: nothing is
    // entered, so "Enter name or address" is not checked, but it takes focus.
    const triggerRef = createRef<HTMLButtonElement>();
    render(
      <RecipientMenu
        label="Your wallet"
        mode="public"
        current="self"
        connected={false}
        disabled={false}
        onChoose={() => undefined}
        triggerRef={triggerRef}
      />,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: /^To:/ }), { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    const [enter] = screen.getAllByRole("menuitemradio");
    expect(enter?.textContent).toBe("Enter name or address");
    expect(enter?.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("menuitemradio", { checked: true })).toBeNull();
    expect(enter?.tabIndex).toBe(0);
    await waitFor(() => expect(document.activeElement).toBe(enter));
  });

  it("offers Your wallet to clear a chosen recipient while disconnected, as classic can", async () => {
    // The menu itself, with a recipient set and no wallet. zkMoneyTag's
    // "unpins the pair ... and lets the user reset the recipient" drives it
    // end to end, disconnected, in the Candidate D run.
    const triggerRef = createRef<HTMLButtonElement>();
    const picked: string[] = [];
    const menu = (recipientSet: boolean) => (
      <RecipientMenu
        label={recipientSet ? "0x2222…2222" : "Your wallet"}
        mode="public"
        current={recipientSet ? "enter" : "self"}
        connected={false}
        recipientSet={recipientSet}
        disabled={false}
        onChoose={(choice) => picked.push(choice)}
        triggerRef={triggerRef}
      />
    );
    const { rerender } = render(menu(true));
    fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).toEqual(["Your wallet", "Enter name or address"]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Your wallet" }));
    expect(picked).toEqual(["self"]);
    // Nothing to clear: Enter alone, as before.
    rerender(menu(false));
    fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).toEqual(["Enter name or address"]);
  });

  it("offers Shielded its tag entry alone", async () => {
    // On the menu itself: the harness route offers no zk.money destination.
    // No "use my wallet" here (classic's button only clears the tag, which
    // leaves nothing to quote).
    const triggerRef = createRef<HTMLButtonElement>();
    const picked: string[] = [];
    render(
      <RecipientMenu
        label="Choose"
        mode="shielded"
        current="enter"
        connected
        disabled={false}
        onChoose={(choice) => picked.push(choice)}
        triggerRef={triggerRef}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(menuItems()).toEqual(["Enter zk.money @tag"]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Enter zk.money @tag" }));
    expect(picked).toEqual(["enter"]);
  });

  it("keeps the previous recipient on Cancel", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    fireEvent.click(screen.getByRole("radio", { name: /^Stealth/ }));
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: /^Stealth/ }).getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
    const enter = async (): Promise<HTMLElement> => {
      fireEvent.click(trigger());
      fireEvent.click(
        await screen.findByRole("menuitemradio", { name: "Stealth address or name" }),
      );
      return screen.findByRole("dialog", { name: "Recipient, To" }, WAIT);
    };
    let page = await enter();
    fireEvent.change(within(page).getByLabelText("Stealth address or name"), {
      target: { value: META },
    });
    const done = within(page).getByRole("button", { name: "Done" }) as HTMLButtonElement;
    await waitFor(() => expect(done.disabled).toBe(false), WAIT);
    fireEvent.click(done);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const chosen = trigger().textContent;
    expect(chosen).toContain("st:eth:");

    page = await enter();
    fireEvent.change(within(page).getByLabelText("Stealth address or name"), {
      target: { value: "something else" },
    });
    fireEvent.click(within(page).getAllByRole("button", { name: "Cancel" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger().textContent).toBe(chosen);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("menuitemradio", { name: "New Stealth address" }));
    expect(trigger().textContent).toContain("New Stealth address");
  });

  it("wraps Tab inside the sub-page and returns to the recipient on Escape", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const button = trigger();
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Enter name or address" }));
    const page = await screen.findByRole("dialog", { name: "Recipient, To" }, WAIT);
    const back = within(page).getAllByRole("button", { name: "Cancel" })[0]!;
    const footerCancel = within(page).getAllByRole("button", { name: "Cancel" }).at(-1)!;
    // Done is off, so the footer's Cancel is the last stop.
    footerCancel.focus();
    fireEvent.keyDown(footerCancel, { key: "Tab" });
    expect(document.activeElement).toBe(back);
    fireEvent.keyDown(back, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(footerCancel);
    fireEvent.keyDown(footerCancel, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe("Candidate D wallet sheet", () => {
  it("shows the address with Copy, the network and the balance", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    await screen.findAllByText(
      // The balance line's word is its own span (a phone shows the coin and the amount).
      (_, el) =>
        el?.matches(".cd-balance > span") === true && el.textContent === "Balance: 125.43 USDC",
      {},
      WAIT,
    );
    fireEvent.click(screen.getByRole("button", { name: `Wallet ${short}, details` }));
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    const address = within(sheet).getByTitle(TEST_ACCOUNT);
    expect(address.textContent).toBe(`${TEST_ACCOUNT.slice(0, 10)}…${TEST_ACCOUNT.slice(-8)}`);
    expect(within(sheet).getByText("Base")).toBeTruthy();
    expect(within(sheet).getByText("125.43 USDC")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Copy address" }));
    await waitFor(() =>
      expect(within(sheet).getByRole("status").textContent).toBe("Address copied."),
    );
    expect(written).toEqual([TEST_ACCOUNT]);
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
      // Disconnected: the From card's wallet slot is empty; the main action asks.
      const head = document.querySelector(".cd-field__head") as HTMLElement;
      expect(head.querySelector(".cd-wallet, .cd-wallet-group")).toBeNull();
      expect(screen.getByRole("button", { name: "Connect wallet" })).toBeTruthy();
    }, WAIT);
  });
});

describe("Candidate D wallet sheet, edges", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("selects the address for a copy by hand when there is no clipboard", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    fireEvent.click(screen.getByRole("button", { name: `Wallet ${short}, details` }));
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    fireEvent.click(within(sheet).getByRole("button", { name: "Copy address" }));
    await waitFor(() =>
      expect(within(sheet).getByRole("status").textContent).toBe(
        "Couldn't copy. Select the address.",
      ),
    );
    expect(document.getSelection()?.toString()).toBe(TEST_ACCOUNT);
  });

  it("switches an unsupported network from a list in the sheet", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true, walletChainId: 31337 });
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: `Wallet ${short} on an unsupported network, details` },
        WAIT,
      ),
    );
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    fireEvent.click(within(sheet).getByRole("button", { name: "Switch network" }));
    const list = await screen.findByRole("dialog", { name: /^Select Network, / }, WAIT);
    // Still the sheet, focus inside it: no second modal on top.
    await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));
    fireEvent.click(within(list).getByRole("button", { name: /^Base/ }));
    const details = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    await waitFor(() => expect(within(details).getByText("Base")).toBeTruthy(), WAIT);
  });

  it("reaches Disconnect by keyboard, Cancel first", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const icon = screen.getByRole("button", { name: "Disconnect wallet" });
    icon.focus();
    // Enter or Space on a button is its click.
    fireEvent.click(icon);
    const confirm = await screen.findByRole("dialog", { name: /^Disconnect, / }, WAIT);
    const buttons = within(confirm).getAllByRole("button");
    expect(
      buttons.map((button) => button.textContent || button.getAttribute("aria-label")),
    ).toEqual(["Back", "Cancel", "Disconnect"]);
    await waitFor(() => expect(document.activeElement).toBe(buttons[1]));
    // Tab from the last stop wraps; Shift+Tab from the first comes back to it.
    buttons[2]!.focus();
    fireEvent.keyDown(buttons[2]!, { key: "Tab" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(buttons[2]);
    await act(async () => {
      fireEvent.click(buttons[2]!);
    });
    await waitFor(() => {
      // Disconnected: the From card's wallet slot is empty; the main action asks.
      const head = document.querySelector(".cd-field__head") as HTMLElement;
      expect(head.querySelector(".cd-wallet, .cd-wallet-group")).toBeNull();
      expect(screen.getByRole("button", { name: "Connect wallet" })).toBeTruthy();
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
