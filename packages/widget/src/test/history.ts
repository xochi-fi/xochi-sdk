/**
 * Candidate D keeps Activity's history shut under its "History" toggle until
 * asked for (owner rule): open it, as a user does, after selecting Activity.
 * Classic shows the history at once, so this does nothing there.
 */

import { fireEvent, waitFor } from "@testing-library/react";
import { WAIT } from "./waitBudget.js";

export function showHistory(): void {
  const toggle = document.querySelector<HTMLButtonElement>(
    '.activity-strip__summary--history[aria-expanded="false"]',
  );
  if (toggle !== null) fireEvent.click(toggle);
}

/** `showHistory` once Activity has rendered its history or its toggle. */
export async function showHistoryWhenReady(): Promise<void> {
  await waitFor(() => {
    if (document.querySelector(".activity-strip__summary--history, .activity-strip__body") === null)
      throw new Error("Activity has not rendered its history yet");
  }, WAIT);
  showHistory();
}
