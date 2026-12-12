/**
 * The confirm step before the proof transaction: one line, a three-line
 * "What this reveals", then the actions: a failed send's reason, one
 * full-width Send proof, and under it `Not now · send by HH:MM`. Nothing is
 * submitted until the holder presses Send proof (`disclosure.ts` has the
 * copy). The actions are one block, so a look can pin them (the Trust picker
 * keeps them, and the reason with them, in sight on a short screen).
 */

import type { SubmitNotice } from "./disclosure.js";

export function CredentialSubmitNotice({
  notice,
  onConfirm,
  onDecline,
  revealOpen = false,
  error = null,
  split = false,
}: {
  notice: SubmitNotice;
  onConfirm: () => void;
  onDecline: () => void;
  /** Start with "What this reveals" open (the Candidate D look). */
  revealOpen?: boolean;
  /** Why the last send failed: shown right above Send proof, which retries it. */
  error?: string | null;
  /**
   * The actions as the notice's sibling, not its last child, so a look can
   * pin them to its scroller's foot on their own (a pinned child cannot leave
   * its parent's box): the Trust picker.
   */
  split?: boolean;
}) {
  const actions = (
    <div
      className="credential-proof-actions"
      role={split ? "group" : undefined}
      aria-label={split ? "Send the proof" : undefined}
    >
      {error !== null && error !== "" && (
        <div className="credential-proof-error" role="alert">
          {error}
        </div>
      )}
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
  return (
    <>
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
        {!split && actions}
      </div>
      {split && actions}
    </>
  );
}
