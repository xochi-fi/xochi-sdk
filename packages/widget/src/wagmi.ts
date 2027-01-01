import { getDefaultConfig, type Wallet } from "@rainbow-me/rainbowkit";
import {
  coinbaseWallet,
  metaMaskWallet,
  walletConnectWallet,
  safeWallet,
  rainbowWallet,
  baseAccount,
  ledgerWallet,
  safeheronWallet,
  bitskiWallet,
  trustWallet,
  okxWallet,
  bitgetWallet,
  binanceWallet,
  uniswapWallet,
  zerionWallet,
  safepalWallet,
  tokenPocketWallet,
} from "@rainbow-me/rainbowkit/wallets";
// Gnosis (id 100, native xDAI) ships in viem/wagmi chains; registered only
// under GNOSIS_ENABLED so the wallet network menu matches the trade selectors.
import {
  mainnet,
  arbitrum,
  optimism,
  base,
  polygon,
  gnosis,
  baseSepolia,
  sepolia,
} from "wagmi/chains";
// viem 2.48 has no Arc mainnet definition yet; we define it locally below.
import { ChainNotConfiguredError, createConnector, http, type Config } from "wagmi";
import { connect, getAccount, watchAccount, type GetAccountReturnType } from "wagmi/actions";
import { injected } from "wagmi/connectors";
import {
  fallback,
  defineChain,
  numberToHex,
  SwitchChainError,
  UserRejectedRequestError,
  type Chain,
} from "viem";
import {
  ARC_BROWSER_ENABLED,
  ARC_BROWSER_RPC_URL,
  CREDENTIAL_PROOF,
  GNOSIS_ENABLED,
  RPC_URLS,
  SITE_URL as CONFIGURED_SITE_URL,
  WALLETCONNECT_PROJECT_ID,
} from "./config.js";
import { isFirstPartyHost } from "./lib/hostBridge.js";
import { isIosUserAgent, isMobileUserAgent } from "./lib/mobileWallet.js";
import type { HostConnection } from "@xochi/widget-lib";

// Robinhood Chain is an Arbitrum Orbit L2 (native gas ETH, stablecoin USDG). It
// is not in wagmi/chains, so define it locally. viem defaults to eth_getLogs-safe
// behavior; the block explorer is Blockscout.
export const robinhood = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.mainnet.chain.robinhood.com"] },
  },
  blockExplorers: {
    default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" },
  },
});

// Arc mainnet (Circle L1, id 5042). USDC is the native gas token (18 dec
// protocol-level for gas; the ERC-20 representation uses 6 decimals). No ETH,
// no WETH -- stablecoin-only chain. App-owned balances are proxied through the
// Worker; this transport remains for wallet chain metadata and injected-wallet
// operations.
export const arc = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: {
    default: { http: [ARC_BROWSER_RPC_URL ?? "https://rpc.mainnet.arc.io"] },
  },
  blockExplorers: {
    default: { name: "Arc Explorer", url: "https://explorer.arc.io" },
  },
});

// Explicit RPC endpoints. viem's default public list rotates through hosts
// (e.g. eth.merkle.io) that do not set CORS headers, which breaks browser
// wallet operations. Each chain gets an ordered list -- an optional env
// override first, then PublicNode (CORS-friendly, key-free, reliable) as the
// primary, then the chain's own public RPC as a fallback. viem's `fallback`
// transport fails over to the next on error, so a single provider 5xx/401
// (mainnet.base.org 503) no longer drops balance reads. A fallback must answer
// eth_call and eth_getLogs with CORS headers: cloudflare-eth.com (-32603 on
// eth_call) and polygon-rpc.com ("API key disabled") were dead and are dropped.
// Override the primary via VITE_{CHAIN}_RPC_URL (Alchemy/Infura/axol-api later).
const env = RPC_URLS;
const rpcs: Record<string, Array<string | undefined>> = {
  mainnet: [env.mainnet, "https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"],
  arbitrum: [
    env.arbitrum,
    "https://arbitrum-one-rpc.publicnode.com",
    "https://arb1.arbitrum.io/rpc",
  ],
  optimism: [env.optimism, "https://optimism-rpc.publicnode.com", "https://mainnet.optimism.io"],
  // PublicNode has answered Base reads with 403 (2026-12-22): two fallbacks.
  base: [
    env.base,
    "https://base-rpc.publicnode.com",
    "https://mainnet.base.org",
    "https://base.drpc.org",
  ],
  polygon: [env.polygon, "https://polygon-bor-rpc.publicnode.com", "https://polygon.drpc.org"],
  // Every stealth scan covers this chain, so one failing RPC must not leave it incomplete.
  robinhood: [
    env.robinhood,
    "https://rpc.mainnet.chain.robinhood.com",
    "https://robinhood-rpc.publicnode.com",
  ],
  arc: [ARC_BROWSER_RPC_URL ?? "https://rpc.mainnet.arc.io"],
  gnosis: [env.gnosis, "https://gnosis-rpc.publicnode.com", "https://rpc.gnosischain.com"],
};

const transportOpts = { retryCount: 2, retryDelay: 1000, timeout: 10_000 };

const toTransport = (urls: Array<string | undefined>) =>
  fallback(urls.filter((u): u is string => !!u).map((u) => http(u, transportOpts)));

const transports = {
  [mainnet.id]: toTransport(rpcs.mainnet),
  [arbitrum.id]: toTransport(rpcs.arbitrum),
  [optimism.id]: toTransport(rpcs.optimism),
  [base.id]: toTransport(rpcs.base),
  [polygon.id]: toTransport(rpcs.polygon),
  [robinhood.id]: toTransport(rpcs.robinhood),
  [arc.id]: toTransport(rpcs.arc),
  [gnosis.id]: toTransport(rpcs.gnosis),
};

// WalletConnect project id. Override via VITE_WALLETCONNECT_PROJECT_ID; the
// literal fallback keeps dev/prod working when the env var is unset (this id is
// public, not a secret -- it only scopes WalletConnect relay usage).
//
// The id is registered and live at cloud.reown.com: the explorer-api returns
// 200 for it and 401 for an unregistered id. Domain allowlisting there gates
// only the WalletConnect Verify attestation (the "unverified dapp" warning), not
// whether the relay mints a pairing URI -- so an allowlist gap is NOT what breaks
// Safari connects. The Safari failure is in the relay pairing path itself (ITP /
// storage partitioning, or the async deep-link tripping the popup blocker).
const PROJECT_ID = WALLETCONNECT_PROJECT_ID;
const APP_DESCRIPTION = "Onchain Policy and Settlement Layer.";

/**
 * RainbowKit's id for the generic WalletConnect option. Not `"walletConnect"`
 * on purpose: for a wallet with that id, RainbowKit's `connectorsForWallets`
 * adds a second wagmi `walletConnect` connector with `showQrModal: true` (the
 * modal's "Need the official WalletConnect modal?" link), and
 * `@walletconnect/ethereum-provider` builds a Reown AppKit instance for it as
 * soon as wagmi asks the connector for its provider, i.e. on page load. AppKit
 * then fetches `api.web3modal.org/appkit/v1/project-limits` and posts its
 * `INITIALIZE` and `CONNECT_SUCCESS` events to `pulse.walletconnect.org/batch`.
 * Those two are AppKit's mandatory events (`EventsController.sendEvent`,
 * AppKit 1.8.19): they go out even with `features.analytics: false`, and the
 * provider's AppKit options (`convertWCMToAppKitOptions`) cannot pass
 * `features` through anyway. So the only way to send none is to never build
 * AppKit. RainbowKit's own QR code (`qrCode.getUri`) is the desktop flow, and
 * on mobile the option opens the `wc:` pairing URI, which the OS hands to an
 * installed WalletConnect wallet.
 *
 * The wagmi connector keeps id and type `walletConnect`, with RainbowKit's
 * `telemetryEnabled: false`, so `@walletconnect/core`'s own event client
 * (also `pulse.walletconnect.org/batch`) stays off too.
 */
export const WALLETCONNECT_QR_WALLET_ID = "walletConnectQr";

const walletConnectQrWallet: typeof walletConnectWallet = (params) => ({
  ...walletConnectWallet(params),
  id: WALLETCONNECT_QR_WALLET_ID,
  mobile: { getUri: (uri: string) => uri },
});

// Both pickers must be in mobile mode. RainbowKit also recognises touch
// iPads posing as Macs, but a bare "Mobile" token doesn't switch its modal.
// In particular, RainbowKit 2.2.10's SafePal has no qrCode.getUri.
function mobileShortcuts(): (typeof trustWallet)[] {
  if (typeof navigator === "undefined" || !isMobileUserAgent()) return [];
  if (
    !isIosUserAgent() &&
    !/android/i.test(navigator.userAgent) &&
    !(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  )
    return [];
  const wallets = [
    trustWallet,
    okxWallet,
    bitgetWallet,
    binanceWallet,
    uniswapWallet,
    zerionWallet,
    safepalWallet,
    tokenPocketWallet,
  ];
  // Only add pairing links. A factory can instead select an injected
  // provider, registering a second reconnect identity and listening for
  // accounts even in the standalone config created inside a frame.
  return wallets.map((create) => (params) => {
    const wallet = create(params);
    return wallet.mobile?.getUri ? wallet : { ...wallet, hidden: () => true };
  });
}

// dApp metadata origin for WalletConnect. metadata.url must match the serving
// origin or the WC Verify API flags a domain mismatch, so prefer the live origin
// (correct on prod, staging, and localhost) and fall back to the build-time site
// URL only when there is no window. metadata.icons wants an absolute https URL;
// point it at the 512px app icon that index.html already ships.
const SITE_URL = (typeof window !== "undefined" && window.location.origin) || CONFIGURED_SITE_URL;

// Explicit wallet list. The "Recommended" group leads with the one genuinely
// relay-free wallet: Coinbase Wallet uses the Coinbase Wallet SDK for its mobile
// connection, so it works even when the WalletConnect relay pairing fails on
// Safari. MetaMask and the generic WalletConnect option route through the WC
// relay on mobile (RainbowKit's metaMaskWallet wraps a WC pairing URI in a
// metamask.app.link deep link), so they stay subject to the same Safari relay
// issue and sit below Coinbase as fallbacks, not as the fix.
//
// The "More" group keeps Safe and Rainbow, which getDefaultWallets() would have
// installed by default -- dropping them would break Safe{Wallet} App embedding
// (institutional multisig) and the Rainbow option. They just no longer lead the
// list. EIP-6963 injected discovery (default-on with ssr:false) still surfaces
// desktop browser extensions on top of all of this.
//
// baseAccount (Coinbase's Base Account, a passkey ERC-4337 smart wallet) is the
// deprecation successor to coinbaseWallet, but it is NOT a drop-in: a smart
// account cannot produce the ecrecover-only ERC-3009 signature that the USDC
// Direct Auth path relies on. USDC's `receiveWithAuthorization` verifies with
// `ecrecover` and has no ERC-1271 fallback, so this is an on-chain fact about
// USDC, not something Xochi can verify its way around: a smart account is
// steered to Permit2 instead (`usePermit.ts` resolvePermitType), which costs a
// one-time on-chain allowance per token. So classic coinbaseWallet stays the
// EOA-capable relay-free lead, and baseAccount is offered as a secondary
// option. The deprecation warning on coinbaseWallet is suppressed on the
// Recommended wallets line for this reason.
//
// What is NO LONGER a reason to demote a smart account: Xochi's own signature
// verification. The worker verifies ERC-1271 (deployed) and ERC-6492
// (counterfactual) on the intent's origin chain (`handlers/intents/execute.ts`)
// and for SIWE (`handlers/wallet-session.ts`), and every supported chain now
// ships an `RPC_URL_<id>` (workers/api/wrangler.toml), so the xochi#364
// "silently 401s every smart-account signer" gap is closed. Only the ERC-3009
// constraint above still argues for an EOA lead.
//
// The "Institutional" group is EOA-class throughout, which is why it is worth a
// group of its own: hardware (Ledger), MPC custody (Safeheron -- MPC produces a
// plain ECDSA signature, so it is EOA-equivalent, NOT a smart account), and a
// hosted EOA (Bitski). All three therefore keep the gasless ERC-3009 USDC path
// with no allowance step, which is the cheapest route we serve -- the opposite
// tradeoff from baseAccount above.
//
// None of the three can arrive via EIP-6963: Ledger is not an extension at all
// (WalletConnect mobile/QR to Ledger Live), and Safeheron and Bitski are
// extensions that announce no `rdns` -- RainbowKit detects them by legacy
// `window.ethereum` flags (`isSafeheron` / `isBitski`). So unlike Rabby, Frame
// or Zerion, they are genuinely additive rather than duplicating discovery.
// Caveat: Ledger and the mobile relay wallets share the Safari relay issue
// above; adding it does not fix that, and is not meant to.
/**
 * The embedding page's wallet, lent over the @xochi/widget-lib bridge. An
 * injected connector over the bridge's EIP-1193 provider, so wagmi drives it
 * exactly like an extension; every request is a `xochi:rpc` the host answers.
 *
 * Listed as an option and connected when the user picks it. It is never
 * connected silently unless the host opted in (`autoConnect`): wagmi's
 * reconnect-on-mount asks every connector `isAuthorized()`, and an injected one
 * answers from `eth_accounts`, which a host wallet that is already connected to
 * the host page answers with its account. So `isAuthorized()` here is false
 * until the host says `autoConnect`, and the on-load connect itself is
 * `autoConnectHostWallet`.
 */
export const HOST_WALLET_ID = "xochiHost";
const HOST_CHAIN_CHECK_INTERVAL_MS = 250;
const HOST_CHAIN_CHECK_TIMEOUT_MS = 3_000;

export class WalletChainUnchangedError extends SwitchChainError {
  constructor(chain: string) {
    super(new Error(`The wallet did not switch to ${chain}`));
  }
}

export class HostWalletDisconnectedError extends SwitchChainError {
  constructor() {
    super(new Error("The wallet disconnected"));
  }
}

/** A relay can see the signature that derives the Stealth keys. */
export function refusesStealth(connector: { readonly id: string } | undefined): boolean {
  if (connector?.id !== HOST_WALLET_ID) return false;
  return !(
    "firstPartyHost" in connector &&
    typeof connector.firstPartyHost === "function" &&
    connector.firstPartyHost() === true
  );
}

export function hostWallet(bridge: HostConnection): Wallet {
  return {
    id: HOST_WALLET_ID,
    name: "This site's wallet",
    iconUrl:
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28'%3E%3Crect width='28' height='28' rx='6' fill='%23b8963e'/%3E%3Cpath d='M7 10h14v9H7z' fill='none' stroke='%23111' stroke-width='2'/%3E%3C/svg%3E",
    iconBackground: "#b8963e",
    installed: true,
    createConnector: (walletDetails) =>
      createConnector((wagmiConfig) => {
        const base = injected({
          target: () => ({
            id: HOST_WALLET_ID,
            name: "This site's wallet",
            provider: bridge.provider as never,
          }),
        })(wagmiConfig);
        let currentSwitch:
          | {
              chainId: number;
              add: (onAcknowledged?: () => void) => void;
              recheck: () => void;
              cancel: () => void;
              result: Promise<Chain>;
            }
          | undefined;
        async function changeChain(
          {
            chainId,
            addEthereumChainParameter,
          }: Parameters<NonNullable<typeof base.switchChain>>[0],
          onAddAcknowledged?: () => void,
        ) {
          const chain = wagmiConfig.chains.find((candidate) => candidate.id === chainId);
          if (!chain) throw new SwitchChainError(new ChainNotConfiguredError());
          if (currentSwitch) {
            if (onAddAcknowledged && currentSwitch.chainId === chainId) {
              currentSwitch.add(onAddAcknowledged);
              return currentSwitch.result;
            }
            throw new SwitchChainError(new Error("A network switch is in progress"));
          }

          const provider = bridge.provider;
          const target = numberToHex(chainId);
          let accepted = false;
          let adding = false;
          let recoverable = false;
          let addAcknowledged = false;
          let notifyAddAcknowledged: (() => void) | undefined;
          let observed = false;
          let chainEvent = 0;
          let finished = false;
          let activeRead: symbol | undefined;
          let readStartedAt = 0;
          let poll: ReturnType<typeof setInterval> | undefined;
          let timeout: ReturnType<typeof setTimeout> | undefined;
          let remaining = HOST_CHAIN_CHECK_TIMEOUT_MS;
          let startedAt = 0;
          let resolveSwitch!: () => void;
          let rejectSwitch!: (error: Error) => void;
          const result = new Promise<void>((resolve, reject) => {
            resolveSwitch = resolve;
            rejectSwitch = reject;
          });
          const finish = (error?: Error) => {
            if (finished) return;
            finished = true;
            if (error) rejectSwitch(error);
            else resolveSwitch();
          };
          const onChainChanged = (value: unknown) => {
            chainEvent += 1;
            observed = typeof value === "string" && Number(value) === chainId;
            if ((accepted || recoverable) && observed) finish();
          };
          const checkChain = async () => {
            if ((!accepted && !recoverable) || finished || activeRead) return;
            const read = Symbol();
            activeRead = read;
            readStartedAt = Date.now();
            const previousEvent = chainEvent;
            try {
              const current = await provider.request({ method: "eth_chainId" });
              if (
                !finished &&
                activeRead === read &&
                previousEvent === chainEvent &&
                typeof current === "string" &&
                Number(current) === chainId
              ) {
                wagmiConfig.emitter.emit("change", { chainId });
                finish();
              }
            } catch {
              // A resume can race the wallet transport. Retry within the same deadline.
            } finally {
              if (activeRead === read) activeRead = undefined;
            }
          };
          const recheck = () => {
            if (!recoverable || finished) return;
            // A previous read can stall along with the interactive request.
            // Only the latest read may publish a chain change.
            activeRead = undefined;
            void checkChain();
          };
          const stopChecks = () => {
            clearInterval(poll);
            clearTimeout(timeout);
            if (timeout !== undefined) remaining -= Date.now() - startedAt;
            timeout = undefined;
          };
          const onVisibility = () => {
            if (finished) return;
            if (document.visibilityState !== "visible") {
              stopChecks();
              return;
            }
            // The wallet can acknowledge while the browser is backgrounded.
            // Spend the verification budget only while the user is back.
            if (accepted && timeout === undefined) {
              startedAt = Date.now();
              poll = setInterval(() => void checkChain(), HOST_CHAIN_CHECK_INTERVAL_MS);
              timeout = setTimeout(
                () => finish(new WalletChainUnchangedError(chain.name)),
                remaining,
              );
            }
            if (
              recoverable &&
              (!activeRead || Date.now() - readStartedAt >= HOST_CHAIN_CHECK_INTERVAL_MS)
            )
              recheck();
            else void checkChain();
          };
          const cancel = () => finish(new HostWalletDisconnectedError());
          provider.on("chainChanged", onChainChanged);
          wagmiConfig.emitter.on("disconnect", cancel);
          const stopAvailability = bridge.onAvailability((available) => {
            if (!available) cancel();
          });
          document.addEventListener("visibilitychange", onVisibility);
          window.addEventListener("pageshow", onVisibility);

          const accept = () => {
            if (finished) return;
            accepted = true;
            if (observed) finish();
            else onVisibility();
          };
          const reject = (error: Error & { code?: number }) =>
            finish(
              error?.code === UserRejectedRequestError.code
                ? new UserRejectedRequestError(error)
                : new SwitchChainError(error),
            );
          const requestAdd = async (onAcknowledged?: () => void) => {
            if (finished) return;
            if (onAcknowledged) {
              recoverable = true;
              notifyAddAcknowledged = onAcknowledged;
              if (addAcknowledged) onAcknowledged();
            }
            if (adding) return;
            adding = true;
            chainEvent += 1;
            if (accepted) {
              stopChecks();
              accepted = false;
              activeRead = undefined;
              remaining = HOST_CHAIN_CHECK_TIMEOUT_MS;
            }
            observed = false;
            const options = onAcknowledged ? undefined : addEthereumChainParameter;
            const metadata: Chain = onAcknowledged ? robinhood : chain;
            const { default: explorer, ...otherExplorers } = metadata.blockExplorers ?? {};
            await provider.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  chainId: target,
                  chainName: options?.chainName ?? metadata.name,
                  nativeCurrency: options?.nativeCurrency ?? metadata.nativeCurrency,
                  rpcUrls: options?.rpcUrls?.length
                    ? options.rpcUrls
                    : [metadata.rpcUrls.default.http[0] ?? ""],
                  blockExplorerUrls:
                    options?.blockExplorerUrls ??
                    (explorer
                      ? [explorer.url, ...Object.values(otherExplorers).map(({ url }) => url)]
                      : undefined),
                  iconUrls: options?.iconUrls,
                },
              ],
            });
            if (finished) return;
            addAcknowledged = true;
            notifyAddAcknowledged?.();
            accept();
          };
          const add = (onAcknowledged?: () => void) =>
            void requestAdd(onAcknowledged).catch(reject);
          const requestSwitch = async () => {
            try {
              await provider.request({
                method: "wallet_switchEthereumChain",
                params: [{ chainId: target }],
              });
              if (!adding) accept();
            } catch (error) {
              // The explicit add takes over even if the previous switch never
              // answered. A late 4902 must not launch a second add request.
              if (finished || adding) return;
              const rpcError = error as {
                code?: number;
                data?: { originalError?: { code?: number } };
              };
              if (rpcError?.code === 4902 || rpcError?.data?.originalError?.code === 4902) add();
              else reject(error as Error);
            }
          };
          const completion = result.then(() => chain);
          currentSwitch = { chainId, add, recheck, cancel, result: completion };
          if (onAddAcknowledged) add(onAddAcknowledged);
          else void requestSwitch();
          try {
            return await completion;
          } finally {
            stopChecks();
            provider.removeListener("chainChanged", onChainChanged);
            wagmiConfig.emitter.off("disconnect", cancel);
            stopAvailability();
            document.removeEventListener("visibilitychange", onVisibility);
            window.removeEventListener("pageshow", onVisibility);
            currentSwitch = undefined;
          }
        }
        return {
          ...base,
          ...walletDetails,
          firstPartyHost: () => isFirstPartyHost(bridge),
          mobileMetaMask: () => isFirstPartyHost(bridge) && bridge.mobileMetaMask?.() === true,
          isAuthorized() {
            return bridge.autoConnect() ? base.isAuthorized.call(this) : Promise.resolve(false);
          },
          async connect<withCapabilities extends boolean = false>(
            parameters?: Parameters<typeof base.connect<withCapabilities>>[0],
          ) {
            const connectBase = base.connect<withCapabilities>;
            const { chainId, ...options } = parameters ?? {};
            // Mobile wallets can redirect on account requests and chain switches.
            // A read error fails the attempt instead of triggering an account prompt.
            const reconnecting = options.isReconnecting === true;
            const adopt =
              !reconnecting &&
              bridge.autoConnect() &&
              (await base.getAccounts.call(this)).length > 0;
            let result = await connectBase.call(this, {
              ...options,
              isReconnecting: reconnecting || adopt,
            });
            if (adopt && result.accounts.length === 0) {
              result = await connectBase.call(this, options);
            }
            // The account read can return empty even during an authorized reconnect.
            if (result.accounts.length === 0 || !chainId || result.chainId === chainId)
              return result;
            try {
              const chain = await this.switchChain!({ chainId });
              return { ...result, chainId: chain.id };
            } catch (error) {
              if ((error as { code?: number }).code === UserRejectedRequestError.code) throw error;
              return result;
            }
          },
          async disconnect() {
            currentSwitch?.cancel();
            await base.disconnect.call(this);
          },
          switchChain: (options: Parameters<typeof changeChain>[0]) => changeChain(options),
          addRobinhoodNetwork: (onAcknowledged: () => void = () => {}) =>
            changeChain({ chainId: robinhood.id }, onAcknowledged),
          recheckRobinhoodNetwork: () => currentSwitch?.recheck(),
        };
      }),
  };
}

/**
 * Whether this frame's own host-wallet auto-connect is in flight. Module scope
 * because React re-runs the effect that starts it (StrictMode, a config
 * change) and each run would otherwise start a second connect: a second
 * wallet prompt when the host wallet has no account to adopt.
 */
let hostAutoConnecting = false;

/** Wagmi is still settling a connection: its mount-time reconnect, or a connect. */
const settling = (status: GetAccountReturnType["status"]): boolean =>
  status === "reconnecting" || status === "connecting";

/**
 * Connect the embedding page's wallet on load when, and only when, the host
 * passed `autoConnect: true`: once per attachment of its wallet (widget-lib's
 * `onAutoConnect`). Otherwise it is an option in the connect modal like any
 * other wallet. Returns the unsubscribe. The connect adopts the host's
 * connection without a prompt (the `connect` override in `hostWallet`).
 *
 * Waits until wagmi is not settling a connection. Its mount-time reconnect
 * starts from the previous page's connections, restored from storage under
 * connector uids this page never created, and clears them only if it ends
 * still `reconnecting`: connecting during it left the stale connection beside
 * the live one, and Disconnect in the frame then fell back to it instead of
 * disconnecting. That reconnect may also end disconnected, so the wait ends in
 * a fresh check rather than a skip, and that check asks the bridge again: the
 * host may have detached its wallet or withdrawn `autoConnect` meanwhile, and
 * connecting then would prompt for a wallet the host no longer lends.
 */
export function autoConnectHostWallet(config: Config, bridge: HostConnection): () => void {
  let unwatch: (() => void) | undefined;
  const connectHost = (): void => {
    const connector = config.connectors.find((c) => c.id === HOST_WALLET_ID);
    if (!connector || hostAutoConnecting || getAccount(config).status === "connected") return;
    if (!bridge.available() || !bridge.autoConnect()) return;
    hostAutoConnecting = true;
    connect(config, { connector })
      .catch((err: unknown) => {
        console.error("[wagmi] Connecting the host wallet failed", err);
      })
      .finally(() => {
        hostAutoConnecting = false;
      });
  };
  const stop = bridge.onAutoConnect(() => {
    unwatch?.();
    unwatch = undefined;
    if (!settling(getAccount(config).status)) {
      connectHost();
      return;
    }
    unwatch = watchAccount(config, {
      onChange(account) {
        if (settling(account.status)) return;
        unwatch?.();
        unwatch = undefined;
        connectHost();
      },
    });
  });
  return () => {
    stop();
    unwatch?.();
  };
}

/**
 * The credential proof's testnets (Base Sepolia, Ethereum Sepolia), each on
 * the deploy's RPC, while `credentialProof` is live; otherwise no testnet is
 * registered and the wallet network menu is unchanged.
 */
export function credentialProofChains(): Chain[] {
  const settings = CREDENTIAL_PROOF;
  if (settings === undefined) return [];
  return settings.chains.map((entry) => {
    const chain = entry.chainId === baseSepolia.id ? baseSepolia : sepolia;
    return { ...chain, rpcUrls: { default: { http: [entry.rpcUrl] } } };
  });
}

/** One of `credentialProofChains()`: `chainId`'s, else the default chain's. */
export function credentialProofChain(chainId?: number): Chain | undefined {
  const chains = credentialProofChains();
  return chains.find((chain) => chain.id === chainId) ?? chains[0];
}

// StrictMode can discard a render's useMemo result, but not its config's
// connector initialization. Reuse one config for each bridge authority.
const hostConfigs = new WeakMap<HostConnection, Config>();

export function createWagmiConfig(bridge: HostConnection | null = null): Config {
  if (bridge !== null) {
    const cached = hostConfigs.get(bridge);
    if (cached) return cached;
  }
  const proofChains = credentialProofChains();
  const wagmiConfig = getDefaultConfig({
    appName: "Xochi",
    appDescription: APP_DESCRIPTION,
    appIcon: `${SITE_URL}/android-chrome-512x512.png`,
    projectId: PROJECT_ID,
    appUrl: SITE_URL,
    chains: [
      mainnet,
      arbitrum,
      optimism,
      base,
      polygon,
      robinhood,
      ...(ARC_BROWSER_ENABLED ? [arc] : []),
      ...(GNOSIS_ENABLED ? [gnosis] : []),
      ...proofChains,
    ] as const,
    transports: {
      ...transports,
      ...Object.fromEntries(
        proofChains.map((chain) => [chain.id, http(chain.rpcUrls.default.http[0], transportOpts)]),
      ),
    },
    ssr: false,
    // A frame's connection belongs to this host lease, never widget-origin
    // persistence or ambient injected-provider discovery.
    storage: bridge === null ? undefined : null,
    multiInjectedProviderDiscovery: bridge === null,
    wallets: [
      // The host connector exists only while the embedding page has actually
      // attached a provider. A frame alone is not a wallet choice.
      ...(bridge ? [{ groupName: "Embedding site", wallets: [() => hostWallet(bridge)] }] : []),
      {
        groupName: "Recommended",
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- classic Coinbase Wallet kept as the EOA relay-free lead: ERC-3009 needs ecrecover, which no smart account can provide (see note above)
        wallets: [coinbaseWallet, metaMaskWallet, walletConnectQrWallet],
      },
      {
        groupName: "More",
        wallets: [safeWallet, rainbowWallet, baseAccount, ...mobileShortcuts()],
      },
      {
        groupName: "Institutional",
        wallets: [ledgerWallet, safeheronWallet, bitskiWallet],
      },
    ],
  });
  if (bridge !== null) hostConfigs.set(bridge, wagmiConfig);
  return wagmiConfig;
}

/** Standalone config: no embedding page means no "This site's wallet" option. */
export const config = createWagmiConfig();
