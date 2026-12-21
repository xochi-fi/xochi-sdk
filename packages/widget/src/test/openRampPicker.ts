import { fireEvent, screen, waitFor } from "@testing-library/react";

export async function openRampPicker(title: "Payment app" | "Payout app") {
  const button = await waitFor(() => {
    const trigger = screen.getByRole("button", { name: new RegExp(`^${title}`) });
    if (trigger.getAttribute("aria-disabled") === "true") throw new Error("App lookup pending");
    return trigger;
  });
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
  return screen.getByRole("dialog", { name: title });
}

export function expandUnavailableApps(dialog: HTMLElement) {
  const group = dialog.querySelector<HTMLDetailsElement>(".ramp-picker__unavailable");
  if (group && !group.open) fireEvent.click(group.querySelector("summary")!);
}
