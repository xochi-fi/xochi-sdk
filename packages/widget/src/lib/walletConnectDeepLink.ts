/**
 * RainbowKit's record of the mobile deep link a WalletConnect connection was
 * made through. WalletConnect's sign client reads it on every request
 * (`handleDeeplinkRedirect`) and opens `<href>/wc?requestId=…&sessionTopic=…`
 * to bring the wallet app forward.
 *
 * For a named wallet the href is the app's link (`trust://wc`,
 * `uniswap://wc`), and that redirect is what the stepwise signing in
 * `useIntent` relies on. For the bare WalletConnect option
 * (`WALLETCONNECT_QR_WALLET_ID`), and for the named wallets that hand Android
 * the bare URI, it is the pairing URI cut at its query, `wc:<topic>@2`: the
 * redirect becomes `wc:<topic>@2/wc?requestId=…`, a pairing URI without its
 * relay protocol or key, which a wallet tries to pair and refuses instead of
 * coming forward. Forgetting that one record means no redirect is attempted,
 * and the stepwise prompt asks the user to switch apps themselves.
 */
export const WALLETCONNECT_DEEPLINK_CHOICE = "WALLETCONNECT_DEEPLINK_CHOICE";

/** Forgets the stored deep link if it is a bare `wc:` URI; keeps a named wallet's. Returns whether it forgot one. */
export function forgetBareWalletConnectDeepLink(storage: Storage | undefined): boolean {
  try {
    const raw = storage?.getItem(WALLETCONNECT_DEEPLINK_CHOICE);
    if (!raw) return false;
    const href: unknown = (JSON.parse(raw) as { href?: unknown } | null)?.href;
    if (typeof href !== "string" || !href.toLowerCase().startsWith("wc:")) return false;
    storage?.removeItem(WALLETCONNECT_DEEPLINK_CHOICE);
    return true;
  } catch {
    // Unreadable storage or a record that is not RainbowKit's JSON: nothing to forget.
    return false;
  }
}

/** `localStorage`, or undefined where reading it throws (sandboxed frames, blocked storage). */
export function browserLocalStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
