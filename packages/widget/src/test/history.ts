/**
 * Candidate D exposes history in Activity's inner Tokens / History tabs.
 * Older compact surfaces use the collapsed History toggle instead. Open the
 * applicable control as a user does; classic shows history immediately.
 */

import { fireEvent, waitFor } from "@testing-library/react";
import { WAIT } from "./waitBudget.js";

export function showHistory(): void {
  const tab = document.querySelector<HTMLButtonElement>(
    '#wallet-overview-tab-history[aria-selected="false"]',
  );
  if (tab !== null) fireEvent.click(tab);
  const toggle = document.querySelector<HTMLButtonElement>(
    '.activity-strip__summary--history[aria-expanded="false"]',
  );
  if (toggle !== null) fireEvent.click(toggle);
}

/** `showHistory` once Activity has rendered its overview, history, or toggle. */
export async function showHistoryWhenReady(): Promise<void> {
  await waitFor(() => {
    if (
      document.querySelector(
        "#wallet-overview-tab-history, .activity-strip__summary--history, .activity-strip__body",
      ) === null
    )
      throw new Error("Activity has not rendered its history yet");
  }, WAIT);
  showHistory();
}
