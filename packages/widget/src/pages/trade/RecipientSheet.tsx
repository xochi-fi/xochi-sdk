import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { useFocusKeeper } from "../../hooks/useFocusKeeper.js";
import {
  resolveRecipient,
  type ResolveResult,
  type ResolvedRecipient,
} from "../../lib/recipient/index.js";
import type { SettlementType } from "../../types/index.js";
import { RecentRecipients } from "../send/RecentRecipients.js";
import { RecipientChip } from "../send/RecipientChip.js";
import { checkedAddress } from "../../utils/format.js";
import { useRecipientDeps } from "../send/useSendRecipient.js";
import { ScanRecipient } from "../send/ScanRecipient.js";
import { STEALTH_SEND_COPY } from "../send/stealth/copy.js";
import type { WidgetLook } from "../../look.js";

export function recipientLabel(input: string): string {
  return input.startsWith("st:eth:") || input.startsWith("0x") ? checkedAddress(input) : input;
}

export function recipientIssue(recipient: ResolvedRecipient, mode: SettlementType): string | null {
  // They have Stealth, but not one we can read: never their public address instead.
  if (recipient.stealthUnreadable) return STEALTH_SEND_COPY.cantPay;
  if (mode === "shielded" && !recipient.shieldedAlias) return "Enter a zk.money tag for Shielded.";
  if (mode === "stealth" && !recipient.stealthMetaAddress) {
    return `${recipient.name ?? recipientLabel(recipient.input)} can't receive Stealth yet`;
  }
  if (mode === "public" && !recipient.address) return "Enter a wallet address or name for Public.";
  return null;
}

const RECIPIENT_FIELD: Record<
  SettlementType,
  { label: string; placeholder: string; hint?: string }
> = {
  public: {
    label: "Name or address",
    placeholder: "alice.eth or 0x…",
    hint: "Address, ENS, .wei or .gwei",
  },
  stealth: {
    label: "Stealth address or name",
    placeholder: "st:eth:0x… or alice.eth",
  },
  shielded: {
    label: "zk.money @tag or profile link",
    placeholder: "zk.money tag",
    hint: "@tag or zk.money/@tag",
  },
};

export function RecipientSheet({
  selected,
  mode,
  onSelect,
  onClose,
  portalTarget,
  look = "classic",
}: {
  selected: ResolvedRecipient | null;
  mode: SettlementType;
  onSelect: (recipient: ResolvedRecipient | null, mode?: SettlementType) => void;
  onClose: () => void;
  portalTarget?: HTMLElement | null;
  /**
   * Candidate D (`look.ts`): the recipient sub-page, "Recipient · To", with
   * Cancel and Done; a QR scan for a zk.money link. Classic is unchanged.
   */
  look?: WidgetLook;
}) {
  const titleId = useId();
  const fieldId = useId();
  const trapRef = useFocusTrap<HTMLDivElement>();
  const fieldRef = useRef<HTMLInputElement>(null);
  // Candidate D's sub-page keeps focus in (useFocusKeeper); classic as before.
  useFocusKeeper(look === "candidate-d", trapRef, fieldRef);
  useEffect(() => fieldRef.current?.focus(), []);
  const deps = useRecipientDeps();
  const [input, setInput] = useState(selected?.input ?? "");
  const [recentPick, setRecentPick] = useState(false);
  const [lookup, setLookup] = useState<{ input: string; result: ResolveResult }>();
  const result = lookup?.input === input ? lookup.result : undefined;
  const resolved = result?.status === "resolved" ? result.recipient : undefined;
  const issue = resolved ? recipientIssue(resolved, mode) : null;
  // The Stealth issue line starts with the unnamed address itself; a chip
  // beside it would only repeat it. A named recipient's chip still shows the
  // address the name resolved to, and the other lines name nobody.
  const chip =
    resolved && !(mode === "stealth" && issue && !resolved.name && !resolved.stealthUnreadable);

  // Stable, so the scanner's camera effect (keyed on it) is not restarted by
  // every render.
  const onScan = useCallback((value: string) => {
    setRecentPick(false);
    setLookup(undefined);
    setInput(value);
  }, []);

  const chooseRecent = useEffectEvent((recipient: ResolvedRecipient) => {
    if (!recipientIssue(recipient, mode)) choose(recipient);
  });

  useEffect(() => {
    const value = input.trim();
    if (!value) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (!deps) {
        setLookup({
          input,
          result: { status: "unavailable", reason: "Recipient lookup unavailable." },
        });
        return;
      }
      // Shielded pays zk.money, so a bare word there is a tag.
      const bareWord = mode === "shielded" ? "zkmoney" : undefined;
      void resolveRecipient(value, deps, controller.signal, undefined, bareWord).then((result) => {
        if (controller.signal.aborted) return;
        setLookup({ input, result });
        if (recentPick && result.status === "resolved") chooseRecent(result.recipient);
      });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [input, deps, recentPick, mode]);

  function choose(recipient: ResolvedRecipient | null, nextMode?: SettlementType) {
    onSelect(recipient, nextMode);
    onClose();
  }

  const field = RECIPIENT_FIELD[mode];
  if (look === "candidate-d") {
    const status =
      issue ??
      (result && result.status !== "resolved"
        ? result.reason
        : input.trim() && !result
          ? "Resolving…"
          : null);
    return createPortal(
      <div
        ref={trapRef}
        className="cd-picker cd-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Recipient, To"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <form
          className="cd-picker__panel"
          onSubmit={(event) => {
            event.preventDefault();
            if (resolved && !issue && !recentPick) choose(resolved);
          }}
        >
          <div className="cd-picker__head">
            <button type="button" className="cd-picker__back" onClick={onClose} aria-label="Cancel">
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M7.5 3 4.5 6l3 3" />
              </svg>
            </button>
            <h2 className="cd-picker__title" aria-hidden="true">
              Recipient · <span className="cd-picker__side">To</span>
            </h2>
          </div>
          <label className="cd-sheet__label" htmlFor={fieldId}>
            {field.label}
          </label>
          <div className="cd-sheet__field">
            <input
              ref={fieldRef}
              id={fieldId}
              value={input}
              placeholder={field.placeholder}
              onChange={(event) => {
                setRecentPick(false);
                setLookup(undefined);
                setInput(event.target.value);
              }}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby={
                field.hint ? `${fieldId}-hint ${fieldId}-status` : `${fieldId}-status`
              }
            />
            {mode === "shielded" && <ScanRecipient onScan={onScan} />}
          </div>
          {field.hint && (
            <div id={`${fieldId}-hint`} className="cd-sheet__check">
              {field.hint}
            </div>
          )}
          <div id={`${fieldId}-status`} className="cd-sheet__check" role="status">
            {chip && <RecipientChip recipient={resolved} />}
            {status}
          </div>
          <RecentRecipients
            onSelect={(value) => {
              if (input === value && resolved && !issue) {
                choose(resolved);
                return;
              }
              if (input !== value || !recentPick) {
                setLookup(undefined);
                setInput(value);
                setRecentPick(true);
              }
            }}
          />
          <div className="cd-sheet__buttons">
            <button
              type="button"
              className="cd-sheet__button cd-sheet__button--quiet"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="cd-sheet__button cd-sheet__button--primary"
              disabled={!resolved || !!issue || recentPick}
            >
              Done
            </button>
          </div>
        </form>
      </div>,
      portalTarget?.ownerDocument.body ?? document.body,
    );
  }

  return createPortal(
    <div
      ref={trapRef}
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="modal-content swap-recipient-sheet">
        <div className="modal-header">
          <h3 className="modal-title" id={titleId}>
            To
          </h3>
          <button className="modal-close" type="button" onClick={onClose} aria-label="Close">
            <svg
              viewBox="0 0 12 12"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M2 2l8 8M10 2l-8 8" />
            </svg>
          </button>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (resolved && !issue && !recentPick) choose(resolved);
          }}
        >
          <label className="recipient-field__label" htmlFor={fieldId}>
            {field.label}
          </label>
          <input
            ref={fieldRef}
            id={fieldId}
            className="recipient-field__input"
            placeholder={field.placeholder}
            aria-describedby={field.hint ? `${fieldId}-hint` : undefined}
            value={input}
            onChange={(event) => {
              setRecentPick(false);
              setLookup(undefined);
              setInput(event.target.value);
            }}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          {field.hint && (
            <div id={`${fieldId}-hint`} className="send-note">
              {field.hint}
            </div>
          )}
          <div className="swap-recipient-status" role="status">
            {chip && <RecipientChip recipient={resolved} />}
            {issue ??
              (result && result.status !== "resolved"
                ? result.reason
                : input.trim() && !result
                  ? "Resolving…"
                  : null)}
          </div>
          <div className="swap-recipient-actions">
            {resolved && !issue && (
              <button className="btn btn--primary" type="submit" disabled={recentPick}>
                Use recipient
              </button>
            )}
            <button className="btn btn--ghost" type="button" onClick={() => choose(null)}>
              Use my wallet
            </button>
          </div>
        </form>
        <RecentRecipients
          onSelect={(value) => {
            if (input === value && resolved && !issue) {
              choose(resolved);
              return;
            }
            if (input !== value || !recentPick) {
              setLookup(undefined);
              setInput(value);
              setRecentPick(true);
            }
          }}
        />
      </div>
    </div>,
    portalTarget?.ownerDocument.body ?? document.body,
  );
}
