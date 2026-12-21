/**
 * SETTLEMENT_ICONS
 *
 * One icon per settlement mode, drawn after Candidate D's segment: Public an
 * eye, Stealth a mask, Shielded a shield. Each is inked by currentColor and
 * hidden from assistive tech, so the mode's name beside it carries the
 * meaning. Every place that marks a mode (both looks' segments, the Swap payee
 * note, Send, Activity, the account overview, the configurator) uses these.
 */

import type { ReactNode } from "react";
import type { SettlementType } from "../types/index.js";

const EyeIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M1 6s1.8-3.5 5-3.5S11 6 11 6s-1.8 3.5-5 3.5S1 6 1 6Z" />
    <circle cx="6" cy="6" r="1.5" />
  </svg>
);

const StealthIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2 11h20" />
    <path d="M5 11l1.6-6.2a1 1 0 0 1 1.2-.7L12 5l4.2-.9a1 1 0 0 1 1.2.7L19 11" />
    <circle cx="7" cy="17" r="3" />
    <circle cx="17" cy="17" r="3" />
    <path d="M10 17h4" />
  </svg>
);

const ShieldIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M6 1.1 2.1 2.6v3c0 2.5 1.6 4.3 3.9 5.3 2.3-1 3.9-2.8 3.9-5.3v-3Z" />
  </svg>
);

export const SETTLEMENT_ICONS: Record<SettlementType, () => ReactNode> = {
  public: EyeIcon,
  stealth: StealthIcon,
  shielded: ShieldIcon,
};

const BY_NAME = { Public: "public", Stealth: "stealth", Shielded: "shielded" } as const;

/** The mode's icon, by wire mode or by its display name. */
export function modeIcon(mode: SettlementType | keyof typeof BY_NAME): ReactNode {
  return SETTLEMENT_ICONS[
    mode in BY_NAME ? BY_NAME[mode as keyof typeof BY_NAME] : (mode as SettlementType)
  ]();
}
