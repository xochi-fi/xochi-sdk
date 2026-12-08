/**
 * The Candidate D recipient menu (`look: "candidate-d"`, staging only), the
 * To card's "Your wallet ⌄": a WAI-ARIA menu button whose choices follow the
 * settlement, as the artboard draws them:
 *   - Public: Enter name or address, Use From address, and Connect another
 *     wallet (when another browser wallet announces itself, EIP-6963);
 *   - Stealth: Generate new stealth address (a one-time address for the From
 *     wallet's own keys), Enter stealth-meta-address;
 *   - Shielded: Enter zk.money @tag.
 * "Enter …" opens the recipient sub-page (RecipientSheet); the chosen
 * recipient is checked there before Done takes it.
 *
 * Connect another wallet only READS an address: it asks the chosen wallet
 * for its account (`eth_requestAccounts` on that provider alone; wagmi's
 * connection, the From wallet, is untouched) and hands it to the sub-page to
 * check and confirm. The From wallet's own address is refused there.
 *
 * Keys: Enter, Space or ArrowDown on the button opens on the checked choice
 * (ArrowUp on the last); arrows, Home and End move; Enter or Space picks;
 * Escape closes back to the button; Tab closes.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Chevron } from "../../components/Chevron.js";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { useFocusKeeper } from "../../hooks/useFocusKeeper.js";

export type RecipientChoice = "enter" | "self" | "wallet";

/** An EIP-6963 announcement: a browser wallet's name, icon and provider. */
export interface AnnouncedWallet {
  info: { uuid: string; name: string; icon: string; rdns: string };
  provider: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };
}

/** The browser wallets that announce themselves (EIP-6963), in order. */
export function useAnnouncedWallets(enabled: boolean): AnnouncedWallet[] {
  const [wallets, setWallets] = useState<AnnouncedWallet[]>([]);
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onAnnounce = (event: Event): void => {
      const detail = (event as CustomEvent<AnnouncedWallet>).detail;
      if (!detail?.info?.uuid || typeof detail.provider?.request !== "function") return;
      setWallets((current) =>
        current.some((wallet) => wallet.info.uuid === detail.info.uuid)
          ? current
          : [...current, detail],
      );
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    return () => window.removeEventListener("eip6963:announceProvider", onAnnounce);
  }, [enabled]);
  return wallets;
}

interface Choice {
  id: RecipientChoice;
  label: string;
}

/** The menu's choices for a settlement (the artboard's labels). */
export function recipientChoices(
  mode: "public" | "stealth" | "shielded",
  connected: boolean,
  walletsAvailable: boolean,
): Choice[] {
  if (mode === "stealth")
    return [
      { id: "self", label: "Generate new stealth address" },
      { id: "enter", label: "Enter stealth-meta-address" },
    ];
  if (mode === "shielded") return [{ id: "enter", label: "Enter zk.money @tag" }];
  return [
    { id: "enter", label: "Enter name or address" },
    ...(connected ? [{ id: "self" as const, label: "Use From address" }] : []),
    ...(walletsAvailable
      ? [{ id: "wallet" as const, label: connected ? "Connect another wallet" : "Connect wallet" }]
      : []),
  ];
}

export function RecipientMenu({
  label,
  mode,
  current,
  connected,
  disabled,
  wallets,
  onChoose,
  triggerRef,
}: {
  /** What the button says now ("Your wallet", a name, an address). */
  label: string;
  mode: "public" | "stealth" | "shielded";
  /** The choice in force: "self" while the From wallet receives. */
  current: RecipientChoice;
  connected: boolean;
  disabled: boolean;
  wallets: readonly AnnouncedWallet[];
  onChoose: (choice: RecipientChoice) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const itemsRef = useRef<HTMLDivElement>(null);
  const choices = recipientChoices(mode, connected, wallets.length > 0);
  const checked = Math.max(
    0,
    choices.findIndex((choice) => choice.id === current),
  );

  const items = (): HTMLElement[] =>
    Array.from(itemsRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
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
      openAt(checked);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openAt(choices.length - 1);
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
        onClick={() => (open ? close(false) : openAt(checked))}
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
              aria-checked={index === checked && choice.id === current}
              tabIndex={-1}
              className="cd-menu__item"
              onClick={() => pick(choice.id)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/**
 * "Connect Wallet · To": the browser wallets that announced themselves. One
 * is asked for its account (that provider only; wagmi is untouched), and the
 * address goes on to the recipient sub-page to be checked and confirmed.
 */
export function RecipientWalletList({
  wallets,
  fromAddress,
  onAddress,
  onClose,
  portalTarget,
}: {
  wallets: readonly AnnouncedWallet[];
  /** The From wallet's address: refused as "another" wallet. */
  fromAddress: string | undefined;
  onAddress: (address: string) => void;
  onClose: () => void;
  portalTarget?: HTMLElement | null;
}) {
  const trapRef = useFocusTrap<HTMLDivElement>(true);
  const backRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  useFocusKeeper(true, trapRef, backRef);
  useEffect(() => backRef.current?.focus(), []);

  const ask = async (wallet: AnnouncedWallet): Promise<void> => {
    setBusy(wallet.info.uuid);
    setNote(`Approve in ${wallet.info.name}, then return here.`);
    try {
      const accounts = (await wallet.provider.request({ method: "eth_requestAccounts" })) as
        | string[]
        | undefined;
      const address = accounts?.[0];
      if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
        setNote(`${wallet.info.name} shared no address.`);
      } else if (fromAddress && address.toLowerCase() === fromAddress.toLowerCase()) {
        setNote(
          `That is the From wallet's address. Choose another account in ${wallet.info.name}, or use Use From address.`,
        );
      } else {
        onAddress(address);
        return;
      }
    } catch {
      setNote(`${wallet.info.name} didn't share an address. Try again or enter one.`);
    } finally {
      setBusy(null);
    }
  };

  return createPortal(
    <div
      ref={trapRef}
      className="cd-picker cd-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Connect Wallet, To"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="cd-picker__panel">
        <div className="cd-picker__head">
          <button
            ref={backRef}
            type="button"
            className="cd-picker__back"
            onClick={onClose}
            aria-label="Back"
          >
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
            Connect Wallet · <span className="cd-picker__side">To</span>
          </h2>
        </div>
        <p className="cd-sheet__question">
          The wallet only shares its address, to receive this swap. The From wallet stays connected.
        </p>
        <div className="cd-sheet__list" role="group" aria-label="Browser wallets">
          {wallets.map((wallet) => (
            <button
              key={wallet.info.uuid}
              type="button"
              className="cd-picker__row"
              disabled={busy !== null}
              onClick={() => void ask(wallet)}
            >
              <span className="cd-picker__icon" aria-hidden="true">
                <img src={wallet.info.icon} alt="" className="cd-picker__logo" />
              </span>
              <span className="cd-picker__text">
                <span className="cd-picker__symbol">{wallet.info.name}</span>
                <span className="cd-picker__muted">
                  {busy === wallet.info.uuid ? "Waiting for the wallet…" : "Share an address"}
                </span>
              </span>
            </button>
          ))}
        </div>
        <p className="cd-sheet__status" role="status">
          {note}
        </p>
      </div>
    </div>,
    portalTarget?.ownerDocument.body ?? document.body,
  );
}
