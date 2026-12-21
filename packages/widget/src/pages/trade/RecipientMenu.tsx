/**
 * The Candidate D recipient menu (`look: "candidate-d"`, staging only), the
 * To card's "Your wallet ⌄": a WAI-ARIA menu button offering what classic's
 * recipient sheet offers, worded for the settlement as the artboard draws it:
 *   - Public: Your wallet, with its short address while connected ("Your
 *     wallet (0x60FB…7ef0)", the button's words for it too; shown while
 *     connected, or disconnected with a recipient set, so a chosen recipient
 *     can always be cleared, as classic's "Use my wallet" can), then Enter
 *     name or address;
 *   - Stealth: New Stealth address (a one-time address for the From wallet's own
 *     keys, classic's "Use my wallet"), Stealth address or name;
 *   - Shielded: Enter zk.money @tag. No "use my wallet" here: a zk.money
 *     payout needs a tag, and clearing it (all classic's button does in
 *     this mode) leaves nothing that can be quoted.
 * "Enter …" opens the recipient sub-page (RecipientSheet); the chosen
 * recipient is checked there before Done takes it. While a Stealth swap can
 * hand off to Receive, that navigation is a separated secondary menu action,
 * not another recipient choice.
 *
 * Keys: Enter, Space or ArrowDown on the button opens on the checked choice
 * (the first when none is checked; ArrowUp on the last); arrows, Home and End move; Enter or Space picks;
 * Escape closes back to the button; Tab closes.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Chevron } from "../../components/Chevron.js";

export type RecipientChoice = "enter" | "self";

interface Choice {
  id: RecipientChoice;
  label: string;
}

/**
 * The words for "the From wallet receives", on the button and the menu's row
 * alike. Public pays the wallet itself, so it is named with its short address;
 * stealth pays a one-time address of the wallet's, not this one.
 */
export function selfRecipientLabel(
  mode: "public" | "stealth" | "shielded",
  address?: string | null,
): string {
  if (mode === "stealth") return "New Stealth address";
  if (mode !== "public" || address === undefined || address === null || address.length < 10)
    return "Your wallet";
  return `Your wallet (${address.slice(0, 6)}…${address.slice(-4)})`;
}

/** The menu's choices for a settlement (the artboard's labels). */
export function recipientChoices(
  mode: "public" | "stealth" | "shielded",
  connected: boolean,
  recipientSet = false,
  address?: string | null,
): Choice[] {
  // The button says the same words while the From wallet receives: the menu
  // offers it by them, first, and checked.
  if (mode === "stealth")
    return [
      { id: "self", label: selfRecipientLabel(mode) },
      { id: "enter", label: "Stealth address or name" },
    ];
  if (mode === "shielded") return [{ id: "enter", label: "Enter zk.money @tag" }];
  return [
    ...(connected || recipientSet
      ? [{ id: "self" as const, label: selfRecipientLabel(mode, connected ? address : null) }]
      : []),
    { id: "enter", label: "Enter name or address" },
  ];
}

export function RecipientMenu({
  label,
  mode,
  current,
  connected,
  recipientSet = false,
  address,
  disabled,
  onChoose,
  onReceiveWithStealth,
  triggerRef,
}: {
  /** What the button says now ("Your wallet", a name, an address). */
  label: string;
  mode: "public" | "stealth" | "shielded";
  /** The choice in force: "self" while the From wallet receives. */
  current: RecipientChoice;
  connected: boolean;
  /** A recipient other than the wallet is chosen: it can be cleared while disconnected. */
  recipientSet?: boolean;
  /** The connected wallet's address: the public "Your wallet" row names it. */
  address?: string | null;
  disabled: boolean;
  onChoose: (choice: RecipientChoice) => void;
  /** Candidate D's secondary handoff to the Receive surface. */
  onReceiveWithStealth?: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const itemsRef = useRef<HTMLDivElement>(null);
  const choices = recipientChoices(mode, connected, recipientSet, address);
  // -1 when the choice in force is not offered (no wallet, nothing entered):
  // then nothing is checked, and the first choice is the menu's tab stop.
  const checked = choices.findIndex((choice) => choice.id === current);
  const start = Math.max(0, checked);
  const itemCount = choices.length + (onReceiveWithStealth === undefined ? 0 : 1);

  const items = (): HTMLElement[] =>
    Array.from(
      itemsRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitemradio"], [role="menuitem"]',
      ) ?? [],
    );
  const focusItem = (index: number): void => {
    const list = items();
    list[(index + list.length) % list.length]?.focus();
  };
  const openAt = (index: number): void => {
    setOpen(true);
    requestAnimationFrame(() => focusItem(index));
  };
  const close = (focusTrigger: boolean): void => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  };

  // A click anywhere else closes the menu.
  useEffect(() => {
    if (!open) return;
    const doc = triggerRef.current?.ownerDocument ?? document;
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target && (itemsRef.current?.contains(target) || triggerRef.current?.contains(target)))
        return;
      setOpen(false);
    };
    doc.addEventListener("pointerdown", onPointer);
    return () => doc.removeEventListener("pointerdown", onPointer);
  }, [open, triggerRef]);

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openAt(start);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openAt(itemCount - 1);
    }
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const list = items();
    const index = list.indexOf(event.target as HTMLElement);
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: list.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      focusItem(moves[event.key]!);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  const pick = (choice: RecipientChoice): void => {
    close(true);
    onChoose(choice);
  };

  return (
    <span className="cd-recipient-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="swap-recipient-trigger cd-recipient"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => (open ? close(false) : openAt(start))}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="sr-only">To: </span>
        <span>{label}</span>
        <Chevron open={open} className="dropdown-arrow" />
      </button>
      {open && (
        <div
          ref={itemsRef}
          id={menuId}
          className="cd-menu"
          role="menu"
          aria-label="Recipient"
          onKeyDown={onMenuKeyDown}
        >
          {choices.map((choice, index) => (
            <button
              key={choice.id}
              type="button"
              role="menuitemradio"
              aria-checked={index === checked}
              tabIndex={index === start ? 0 : -1}
              className="cd-menu__item"
              onClick={() => pick(choice.id)}
            >
              <ChoiceLabel label={choice.label} />
            </button>
          ))}
          {onReceiveWithStealth !== undefined && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="cd-menu__item cd-menu__item--secondary"
              onClick={() => {
                close(true);
                onReceiveWithStealth();
              }}
            >
              Receive with Stealth
            </button>
          )}
        </div>
      )}
    </span>
  );
}

/**
 * A choice's words, its "(0x60FB…7ef0)" kept on one line: a narrow menu wraps
 * before the address, never inside it.
 */
function ChoiceLabel({ label }: { label: string }) {
  const split = /^(.*) (\([^()]*\))$/.exec(label);
  if (split === null) return <>{label}</>;
  return (
    <>
      {split[1]} <span className="cd-menu__nowrap">{split[2]}</span>
    </>
  );
}
