/**
 * The line icons that stand in for a word: 1.5 px strokes in currentColor,
 * hidden from assistive tech. The control or text beside one names it.
 */

import type { ButtonHTMLAttributes, ReactNode } from "react";

function icon(paths: ReactNode): () => ReactNode {
  return () => (
    <svg
      className="line-icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths}
    </svg>
  );
}

export const ArrowRightIcon = icon(<path d="M4 12h16M14 6l6 6-6 6" />);
export const BugIcon = icon(
  <>
    <rect x="7" y="8" width="10" height="12" rx="5" />
    <path d="M9 8a3 3 0 0 1 6 0M12 12v8M3 14h4M17 14h4M4 8l3.5 2.5M20 8l-3.5 2.5M4.5 20l3-2.5M19.5 20l-3-2.5" />
  </>,
);
export const CheckIcon = icon(<path d="M5 12.5l5 5L19.5 7" />);
export const ClockIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>,
);
export const CloseIcon = icon(<path d="M6 6l12 12M18 6L6 18" />);
export const CopyIcon = icon(
  <>
    <rect x="9" y="9" width="11" height="11" />
    <path d="M15 9V4H4v11h5" />
  </>,
);
export const DoneIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 12.5l3 3 5.5-6" />
  </>,
);
export const ExternalIcon = icon(<path d="M10 5H5v14h14v-5M14 4h6v6M20 4l-9 9" />);
export const FailedIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M9 9l6 6M15 9l-6 6" />
  </>,
);
export const PencilIcon = icon(<path d="M4 20l1-4.5L16.5 4 20 7.5 8.5 19 4 20zM14 6.5L17.5 10" />);
export const QrIcon = icon(
  <>
    <rect x="4" y="4" width="6" height="6" />
    <rect x="14" y="4" width="6" height="6" />
    <rect x="4" y="14" width="6" height="6" />
    <path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 20v-2M20 14h-2" />
  </>,
);
export const RefreshIcon = icon(<path d="M20 12a8 8 0 1 1-2.4-5.7M20 3v4.5h-4.5" />);
export const ReturnIcon = icon(<path d="M9 5L4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3" />);
export const FundingWalletIcon = icon(
  <>
    <path d="M19 7V3L5 5Q2 5 2 8V18Q2 21 5 21H21V8H5Q2 8 3 6" />
    <path d="M22 11H16A3 3 0 0 0 16 17H22ZM16.5 14h.2" />
  </>,
);
export const WalletIcon = icon(
  <>
    <path d="M19 8V5H5.5a2.5 2.5 0 0 0 0 5H21v10H5.5A2.5 2.5 0 0 1 3 17.5v-10" />
    <path d="M17 15v.1" />
  </>,
);
export const WarningIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v6M12 16.5v.1" />
  </>,
);

/** A 44 px button drawn as one icon; `label` is its accessible name. */
export function IconButton({
  label,
  title = label,
  children,
  ...button
}: {
  label: string;
  /** The hover text, when it is not the name. */
  title?: string;
  children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label">) {
  return (
    <button
      type="button"
      {...button}
      className={`icon-btn${button.className ? ` ${button.className}` : ""}`}
      aria-label={label}
      title={title}
    >
      {children}
    </button>
  );
}

/** The same target for a link that opens in a new tab. */
export function IconLink({ label, href }: { label: string; href: string }) {
  return (
    <a
      className="icon-btn"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${label} (opens in new tab)`}
      title={label}
    >
      <ExternalIcon />
    </a>
  );
}
