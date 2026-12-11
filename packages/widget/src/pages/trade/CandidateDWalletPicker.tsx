/**
 * Candidate D's wallet handoff. Classic continues to use RainbowKit's modal.
 *
 * Rows come from the same wagmi connectors RainbowKit builds (`wagmi.ts`), one
 * per wallet: every WalletConnect-backed wallet shares the connector id
 * `walletConnect`, so rows are keyed by `uid` and named and drawn from the
 * wallet's RainbowKit details (`rkDetails`), never de-duplicated by id.
 *
 * A wallet offered over WalletConnect (MetaMask without its extension, the
 * generic WalletConnect option, Rainbow, Ledger) has no UI of its own: its
 * connector runs with `showQrModal: false` and only emits the pairing URI as a
 * `display_uri` message. This picker draws that URI as a QR code on desktop,
 * and on mobile opens the wallet's deep link (`mobile.getUri`), with a link to
 * tap if the browser blocks the navigation.
 *
 * Only wallets that can work here are listed: a RainbowKit wallet that says it
 * is not installed and has no WalletConnect path (Safe outside the Safe app, a
 * missing extension) is left out, as is a bare injected connector with no
 * provider, and an EIP-6963 extension replaces RainbowKit's row for the same
 * wallet (`rdns`). Recommended is installed extensions, then RainbowKit's
 * "Recommended" group; everything else sits behind "More wallets".
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAccount, useConnect, type Connector } from "wagmi";
import type { WalletDetailsParams } from "@rainbow-me/rainbowkit";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { buildQrSvg } from "../../lib/qr.js";
import { isMobileUserAgent } from "../../lib/mobileWallet.js";

type WalletDetails = WalletDetailsParams["rkDetails"];
type PickerConnector = Connector & { rkDetails?: WalletDetails };

export const RECOMMENDED_GROUP = "Recommended";

interface PickerWallet {
  connector: PickerConnector;
  name: string;
  icon: WalletDetails["iconUrl"] | undefined;
  iconBackground: string | undefined;
  /** Connects over a WalletConnect pairing URI the picker must show or open. */
  pairs: boolean;
}

interface Pairing {
  wallet: PickerWallet;
  uri: string | null;
  /** This attempt's identity: a URI from an abandoned attempt is ignored. */
  attempt: symbol;
}

const hasInjectedProvider = (): boolean =>
  typeof window !== "undefined" && (window as { ethereum?: unknown }).ethereum != null;

const toWallet = (connector: PickerConnector): PickerWallet => {
  const details = connector.rkDetails;
  return {
    connector,
    name: details?.name ?? connector.name,
    icon: details?.iconUrl ?? connector.icon,
    iconBackground: details?.iconBackground,
    pairs: connector.type === "walletConnect",
  };
};

/** Recommended and More rows, in config order, with unusable wallets left out. */
export function pickerWallets(connectors: readonly PickerConnector[]): {
  recommended: PickerWallet[];
  more: PickerWallet[];
} {
  // EIP-6963 connectors carry no rkDetails; their id is the wallet's rdns.
  const discovered = connectors.filter(
    (connector) => !connector.rkDetails && connector.id !== "injected",
  );
  const discoveredIds = new Set(discovered.map((connector) => connector.id));
  const bareInjected = hasInjectedProvider()
    ? connectors.filter((connector) => !connector.rkDetails && connector.id === "injected")
    : [];
  const rainbowKit = connectors
    .filter((connector) => connector.rkDetails !== undefined)
    .filter((connector) => {
      const details = connector.rkDetails as WalletDetails;
      if (details.isWalletConnectModalConnector) return false;
      if (details.rdns !== undefined && discoveredIds.has(details.rdns)) return false;
      return details.installed !== false || connector.type === "walletConnect";
    })
    .sort((a, b) => {
      const left = a.rkDetails as WalletDetails;
      const right = b.rkDetails as WalletDetails;
      return left.groupIndex - right.groupIndex || left.index - right.index;
    });
  const inGroup = (connector: PickerConnector) =>
    connector.rkDetails?.groupName === RECOMMENDED_GROUP;
  return {
    recommended: [...discovered, ...rainbowKit.filter(inGroup)].map(toWallet),
    more: [...rainbowKit.filter((connector) => !inGroup(connector)), ...bareInjected].map(toWallet),
  };
}

function WalletIcon({ wallet }: { wallet: PickerWallet }) {
  const { icon } = wallet;
  const [src, setSrc] = useState(typeof icon === "string" ? icon : undefined);
  useEffect(() => {
    if (typeof icon !== "function") {
      setSrc(icon);
      return;
    }
    let live = true;
    icon().then(
      (resolved) => {
        if (live) setSrc(resolved);
      },
      (error: unknown) => {
        console.warn(`[wallet-picker] ${wallet.name} icon did not load`, error);
      },
    );
    return () => {
      live = false;
    };
  }, [icon, wallet.name]);
  if (src === undefined) {
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
        <path d="M4.5 7.5h15v11h-15z" />
        <path d="M7 7.5V5.75A1.75 1.75 0 0 1 8.75 4h8.5A1.75 1.75 0 0 1 19 5.75V7.5M16 12h3.5v3H16a1.5 1.5 0 0 1 0-3Z" />
      </svg>
    );
  }
  return <img src={src} alt="" style={{ background: wallet.iconBackground }} />;
}

function PairingView({ pairing, onBack }: { pairing: Pairing; onBack: () => void }) {
  const { wallet, uri } = pairing;
  const details = wallet.connector.rkDetails;
  const mobile = isMobileUserAgent();
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => backRef.current?.focus(), []);
  const deepLink = uri === null ? null : (details?.mobile?.getUri?.(uri) ?? uri);
  const qrValue = uri === null ? null : (details?.qrCode?.getUri(uri) ?? uri);
  const qr = useMemo(() => (qrValue === null ? null : buildQrSvg(qrValue)), [qrValue]);
  return (
    <div className="cd-wallet-picker__pairing">
      {uri === null ? (
        <p role="status">Preparing {wallet.name}…</p>
      ) : mobile ? (
        <>
          <p role="status">Opening {wallet.name}. Approve the connection there.</p>
          <a className="cd-wallet-picker__open" href={deepLink ?? uri}>
            Open {wallet.name}
          </a>
        </>
      ) : (
        <>
          <p role="status">Scan with {wallet.name} to connect.</p>
          {qr && (
            <svg
              className="cd-wallet-picker__qr"
              role="img"
              aria-label={`QR code to connect ${wallet.name}`}
              viewBox={`0 0 ${qr.size} ${qr.size}`}
              shapeRendering="crispEdges"
            >
              <rect width={qr.size} height={qr.size} fill="#fff" />
              <path d={qr.path} fill="#000" />
            </svg>
          )}
        </>
      )}
      <button ref={backRef} type="button" className="cd-wallet-picker__close" onClick={onBack}>
        Back to wallets
      </button>
    </div>
  );
}

interface CandidateDWalletPickerProps {
  open: boolean;
  onClose: () => void;
}

export function CandidateDWalletPicker({ open, onClose }: CandidateDWalletPickerProps) {
  const { isConnected } = useAccount();
  const { connectors, connect, error, isPending, reset, variables } = useConnect();
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const firstRef = useRef<HTMLButtonElement>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const currentAttempt = useRef<symbol | null>(null);
  const stopListening = useRef<(() => void) | null>(null);
  const endAttempt = useCallback(() => {
    stopListening.current?.();
    stopListening.current = null;
    currentAttempt.current = null;
    setPairing(null);
  }, []);
  useEffect(() => endAttempt, [endAttempt]);

  useEffect(() => {
    if (open && pairing === null) firstRef.current?.focus();
  }, [open, pairing]);
  useEffect(() => {
    if (open && isConnected) onClose();
  }, [isConnected, onClose, open]);
  // A closed picker forgets an unfinished attempt, so reopening starts clean.
  useEffect(() => {
    if (open) return;
    endAttempt();
    reset();
  }, [endAttempt, open, reset]);

  /**
   * Listen for this attempt's pairing URI before `connect()` starts, so the
   * first `display_uri` cannot be missed, and drop the listener when the
   * attempt ends (Back, close, a new choice): picking the same wallet again
   * shows only the new attempt's URI.
   */
  const listenForPairing = (wallet: PickerWallet): void => {
    stopListening.current?.();
    const attempt = Symbol(wallet.name);
    currentAttempt.current = attempt;
    const { connector } = wallet;
    const onMessage = ({ type, data }: { type: string; data?: unknown }) => {
      if (type !== "display_uri" || typeof data !== "string") return;
      if (currentAttempt.current !== attempt) return;
      setPairing((current) => (current?.attempt === attempt ? { ...current, uri: data } : current));
      if (isMobileUserAgent()) {
        window.location.href = connector.rkDetails?.mobile?.getUri?.(data) ?? data;
      }
    };
    connector.emitter.on("message", onMessage);
    stopListening.current = () => connector.emitter.off("message", onMessage);
    setPairing({ wallet, uri: null, attempt });
  };

  const { recommended, more } = useMemo(
    () => pickerWallets(connectors as readonly PickerConnector[]),
    [connectors],
  );

  if (!open) return null;

  const pending = variables?.connector;
  const choose = (wallet: PickerWallet) => {
    if (isPending) return;
    if (wallet.pairs) listenForPairing(wallet);
    const attempt = currentAttempt.current;
    connect(
      { connector: wallet.connector },
      {
        onError: (failure) => {
          console.warn(`[wallet-picker] ${wallet.name} did not connect`, failure);
          // Only this attempt's failure closes its pairing view.
          if (currentAttempt.current === attempt) endAttempt();
        },
      },
    );
  };
  const back = () => {
    endAttempt();
    reset();
  };

  const row = (wallet: PickerWallet, index: number) => (
    <button
      key={wallet.connector.uid}
      ref={index === 0 ? firstRef : undefined}
      type="button"
      className="cd-wallet-picker__row"
      aria-disabled={isPending || undefined}
      onClick={() => choose(wallet)}
    >
      <WalletIcon wallet={wallet} />
      <span>{wallet.name}</span>
      {isPending && pending && "uid" in pending && pending.uid === wallet.connector.uid && (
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
          <h2>{pairing ? pairing.wallet.name : "Connect wallet"}</h2>
          <button type="button" className="cd-wallet-picker__close" onClick={onClose}>
            Close
          </button>
        </header>
        {pairing ? (
          <PairingView pairing={pairing} onBack={back} />
        ) : (
          <>
            <div className="cd-wallet-picker__rows">{recommended.map(row)}</div>
            {more.length > 0 && (
              <details className="cd-wallet-picker__more">
                <summary>More wallets</summary>
                <div className="cd-wallet-picker__rows">
                  {more.map((wallet, i) => row(wallet, recommended.length + i))}
                </div>
              </details>
            )}
          </>
        )}
        {error && <p role="alert">Wallet connection failed. Try again or choose another wallet.</p>}
      </section>
    </div>,
    document.body,
  );
}
