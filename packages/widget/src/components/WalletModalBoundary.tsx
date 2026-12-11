import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";

/** Remounts after this many render errors; after that the notice stays. */
export const WALLET_MODAL_MAX_RECOVERIES = 3;

interface Props {
  children: ReactNode;
  /** Told of each caught error, before the subtree remounts. */
  onError?: (error: Error) => void;
}

interface State {
  /** Set by a render error until `componentDidCatch` counts it. */
  failed: boolean;
  /** Render errors so far; also the key that remounts the subtree. */
  errors: number;
}

/**
 * Keeps a render error inside RainbowKit's provider (its connect modal, e.g.
 * the WalletConnect QR, which `cuer` 0.0.3 on `qr` >= 0.6 throws in with
 * `invalid border=0`) from unmounting the widget. React unmounts the whole
 * root on an uncaught render error; this catches it and remounts the
 * subtree, which closes the modal and keeps the wallet connection (wagmi's
 * state sits above it). State below it, such as a typed amount, is reset.
 * After `WALLET_MODAL_MAX_RECOVERIES` errors it shows a reload notice
 * instead of looping.
 */
export class WalletModalBoundary extends Component<Props, State> {
  override state: State = { failed: false, errors: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Wallet view failed; remounting the widget", error, info.componentStack);
    this.props.onError?.(error);
    this.setState(({ errors }) => ({ failed: false, errors: errors + 1 }));
  }

  override render(): ReactNode {
    if (this.state.errors > WALLET_MODAL_MAX_RECOVERIES) {
      return (
        <p role="alert" className="xochi-wallet-error">
          The wallet options failed to load. Reload the page to try again.
        </p>
      );
    }
    if (this.state.failed) return null;
    return <Fragment key={this.state.errors}>{this.props.children}</Fragment>;
  }
}
