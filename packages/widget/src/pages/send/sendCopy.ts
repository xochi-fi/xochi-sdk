export { SHIELDED_DESCRIPTION } from "../trade/settlementCopy.js";

export interface SendRecipientDisplay {
  mode: "Stealth" | "Shielded";
  label: string;
  /** Only a resolved name or an explicit zk.money alias may be persisted for retry. */
  retryInput?: string;
}

export function sentToRecipient({ mode, label }: SendRecipientDisplay): string {
  return `Sent with ${mode} to ${label}`;
}

/** The accessible name: on screen the mode is on the line above the button. */
export function confirmSend({ mode }: SendRecipientDisplay): string {
  return `Confirm ${mode} send`;
}
