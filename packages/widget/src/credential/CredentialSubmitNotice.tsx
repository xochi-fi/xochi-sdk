/**
 * The confirm step before the proof transaction: one line, a four-line
 * "What this reveals", one full-width Send proof, and under it `Not now ·
 * send by HH:MM`. Nothing is submitted until the holder presses Send proof
 * (`disclosure.ts` has the copy).
 */

import type { SubmitNotice } from "./disclosure.js";

export function CredentialSubmitNotice({
  notice,
  onConfirm,
  onDecline,
  revealOpen = false,
}: {
  notice: SubmitNotice;
  onConfirm: () => void;
  onDecline: () => void;
  /** Start with "What this reveals" open (the Candidate D look). */
  revealOpen?: boolean;
}) {
  return (
    <div className="credential-proof-notice" role="group" aria-label="Before you send the proof">
      <p className="credential-proof-status">{notice.headline}</p>
      <details className="credential-proof-details" open={revealOpen}>
        <summary>What this reveals</summary>
        <ul>
          {notice.details.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>
      <button
        type="button"
        className="btn btn--primary btn--sm credential-proof-send"
        onClick={onConfirm}
      >
        {notice.confirm}
      </button>
      <p className="credential-proof-later">
        <button type="button" className="credential-proof-link" onClick={onDecline}>
          {notice.decline}
        </button>
        <span aria-hidden="true"> · </span>
        <span>{notice.deadline}</span>
      </p>
    </div>
  );
}
