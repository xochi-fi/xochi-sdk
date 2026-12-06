/**
 * The confirm step before the 0x04 transaction: one line, an expandable
 * "What this reveals", and Send proof / Not now. Nothing is submitted until
 * the holder presses Send proof (`disclosure.ts` has the copy).
 */

import type { SubmitNotice } from "./disclosure.js";

export function CredentialSubmitNotice({
  notice,
  onConfirm,
  onDecline,
}: {
  notice: SubmitNotice;
  onConfirm: () => void;
  onDecline: () => void;
}) {
  return (
    <div className="credential-proof-notice" role="group" aria-label="Before you send the proof">
      <p className="credential-proof-status">{notice.headline}</p>
      <details className="credential-proof-details">
        <summary>What this reveals</summary>
        <ul>
          {notice.details.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>
      <div className="credential-proof-actions">
        <button type="button" className="btn btn--primary btn--sm" onClick={onConfirm}>
          {notice.confirm}
        </button>
        <button type="button" className="btn btn--secondary btn--sm" onClick={onDecline}>
          {notice.decline}
        </button>
        <span className="credential-proof-note">{notice.deadline}</span>
      </div>
    </div>
  );
}
