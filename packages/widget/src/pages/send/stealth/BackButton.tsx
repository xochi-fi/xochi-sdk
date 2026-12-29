import { STEALTH_SEND_COPY as COPY } from "./copy.js";

export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="stealth-send__back" aria-label={COPY.back} onClick={onClick}>
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="m15 18-6-6 6-6" />
      </svg>
    </button>
  );
}
