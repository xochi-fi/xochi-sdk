/** Candidate D's wallet handoff. Classic continues to use RainbowKit's modal. */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useAccount, useConnect } from "wagmi";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";

interface CandidateDWalletPickerProps {
  open: boolean;
  onClose: () => void;
}

const connectorKey = (connector: { id: string; uid: string }): string =>
  `${connector.id}:${connector.uid}`;

export function CandidateDWalletPicker({ open, onClose }: CandidateDWalletPickerProps) {
  const { isConnected } = useAccount();
  const { connectors, connect, error, isPending, variables } = useConnect();
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) firstRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (open && isConnected) onClose();
  }, [isConnected, onClose, open]);

  if (!open) return null;

  // Config order is the product recommendation order. De-duplicate SDK aliases
  // while keeping every remaining connector available behind the disclosure.
  const unique = connectors.filter(
    (connector, index) => connectors.findIndex((item) => item.id === connector.id) === index,
  );
  const recommended = unique.slice(0, 3);
  const more = unique.slice(3);
  const pending = variables?.connector;

  const row = (connector: (typeof connectors)[number], index: number) => (
    <button
      key={connectorKey(connector)}
      ref={index === 0 ? firstRef : undefined}
      type="button"
      className="cd-wallet-picker__row"
      disabled={isPending}
      onClick={() => connect({ connector })}
    >
      {connector.icon ? (
        <img src={connector.icon} alt="" />
      ) : (
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
          <path d="M4.5 7.5h15v11h-15z" />
          <path d="M7 7.5V5.75A1.75 1.75 0 0 1 8.75 4h8.5A1.75 1.75 0 0 1 19 5.75V7.5M16 12h3.5v3H16a1.5 1.5 0 0 1 0-3Z" />
        </svg>
      )}
      <span>{connector.name}</span>
      {isPending && pending && "uid" in pending && pending.uid === connector.uid && (
        <span role="status">Connecting…</span>
      )}
    </button>
  );

  return createPortal(
    <div
      ref={trapRef}
      className="cd-wallet-picker"
      role="dialog"
      aria-modal="true"
      aria-label="Connect wallet"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <section className="cd-wallet-picker__panel">
        <header>
          <h2>Connect wallet</h2>
          <button type="button" className="cd-wallet-picker__close" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="cd-wallet-picker__rows">{recommended.map(row)}</div>
        {more.length > 0 && (
          <details className="cd-wallet-picker__more">
            <summary>More wallets</summary>
            <div className="cd-wallet-picker__rows">
              {more.map((connector, i) => row(connector, i + 3))}
            </div>
          </details>
        )}
        {error && <p role="alert">Wallet connection failed. Try again or choose another wallet.</p>}
      </section>
    </div>,
    document.body,
  );
}
