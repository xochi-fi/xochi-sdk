/**
 * The look a behaviour suite runs under. `npm test` runs the suites listed in
 * `vitest.config.ts` (`LOOK_SUITES`) twice: as classic, and with
 * `test/lookCandidateD.ts` configuring the staging Candidate D look. Where a
 * suite reaches markup the look changes (the section bar's names, the token
 * and network picker), it asks here instead of naming one look's markup.
 */

import { fireEvent, screen, within } from "@testing-library/react";
import { expect } from "vitest";
import { WIDGET_LOOK } from "../config.js";
import { WAIT } from "./waitBudget.js";

/** True under the Candidate D run. Read at call time: the setup configures first. */
export const candidateD = (): boolean => WIDGET_LOOK === "candidate-d";

/** Classic's section names and Candidate D's for the same sections. */
const SECTIONS = {
  Trade: "Swap",
  Send: "Transfer",
  Activity: "Activity",
  Claims: "Claim",
} as const;

/** A classic section's name in the bar of the look under test. */
export const sectionName = (classic: keyof typeof SECTIONS): string =>
  candidateD() ? SECTIONS[classic] : classic;

/**
 * The network picker's dialog name (Transfer's Pay from): classic's token
 * modal, or Candidate D's picker sub-page.
 */
export const networkDialogName = (): string =>
  candidateD() ? "Select Network, From" : "Select network for Pay";

/** The token picker's dialog name (Transfer's Asset). */
export const tokenDialogName = (): string => (candidateD() ? "Select Token, From" : "Select token");

/** The swap card's amount field's label: classic's "Pay", Candidate D's "From". */
export const payLabel = (): string => (candidateD() ? "From" : "Pay");

/**
 * A settlement option (Public, Stealth, Shielded): classic's toggle button, or
 * Candidate D's radio (a button with `role="radio"`).
 */
export const settlementOption = (name: RegExp): HTMLButtonElement =>
  candidateD()
    ? screen.getByRole<HTMLButtonElement>("radio", { name })
    : screen.getByRole<HTMLButtonElement>("button", { name });

/** The option, or null when it is not drawn. */
export const querySettlementOption = (name: RegExp): HTMLButtonElement | null =>
  candidateD()
    ? screen.queryByRole<HTMLButtonElement>("radio", { name })
    : screen.queryByRole<HTMLButtonElement>("button", { name });

/**
 * Whether a settlement option is the chosen one: classic's toggle button
 * (`aria-pressed`), Candidate D's radio (`aria-checked`).
 */
export const settlementChosen = (name: RegExp): string | null =>
  settlementOption(name).getAttribute(candidateD() ? "aria-checked" : "aria-pressed");

/** The settlement choice's group: classic's button group, Candidate D's radiogroup. */
export const settlementGroup = (): HTMLElement =>
  screen.getByRole(candidateD() ? "radiogroup" : "group", { name: "Settlement privacy" });

/** The group's options, in order. */
export const settlementOptions = (group: HTMLElement): HTMLButtonElement[] =>
  within(group).getAllByRole<HTMLButtonElement>(candidateD() ? "radio" : "button");

/**
 * Change a leg's network from `current` to `next` (e.g. "Arbitrum" to
 * "Ethereum"): classic's network button and its modal, or Candidate D's token
 * button, the picker's token row for the leg's symbol, then its network row.
 */
export async function changeNetwork(current: string, next: string): Promise<void> {
  if (!candidateD()) {
    fireEvent.click(screen.getByRole("button", { name: `On ${current} - Change network` }));
    const dialog = await screen.findByRole(
      "dialog",
      { name: /^Select network for (Pay|Receive)$/ },
      WAIT,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(`^${next}`) }));
    return;
  }
  const trigger = screen.getByRole("button", {
    name: new RegExp(` on ${current} - Change (token|network)$`),
  });
  const label = trigger.getAttribute("aria-label") ?? "";
  fireEvent.click(trigger);
  if (/ - Change token$/.test(label)) {
    // The token step first: the leg's own symbol opens its network step, or
    // picks at once where the symbol is on one network the pair can take.
    const symbol = label.split(" on ")[0];
    const tokens = await screen.findByRole("dialog", { name: /^Select Token, / }, WAIT);
    // Options wait for the capability read that narrows them.
    fireEvent.click(
      await within(tokens).findByRole("option", { name: new RegExp(`^${symbol}, `) }, WAIT),
    );
    if (screen.queryByRole("dialog", { name: /^Select Network, / }) === null) {
      expect(
        screen.getByRole("button", { name: new RegExp(` on ${next} - Change (token|network)$`) }),
      ).toBeTruthy();
      return;
    }
  }
  const networks = await screen.findByRole("dialog", { name: /^Select Network, / }, WAIT);
  fireEvent.click(
    await within(networks).findByRole("option", { name: new RegExp(`^${next}, `) }, WAIT),
  );
}

/**
 * The button that changes a leg on `chain`: classic's network button ("On Base
 * - Change network"), or Candidate D's token button ("USDC on Base - Change
 * token"; zk.money's is "… - Change network").
 */
export const legNetworkButton = (chain: string): HTMLElement =>
  candidateD()
    ? screen.getByRole("button", {
        name: new RegExp(` on ${chain.replace(/\./g, "\\.")} - Change (token|network)$`),
      })
    : screen.getByRole("button", { name: `On ${chain} - Change network` });

/** The swap card's own Connect wallet action (Candidate D's From card has another). */
export const connectCta = (): HTMLButtonElement => {
  const cta = screen
    .getAllByRole<HTMLButtonElement>("button", { name: "Connect wallet" })
    .find((button) => button.classList.contains("submit-btn"));
  if (!cta) throw new Error("no Connect wallet action in the card");
  return cta;
};
