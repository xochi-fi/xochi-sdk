import type { ReactNode, Ref } from "react";

export function InfoButton({
  label,
  expanded,
  controls,
  onClick,
  haspopup,
  tabIndex,
  ref,
  icon,
}: {
  label: string;
  expanded: boolean;
  controls: string;
  onClick: () => void;
  /** Set when the button opens a menu rather than a dialog of copy. */
  haspopup?: "menu";
  tabIndex?: number;
  ref?: Ref<HTMLButtonElement>;
  /** What the button shows instead of the (i), e.g. a QR code mark. */
  icon?: ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className="widget-info-button"
      aria-label={label}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-haspopup={haspopup}
      tabIndex={tabIndex}
      onClick={onClick}
    >
      {icon ?? (
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10 9v5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="10" cy="6.5" r="1" fill="currentColor" />
        </svg>
      )}
    </button>
  );
}
