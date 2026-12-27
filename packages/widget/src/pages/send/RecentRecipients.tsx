import type { FocusEvent } from "react";
import { readRecentRecipientEntries } from "../../lib/recipient/recent.js";
import { RecipientChip } from "./RecipientChip.js";

/** Chromium leaves a focused chip cut off if part of it already shows. Keyboard
 *  focus only: a press must not move the chip out from under the pointer. */
function showFocused({ target }: FocusEvent<HTMLElement>) {
  if (target.matches(":focus-visible"))
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

export function RecentRecipients({
  onSelect,
  oneRow = false,
}: {
  onSelect: (input: string) => void;
  /** Send: one row that scrolls sideways (send.css). Swap's recipient sheet stacks them. */
  oneRow?: boolean;
}) {
  const recent = readRecentRecipientEntries();
  if (!recent.length) return null;

  const picks = recent.map((recipient) => (
    <button
      className="recent-recipients__pick"
      key={recipient.input}
      type="button"
      onClick={() => onSelect(recipient.input)}
    >
      {/* Stored, not re-resolved: no avatar lookup (RecipientChip). */}
      <RecipientChip recipient={recipient} stored />
    </button>
  ));
  return (
    <section className="recent-recipients" aria-label="Recent recipients">
      <p>Recent</p>
      {/* Not a tab stop of its own, which some browsers make of a scroller: its buttons are. */}
      {oneRow ? (
        <div className="recent-recipients__row" tabIndex={-1} onFocus={showFocused}>
          {picks}
        </div>
      ) : (
        picks
      )}
    </section>
  );
}
