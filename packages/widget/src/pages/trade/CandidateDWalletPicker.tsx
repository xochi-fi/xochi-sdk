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
import {
  Component,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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

const PICKER_FAILURE = "Something went wrong. Try again.";

interface Pairing {
  wallet: PickerWallet;
  uri: string | null;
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
  const { deepLink, qr } = useMemo(() => {
    if (uri === null) return {};
    try {
      return mobile
        ? { deepLink: details?.mobile?.getUri?.(uri) ?? uri }
        : { qr: buildQrSvg(details?.qrCode?.getUri(uri) ?? uri) };
    } catch {
      // React reports caught render errors to the root. Never pass it a pairing URI.
      throw new Error(PICKER_FAILURE);
    }
  }, [details, mobile, uri]);
  return (
    <div className="cd-wallet-picker__pairing">
      {uri === null ? (
        <p role="status">Preparing {wallet.name}…</p>
      ) : mobile ? (
        <>
          <p role="status">Approve in {wallet.name}.</p>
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

type OpenPickerProps = Pick<CandidateDWalletPickerProps, "onClose">;

function PickerDialog({
  title,
  firstRef,
  onClose,
  children,
}: OpenPickerProps & {
  title: string;
  firstRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const trapRef = useFocusTrap<HTMLDivElement>();
  useEffect(() => firstRef?.current?.focus(), [firstRef]);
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
          <h2>{title}</h2>
          <button type="button" className="cd-wallet-picker__close" onClick={onClose}>
            Close
          </button>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}

// Only the open picker can fail here. Use the same cleanup as Back and
// offer one explicit return to the list without repeating the request.
class PickerBoundary extends Component<
  OpenPickerProps & { children: ReactNode; onFailure: () => void },
  { failed: boolean; retried: boolean }
> {
  state = { failed: false, retried: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onFailure();
  }

  render() {
    const { onClose } = this.props;
    if (!this.state.failed) return this.props.children;
    return (
      <PickerDialog title="Connect wallet" onClose={onClose}>
        <p role="alert">{PICKER_FAILURE}</p>
        {!this.state.retried && (
          <button
            type="button"
            className="cd-wallet-picker__close"
            onClick={() => this.setState({ failed: false, retried: true })}
          >
            Back to wallets
          </button>
        )}
      </PickerDialog>
    );
  }
}

function WalletRows({
  connectors,
  row,
}: {
  connectors: readonly PickerConnector[];
  row: (wallet: PickerWallet, index: number) => ReactNode;
}) {
  const { recommended, more } = useMemo(() => pickerWallets(connectors), [connectors]);
  return (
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
  );
}

export function CandidateDWalletPicker({ open, onClose }: CandidateDWalletPickerProps) {
  const { isConnected } = useAccount();
  const { connectors, connect, error, isPending, reset, variables } = useConnect();
  const firstRef = useRef<HTMLButtonElement>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);

  useEffect(() => {
    if (open && isConnected) onClose();
  }, [isConnected, onClose, open]);
  // A closed picker forgets an unfinished attempt, so reopening starts clean.
  useEffect(() => {
    if (open) return;
    setPairing(null);
    reset();
  }, [open, reset]);

  const pairingConnector = pairing?.wallet.connector;
  useEffect(() => {
    if (!pairingConnector) return;
    const onMessage = ({ type, data }: { type: string; data?: unknown }) => {
      if (type !== "display_uri" || typeof data !== "string") return;
      setPairing((current) =>
        current?.wallet.connector === pairingConnector ? { ...current, uri: data } : current,
      );
      if (isMobileUserAgent()) {
        const link = pairingConnector.rkDetails?.mobile?.getUri?.(data) ?? data;
        window.location.href = link;
      }
    };
    pairingConnector.emitter.on("message", onMessage);
    return () => pairingConnector.emitter.off("message", onMessage);
  }, [pairingConnector]);

  if (!open) return null;

  const pending = variables?.connector;
  const choose = (wallet: PickerWallet) => {
    if (isPending) return;
    if (wallet.pairs) setPairing({ wallet, uri: null });
    connect(
      { connector: wallet.connector },
      {
        onError: (failure) => {
          console.warn(`[wallet-picker] ${wallet.name} did not connect`, failure);
          setPairing(null);
        },
      },
    );
  };
  const back = () => {
    setPairing(null);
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

  return (
    <PickerBoundary onClose={onClose} onFailure={back}>
      <PickerDialog
        title={pairing ? pairing.wallet.name : "Connect wallet"}
        onClose={onClose}
        firstRef={pairing ? undefined : firstRef}
      >
        {pairing ? (
          <PairingView pairing={pairing} onBack={back} />
        ) : (
          <WalletRows connectors={connectors} row={row} />
        )}
        {error && <p role="alert">Connection failed. Try again.</p>}
      </PickerDialog>
    </PickerBoundary>
  );
}
