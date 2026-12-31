/**
 * The look a behaviour suite runs under. `npm test` runs the suites listed in
 * `vitest.config.ts` (`LOOK_SUITES`) twice: as classic, and with
 * `test/lookCandidateD.ts` configuring the staging Candidate D look. Where a
 * suite reaches markup the look changes (the section bar's names, the token
 * and network picker), it asks here instead of naming one look's markup.
 */

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { WIDGET_LOOK } from "../config.js";
import { WAIT } from "./waitBudget.js";

/** True under the Candidate D run. Read at call time: the setup configures first. */
export const candidateD = (): boolean => WIDGET_LOOK === "candidate-d";

/** Classic's section names and Candidate D's for the same sections. */
const SECTIONS = {
  Trade: "Swap",
  Transfer: "Transfer",
  Activity: "Activity",
  Claims: "Claim",
} as const;

/** A classic section's name in the bar of the look under test. */
export const sectionName = (classic: keyof typeof SECTIONS): string =>
  candidateD() ? SECTIONS[classic] : classic;

/** The pay network picker's dialog name: classic's modal, or Candidate D's picker sub-page. */
export const networkDialogName = (): string =>
  candidateD() ? "Select Network, From" : "Select network for Pay";

/** The token picker's dialog name (the pay side). */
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
export async function changeNetwork(
  current: string,
  next: string,
  /** The leg's row, where both legs could match. */
  scope?: HTMLElement,
): Promise<void> {
  const root = scope ? within(scope) : screen;
  if (!candidateD()) {
    fireEvent.click(root.getByRole("button", { name: `On ${current} - Change network` }));
    const dialog = await screen.findByRole(
      "dialog",
      { name: /^Select network for (Pay|Receive)$/ },
      WAIT,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(`^${next}`) }));
    return;
  }
  const trigger = root.getByRole("button", {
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
      await within(tokens).findByRole("gridcell", { name: new RegExp(`^${symbol}, `) }, WAIT),
    );
    // Either the network step opens, or the row picked at once and the leg moved.
    const picked = new RegExp(` on ${next} - Change (token|network)$`);
    const outcome = await waitFor(() => {
      if (screen.queryByRole("dialog", { name: /^Select Network, / })) return "network";
      if (root.queryByRole("button", { name: picked })) return "picked";
      throw new Error(`neither a network step nor a leg on ${next}`);
    }, WAIT);
    if (outcome === "picked") return;
  }
  const networks = await screen.findByRole("dialog", { name: /^Select Network, / }, WAIT);
  fireEvent.click(
    await within(networks).findByRole("gridcell", { name: new RegExp(`^${next}, `) }, WAIT),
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

/**
 * zk.money's receive leg under Shielded: the token face, fixed in both looks
 * (no picker opens from it, item 545). Throws when a picker trigger is there.
 */
export const zkMoneyReceiveLeg = (): HTMLElement => {
  if (screen.queryByRole("button", { name: /zk\.money - Change (token|network)$/ }))
    throw new Error("zk.money's receive leg opens a picker");
  const face = document.querySelector<HTMLElement>(
    candidateD() ? "#swap-receive-row .cd-token--locked" : "#swap-receive-row .token-btn--locked",
  );
  if (!face) throw new Error("no fixed zk.money receive leg");
  return face;
};

/** The swap card's own Connect wallet action (Candidate D's From card has another). */
export const connectCta = (): HTMLButtonElement => {
  const cta = screen
    .getAllByRole<HTMLButtonElement>("button", { name: "Connect wallet" })
    .find((button) => button.classList.contains("submit-btn"));
  if (!cta) throw new Error("no Connect wallet action in the card");
  return cta;
};

/** A leg's token and network as "USDC on Base": classic's symbol and badge, or Candidate D's token button. */
export const legFace = (leg: Element): string => {
  const symbol = leg.querySelector(
    candidateD() ? ".cd-token__symbol" : ".token-symbol",
  )?.textContent;
  const chain = leg.querySelector(candidateD() ? ".cd-token__chain" : ".chain-badge__name");
  // zk.money's face names no network (item 545): the token alone.
  return chain ? `${symbol} on ${chain.textContent}` : `${symbol}`;
};

/** Whether a settlement option element is the chosen one, in either look. */
export const isChosen = (option: Element): string | null =>
  option.getAttribute(candidateD() ? "aria-checked" : "aria-pressed");

/** A Candidate D picker row's label parts: its symbol (or network) and the networks it lists. */
const rowNetworks = (label: string): { name: string; networks: string[] } => {
  const name = label.split(", ")[0] ?? "";
  const on = / on (.+?)(?:, balance .*)?$/.exec(label);
  return { name, networks: on ? on[1].split(", ") : [] };
};

/**
 * Candidate D: what a leg's picker lets the user pick, as "USDT on Base",
 * without picking it. Opens the leg's token button; a symbol on one network
 * is read from its row, one on several from its network step (Back returns);
 * rows that cannot be picked, and Transfer's row, are not choices. Closes the
 * picker after.
 */
export async function liveDeployments(row: HTMLElement): Promise<string[]> {
  fireEvent.click(within(row).getByRole("button", { name: / - Change (token|network)$/ }));
  const picker = await screen.findByRole("dialog", { name: /^Select (Token|Network), / }, WAIT);
  const choices: string[] = [];
  const enabled = (dialog: HTMLElement): HTMLElement[] =>
    within(dialog)
      .queryAllByRole("gridcell", { name: /, (on|Chain ID) / })
      .filter((option) => option.getAttribute("aria-disabled") !== "true")
      .filter((option) => !/Transfer possible/.test(option.getAttribute("aria-label") ?? ""));
  const labels = enabled(picker).map((option) => option.getAttribute("aria-label") ?? "");
  for (const label of labels) {
    const { name, networks } = rowNetworks(label);
    if (networks.length === 1) {
      choices.push(`${name} on ${networks[0]}`);
      continue;
    }
    const tokens = screen.getByRole("dialog", { name: /^Select Token, / });
    fireEvent.click(within(tokens).getByRole("gridcell", { name: label }));
    const step = await screen.findByRole("dialog", { name: /^Select Network, / }, WAIT);
    for (const option of enabled(step))
      choices.push(`${name} on ${(option.getAttribute("aria-label") ?? "").split(", ")[0]}`);
    fireEvent.keyDown(step, { key: "Escape" });
    await screen.findByRole("dialog", { name: /^Select Token, / }, WAIT);
  }
  fireEvent.keyDown(screen.getByRole("dialog", { name: /^Select (Token|Network), / }), {
    key: "Escape",
  });
  return choices.sort();
}

/** The networks among deployments ("USDT on Base" → "Base"), sorted. */
export const networksOf = (deployments: readonly string[]): string[] =>
  [...new Set(deployments.map((deployment) => deployment.split(" on ")[1] ?? ""))].sort();

/**
 * The fired loss check's words, title then line, or null: classic's box, or Candidate D's
 * quote card, where the title is only read out. Never in both places.
 */
export const lossWords = (): (string | null)[] | null => {
  const box = screen
    .queryAllByText(/^(Amount too small|Rate too low)$/)
    .find((element) => element.className === "error-title");
  const card = document.querySelector('.cd-quote__loss > [role="status"]');
  if (box && card) throw new Error("the loss check speaks twice");
  if (box) return [box.textContent, box.nextElementSibling?.textContent ?? null];
  if (!card) return null;
  const title = card.querySelector(".sr-only")?.textContent ?? "";
  return [title.replace(/\. $/, ""), (card.textContent ?? "").slice(title.length)];
};
