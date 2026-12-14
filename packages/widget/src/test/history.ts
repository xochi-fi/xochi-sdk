/**
 * Candidate D keeps Activity's history shut under its "History" toggle until
 * asked for (owner rule): open it, as a user does, after selecting Activity.
 * Classic shows the history at once, so this does nothing there.
 */

import { fireEvent } from "@testing-library/react";

export function showHistory(): void {
  const toggle = document.querySelector<HTMLButtonElement>(
    '.activity-strip__summary--history[aria-expanded="false"]',
  );
  if (toggle !== null) fireEvent.click(toggle);
}
