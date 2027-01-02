import { STEALTH_SEND_COPY as COPY } from "../copy.js";

/** Beside a list of held payments while an open sale may be missing from it. */
export function SalesUnchecked({ onRetry }: { onRetry?: () => void }) {
  return (
    <p className="stealth-send__note stealth-send__unchecked" role="status">
      {COPY.salesUnchecked}
      <button type="button" className="stealth-send__quiet" onClick={onRetry}>
        {COPY.tryAgain}
      </button>
    </p>
  );
}
