import type { ProviderNameSetting } from "./credential/providerCatalog.js";
import { isLongTailSellerWindow, type LongTailSellerPins } from "@xochi/signer";
import { firstPartyOrigins } from "./lib/hostOrigin.js";
import { parseEmbedParams, type EmbedParams } from "@xochi/widget-lib";
import { isAddress, zeroAddress } from "viem";
import {
  SUPPORTED_CHAIN_IDS,
  trustedPullRecipients,
  type PinnedEscrows,
  type PinnedPullRecipients,
} from "@xochi/client";
import type { MetatarzNetwork } from "./pages/send/metatarz.js";
import { parseCredentialProofSettings, type CredentialProofConfig } from "./credential/settings.js";
import type { IdkitLauncher } from "./credential/worldIdKit.js";
import { resolveEmbedPresentations, resolveWidgetLook, type WidgetLook } from "./look.js";
import type { EmbedPresentation } from "@xochi/widget-lib";

/** Deployment settings only. Trading policy and security checks remain in the public packages. */
export interface WidgetSettings {
  apiUrl: string;
  /** Non-production Peer deployments require explicit host configuration. */
  peerEnvironment?: "production" | "preproduction" | "staging";
  /**
   * Which deployment this build is. `"staging"` admits the staging-only
   * surfaces (`look`, World ID in `credentialProof`) whatever Peer environment
   * it trades on. Unset: a build is staging only when `peerEnvironment` is
   * `"staging"`, as before this setting existed.
   */
  deployment?: "production" | "staging";
  /**
   * Peer referral code (six alphanumeric characters) attached to payment-app
   * cash-out deposits. Unset by default, and then no code is sent. Enable only
   * after legal sign-off on Peer referral income; never hard-coded.
   */
  peerReferralCode?: string;
  /**
   * Per-operation canary cap: the most Base USDC (canonical atomic units, e.g.
   * "5000000" for 5 USDC) one payment-app cash-out may deposit. Unset means no
   * cap beyond Peer's own live limits.
   */
  offrampCanaryCapAtomic?: string;
  /**
   * The Buy equivalent: the most Base USDC (canonical atomic units) one Peer
   * purchase may receive. Unset means no cap beyond Peer's own live limits.
   */
  onrampCanaryCapAtomic?: string;
  authApiUrl?: string;
  development?: boolean;
  appVersion?: string;
  siteUrl?: string;
  /** Require this exact parent origin for iframe bridge messages when configured. */
  hostOrigin?: string;
  /**
   * `"candidate-d"` renders the Candidate D v2.1 look for staging review
   * (`look.ts`); default `"classic"`. Ignored unless this is a staging build
   * (`deployment`); any other value fails configuration.
   */
  look?: WidgetLook;
  /** Alternate presentations that a typed frame parameter may select for this deployment. */
  embedPresentations?: readonly EmbedPresentation[];
  /**
   * IDKit for World ID, from `@xochi/widget/world-id` (`launchIdkit`), with
   * the optional peer `@worldcoin/idkit-core` installed. Without it World ID
   * is not connectable, even where `credentialProof.worldId` is set.
   */
  worldIdLauncher?: IdkitLauncher;
  /**
   * Space-separated explicit origins allowed to relay Stealth setup, and whose
   * relayed wallet may sign in (EIP-4361). A host the Worker allows for CORS but
   * not listed here (production's es.xochi.fi) is refused both.
   */
  firstPartyHosts?: string;
  walletConnectProjectId?: string;
  rpcUrls?: Partial<
    Record<
      "mainnet" | "arbitrum" | "optimism" | "base" | "polygon" | "robinhood" | "gnosis",
      string
    >
  >;
  arcRpcUrl?: string;
  arcLive?: boolean;
  /**
   * Offers long-tail tokens (MAGIC) to sell, on routes the live matrix lists.
   * A firm sale also needs `longTailDeployment`. Default off: such a token
   * appears nowhere in the widget.
   */
  longTailOriginsLive?: boolean;
  /**
   * Operator-pinned sellers from a reviewed deployment, keyed by origin chain.
   * Narrows `TRUSTED_LONG_TAIL_SELLERS` (@xochi/client); a window it does not
   * cover is dropped, never trusted. Unset narrows nothing; `{}` trusts none.
   */
  longTailSellers?: LongTailSellerPins;
  /**
   * The Riddler deployment behind this host's Xochi API (its base URL). Selects
   * that deployment's sellers in `TRUSTED_LONG_TAIL_SELLERS`; unset trusts none.
   */
  longTailDeployment?: string;
  /**
   * Offers payouts in ETH, and in WETH bought with another token, on the
   * expanded routes the live matrix lists. WETH from a long-tail sale needs
   * only `longTailOriginsLive`. Default off.
   */
  ethDestinationsLive?: boolean;
  btcSolDestinationsLive?: boolean;
  gnosisLive?: boolean;
  recipientReceiptsLive?: boolean;
  /** Offer wallet high-fee review when the Worker returns an acknowledgement challenge. */
  highFeeAcknowledgementLive?: boolean;
  /**
   * Stealth identity v2: a new Stealth setup creates a random identity sealed under a passkey
   * (docs/stealth-identity-v2.md) and never asks for the wallet signature. Off unless exactly
   * `true`; off, setup is today's signature flow. Its strings await owner approval
   * (`src/lib/stealthIdentityCopy.ts`), so no deploy turns it on yet.
   */
  stealthIdentityV2Live?: boolean;
  /** Independent, default-off opt-in for read-only backup recovery and rewrapping. */
  stealthIdentityRecoveryLive?: boolean;
  /**
   * Offer Canton as a destination (Base USDC -> Canton Coin through the Base
   * `RiddlerEscrow`). Off unless exactly `true`: a deploy turns it on per build
   * (staging), never from capabilities. Even on, Canton is offered only while
   * the live matrix advertises it with an exact route, and escrow quotes bind
   * only to `escrows`. Off, Canton is selectable nowhere and no escrow pin
   * reaches the machine.
   */
  cantonLive?: boolean;
  /**
   * @deprecated Ignored since item 416. The scanner always matches both payout
   * shapes, `address(P')` first then the legacy counterfactual, on every chain that
   * pins a Simple7702 delegate (SPEC §2.4: a client keeps both matchers), and an
   * `eip7702` payment is always claimable. Riddler switches payouts per chain
   * (`XOCHI_STEALTH_PAYOUT_CHAINS`); no widget setting has to follow it. Accepted so
   * existing configs keep type-checking.
   */
  stealthPayout?: "simple_account" | "eip7702";
  /**
   * Trade recipient autofill from Metatarz for a Canton destination on the same
   * network, and the public MainNet receipt check in a delivered Canton order's
   * status. Never shown on Send. Off when unset.
   */
  metatarz?: { network: MetatarzNetwork };
  /**
   * Narrows the origin-pull recipients pinned in `@xochi/client`
   * (`TRUSTED_PULL_RECIPIENTS`, per chain and method); it can never widen them.
   * A list keeps only the pinned addresses it names: any other address is
   * dropped, and a list left empty refuses that method. An omitted list (or
   * an omitted `solverPin`) keeps the pinned addresses as they are. Never
   * populated from API capabilities.
   */
  solverPin?: {
    erc3009Allowlist?: readonly string[];
    /** Replaces `erc3009Allowlist` for the origin chains it names. */
    erc3009AllowlistByChain?: Readonly<Partial<Record<number, readonly string[]>>>;
    permit2Allowlist?: readonly string[];
    /**
     * @deprecated Every pull is pinned. Kept so existing configs type-check;
     * its one effect: an empty `erc3009Allowlist` without `requirePin: true`
     * (formerly "ERC-3009 unpinned") keeps the pinned ERC-3009 addresses.
     */
    requirePin?: boolean;
  };
  depositAttestationSigner: string;
  /**
   * The deploy's `RiddlerEscrow` per origin chain, from a deployment manifest
   * the operator reviewed (Base MainNet: `{ 8453: "0x4438...feCb" }`), never
   * from API capabilities or a quote. Only escrow quotes bind to it, and only
   * while `cantonLive` is on; absent, every escrow quote is refused. Each entry
   * must be a nonzero address, EIP-55 checksummed when mixed-case.
   */
  escrows?: PinnedEscrows;
  /**
   * ERC-8262 credential proof (0x04): the widget's own wallet gets a credential
   * from `issuerUrl`, proves it in the browser and submits it to the Oracle of
   * the deployment for `chainId` (84532 or 11155111). Off unless `live` is
   * exactly `true`; nothing else here is read while it is off. The deployment
   * comes from `deployment` (an ERC-8262 `deployments/<chainId>.json`) or, when
   * absent, `@xochi/sdk`'s published copy, which refuses an unpublished chain.
   * `rpcUrl` and `issuerUrl` must be https (http only for localhost or
   * 127.0.0.1). CSP and COOP/COEP needs: README "Credential proof".
   * `chains` offers both testnets instead (the first the default), each with
   * its own RPC and issuer.
   */
  credentialProof?: {
    live?: boolean;
    chainId?: number;
    rpcUrl?: string;
    issuerUrl?: string;
    deployment?: unknown;
    /**
     * World ID as a connectable provider on the one chain (staging only):
     * the World app's public values and the chain's World ID issuer. With
     * `chains`, set it on each chain instead.
     */
    worldId?: WorldIdSetting;
    chains?: readonly {
      chainId: number;
      rpcUrl: string;
      issuerUrl: string;
      deployment?: unknown;
      worldId?: WorldIdSetting;
    }[];
    jurisdictionId?: number;
    jurisdictionIds?: readonly number[];
    proofTypes?: readonly number[];
    /** Display names by chain id, then decimal provider id: `{ "84532": { "1": "Xochi test issuer" } }`. */
    providerNames?: Record<string, Record<string, ProviderNameSetting>>;
  };
}

/** `credentialProof.worldId`: public World app values and the chain's World ID issuer. */
export interface WorldIdSetting {
  appId: string;
  rpId: string;
  action: string;
  environment: "production" | "staging";
  issuerUrl: string;
}

export let PEER_ENVIRONMENT: NonNullable<WidgetSettings["peerEnvironment"]> = "production";
/** The chain held Stealth addresses sell on: Base Sepolia in a staging build. Read at call time. */
export let CASHOUT_CHAIN: 8453 | 84532 = 8453;
export let PEER_REFERRAL_CODE: string | undefined;
export let OFFRAMP_CANARY_CAP_ATOMIC: string | undefined;
export let ONRAMP_CANARY_CAP_ATOMIC: string | undefined;
export let API_URL = "https://api.xochi.fi";
export let AUTH_API_URL = API_URL;
export let isDevelopment = false;
export let APP_VERSION = "dev";
export let FIRST_PARTY_HOST_ORIGINS: readonly string[] = [];
export let HOST_ORIGIN: string | undefined;
export let SITE_URL = "https://xochi.fi";
export let WALLETCONNECT_PROJECT_ID = "a992784b090fa32d560ea6d4136d431f";
export let RPC_URLS: NonNullable<WidgetSettings["rpcUrls"]> = {};
export let ARC_BROWSER_RPC_URL: string | undefined;
export let ARC_BROWSER_ENABLED = false;
export let GNOSIS_ENABLED = false;
export let RECIPIENT_RECEIPTS_LIVE = false;
export let HIGH_FEE_ACKNOWLEDGEMENT_LIVE = false;
/** `WidgetSettings.stealthIdentityV2Live`. Reassigned by `configureWidget`: read it at call time. */
export let STEALTH_IDENTITY_V2_LIVE = false;
export let STEALTH_IDENTITY_RECOVERY_LIVE = false;
/** `WidgetSettings.cantonLive`. Reassigned by `configureWidget`: read it at call time, never at module load. */
export let CANTON_DESTINATION_LIVE = false;
export let expandedTradeRoutes: Readonly<{ longTail: boolean; eth: boolean; btcSol: boolean }> =
  Object.freeze({ longTail: false, eth: false, btcSol: false });
export let METATARZ_NETWORK: MetatarzNetwork | undefined;
/** The pinned pull recipients, narrowed by `solverPin`. Read at call time. */
export let PULL_RECIPIENTS: PinnedPullRecipients = trustedPullRecipients();
export let SOLVER_PIN: {
  erc3009Allowlist: readonly string[];
  erc3009AllowlistByChain?: Readonly<Partial<Record<number, readonly string[]>>>;
  permit2Allowlist: readonly string[];
  requirePin: boolean;
} = solverPinFor(PULL_RECIPIENTS);
export let LONG_TAIL_SELLERS: WidgetSettings["longTailSellers"];
export let LONG_TAIL_DEPLOYMENT: string | undefined;
export let DEPOSIT_ATTESTATION_PIN = { signer: "" };
export let ESCROW_PINS: PinnedEscrows | undefined;
/** `WidgetSettings.credentialProof` while live, else undefined. Read at call time. */
export let CREDENTIAL_PROOF: CredentialProofConfig | undefined;
/** The document's deployment look or typed embed presentation. Read at call time. */
export let WIDGET_LOOK: WidgetLook = "classic";
/**
 * The deployment look this document's settings resolved to (`look`, honoured
 * only in a staging build: `deployment`). Read-only, for hosts that check
 * their own configuration; a frame's typed presentation is not included.
 */
export function widgetLook(): WidgetLook {
  return WIDGET_LOOK;
}
/** Per-frame presentations this deployment explicitly admits. */
export let EMBED_PRESENTATIONS: readonly EmbedPresentation[] = Object.freeze([]);
/** `WidgetSettings.worldIdLauncher`, or undefined (World ID not connectable). */
export let WORLD_ID_LAUNCHER: IdkitLauncher | undefined;

let configured = false;

/** Configure once per document, before rendering either lazy public entry point. */
export function configureWidget(settings: WidgetSettings): void {
  if (configured)
    throw new Error("Widget settings are immutable for this document; reload to change them.");
  if (
    settings.peerEnvironment !== undefined &&
    !["production", "preproduction", "staging"].includes(settings.peerEnvironment)
  )
    throw new Error("Invalid Peer environment");
  if (settings.deployment !== undefined && !["production", "staging"].includes(settings.deployment))
    throw new Error("Invalid deployment");
  const staging =
    settings.deployment !== undefined
      ? settings.deployment === "staging"
      : settings.peerEnvironment === "staging";
  if (
    settings.peerReferralCode !== undefined &&
    !/^[A-Za-z0-9]{6}$/.test(settings.peerReferralCode)
  )
    throw new Error("Invalid Peer referral code");
  if (
    settings.offrampCanaryCapAtomic !== undefined &&
    !/^[1-9][0-9]{0,30}$/.test(settings.offrampCanaryCapAtomic)
  )
    throw new Error("Invalid cash-out canary cap");
  if (
    settings.onrampCanaryCapAtomic !== undefined &&
    !/^[1-9][0-9]{0,30}$/.test(settings.onrampCanaryCapAtomic)
  )
    throw new Error("Invalid purchase canary cap");
  if (settings.worldIdLauncher !== undefined && typeof settings.worldIdLauncher !== "function")
    throw new Error("Invalid World ID launcher");
  const look = resolveWidgetLook(settings.look, {
    staging,
  });
  const embedPresentations = resolveEmbedPresentations(settings.embedPresentations);
  const credentialProof =
    settings.credentialProof?.live === true
      ? parseCredentialProofSettings(settings.credentialProof, {
          staging,
        })
      : undefined;
  const escrows =
    settings.escrows === undefined
      ? undefined
      : Object.entries(settings.escrows).map(([chainId, escrow]) => {
          const address = typeof escrow === "string" ? escrow.trim() : "";
          // strict: a mixed-case pin must carry a valid EIP-55 checksum.
          if (
            !/^[1-9][0-9]*$/.test(chainId) ||
            !isAddress(address, { strict: true }) ||
            address.toLowerCase() === zeroAddress
          )
            throw new Error("Invalid escrow pin");
          return [chainId, address] as const;
        });
  PEER_ENVIRONMENT = settings.peerEnvironment ?? "production";
  CASHOUT_CHAIN = staging ? 84532 : 8453;
  PEER_REFERRAL_CODE = settings.peerReferralCode;
  OFFRAMP_CANARY_CAP_ATOMIC = settings.offrampCanaryCapAtomic;
  ONRAMP_CANARY_CAP_ATOMIC = settings.onrampCanaryCapAtomic;
  API_URL = settings.apiUrl;
  AUTH_API_URL = settings.authApiUrl || API_URL;
  isDevelopment = settings.development ?? false;
  APP_VERSION = settings.appVersion ?? "dev";
  HOST_ORIGIN = settings.hostOrigin;
  FIRST_PARTY_HOST_ORIGINS = firstPartyOrigins(settings.firstPartyHosts ?? "");
  SITE_URL = settings.siteUrl || "https://xochi.fi";
  WALLETCONNECT_PROJECT_ID = settings.walletConnectProjectId ?? WALLETCONNECT_PROJECT_ID;
  RPC_URLS = Object.freeze({ ...settings.rpcUrls });
  ARC_BROWSER_RPC_URL = settings.arcRpcUrl?.trim() || undefined;
  ARC_BROWSER_ENABLED = settings.arcLive === true && ARC_BROWSER_RPC_URL !== undefined;
  GNOSIS_ENABLED = settings.gnosisLive === true;
  RECIPIENT_RECEIPTS_LIVE = settings.recipientReceiptsLive ?? false;
  STEALTH_IDENTITY_V2_LIVE = settings.stealthIdentityV2Live === true;
  HIGH_FEE_ACKNOWLEDGEMENT_LIVE = settings.highFeeAcknowledgementLive === true;
  STEALTH_IDENTITY_RECOVERY_LIVE = settings.stealthIdentityRecoveryLive === true;
  CANTON_DESTINATION_LIVE = settings.cantonLive === true;
  expandedTradeRoutes = Object.freeze({
    longTail: settings.longTailOriginsLive === true,
    eth: settings.ethDestinationsLive === true,
    btcSol: settings.btcSolDestinationsLive === true,
  });
  METATARZ_NETWORK = (["canton:mainnet", "canton:testnet"] as const).find(
    (network) => network === settings.metatarz?.network,
  );
  const normalize = (addresses: readonly string[]): readonly string[] =>
    Object.freeze(addresses.map((address) => address.trim().toLowerCase()).filter(Boolean));
  const solverPin = settings.solverPin ?? {};
  const erc3009AllowlistByChain = Object.freeze(
    Object.fromEntries(
      Object.entries(solverPin.erc3009AllowlistByChain ?? {}).map(([chainId, addresses]) => {
        const pins = normalize(addresses ?? []);
        if (
          !SUPPORTED_CHAIN_IDS.some((id) => String(id) === chainId) ||
          pins.length === 0 ||
          pins.some((pin) => !isAddress(pin) || pin === zeroAddress)
        ) {
          throw new Error("Invalid chain-specific ERC-3009 pin");
        }
        return [chainId, pins] as const;
      }),
    ),
  );
  const erc3009 =
    solverPin.erc3009Allowlist === undefined ||
    (solverPin.erc3009Allowlist.length === 0 && solverPin.requirePin !== true)
      ? undefined
      : normalize(solverPin.erc3009Allowlist);
  const pullRecipients = trustedPullRecipients({
    ...(erc3009 ? { erc3009 } : {}),
    erc3009ByChain: erc3009AllowlistByChain,
    ...(solverPin.permit2Allowlist ? { permit2: normalize(solverPin.permit2Allowlist) } : {}),
  });
  LONG_TAIL_SELLERS =
    settings.longTailSellers &&
    Object.freeze(
      Object.fromEntries(
        Object.entries(settings.longTailSellers).map(([chainId, windows]) => {
          if (
            !SUPPORTED_CHAIN_IDS.some((id) => String(id) === chainId) ||
            !Array.isArray(windows) ||
            windows.length === 0 ||
            !windows.every(isLongTailSellerWindow)
          ) {
            throw new Error("Invalid long-tail origin seller pin windows");
          }
          return [
            chainId,
            Object.freeze(
              windows.map(({ seller, valid_from, valid_until }) =>
                Object.freeze({ seller, valid_from, valid_until }),
              ),
            ),
          ];
        }),
      ),
    );
  LONG_TAIL_DEPLOYMENT = settings.longTailDeployment;
  PULL_RECIPIENTS = pullRecipients;
  SOLVER_PIN = solverPinFor(pullRecipients);
  DEPOSIT_ATTESTATION_PIN = Object.freeze({
    signer: settings.depositAttestationSigner.trim().toLowerCase(),
  });
  ESCROW_PINS = escrows === undefined ? undefined : Object.freeze(Object.fromEntries(escrows));
  CREDENTIAL_PROOF = credentialProof;
  WIDGET_LOOK = look;
  EMBED_PRESENTATIONS = embedPresentations;
  WORLD_ID_LAUNCHER = settings.worldIdLauncher;
  configured = true;
}

/**
 * The machine's approval-step pin (`MachineConfig.solverPin`) derived from the
 * pull-recipient pin, so the two gates accept the same addresses: ERC-3009 per
 * chain, and a chain with none refuses. Permit2 has no per-chain list there,
 * so the per-chain Permit2 binding is the ingest check on `PULL_RECIPIENTS`.
 */
function solverPinFor(pins: PinnedPullRecipients): typeof SOLVER_PIN {
  const lower = (list: string | readonly string[] | null | undefined): string[] =>
    (typeof list === "string" ? [list] : (list ?? [])).map((address) => address.toLowerCase());
  return Object.freeze({
    erc3009Allowlist: Object.freeze([]),
    erc3009AllowlistByChain: Object.freeze(
      Object.fromEntries(
        Object.entries(pins).map(([chainId, pin]) => [chainId, Object.freeze(lower(pin.erc3009))]),
      ),
    ),
    permit2Allowlist: Object.freeze([
      ...new Set(Object.values(pins).flatMap((pin) => lower(pin.permit2))),
    ]),
    requirePin: true,
  });
}

/**
 * The escrow pins the trade machine receives: the deploy's `escrows` while
 * Canton is on, otherwise none, so every escrow quote is refused at ingest.
 * Only `useCantonEscrow` reads `ESCROW_PINS` ungated: it reads a lock and sends
 * the taker's refund, which binds nothing new.
 */
export function machineEscrowPins(): PinnedEscrows | undefined {
  return CANTON_DESTINATION_LIVE ? ESCROW_PINS : undefined;
}

export function requireWidgetConfiguration(): void {
  if (!configured)
    throw new Error("Call configureWidget(settings) before rendering the widget or configurator.");
}

export const TIMEOUTS = {
  quoteCacheTtl: 15_000,
  requestTimeout: 15_000,
  executeTimeout: 120_000,
  balanceRefresh: 30_000,
  quoteDebounce: 500,
  /** An armed Stealth key setup ignores a confirm sooner than this (a double-click, a held Enter). */
  stealthSetupConfirmDelay: 500,
  toastDuration: 4_000,
  clipboardFeedback: 2_000,
} as const;

export const RETRY = { maxAttempts: 3, baseDelay: 1_000, maxDelay: 10_000 } as const;

/** UI defaults and restrictions only; live capabilities remain the execution authority.
 * Read on mount (including after updateParams navigates the existing iframe).
 * Trade amount is intentionally excluded from this ramp/IA config surface.
 */
export type WidgetEmbedConfig = Pick<
  EmbedParams,
  | "initialTab"
  | "tabs"
  | "initialMode"
  | "modes"
  | "sendDestinations"
  | "fiatCurrency"
  | "rampProviders"
  | "presentation"
>;

/** Read the shared embed contract, preserving empty lists after legacy entries are dropped. */
export function readWidgetEmbedConfig(
  search = typeof window === "undefined" ? "" : window.location.search,
): WidgetEmbedConfig {
  const {
    initialTab,
    tabs,
    initialMode,
    modes,
    sendDestinations,
    fiatCurrency,
    rampProviders,
    presentation,
  } = parseEmbedParams(search);
  return {
    ...(initialTab === undefined || (tabs !== undefined && !tabs.includes(initialTab))
      ? {}
      : { initialTab }),
    ...(tabs === undefined ? {} : { tabs }),
    ...(initialMode === undefined || (modes !== undefined && !modes.includes(initialMode))
      ? {}
      : { initialMode }),
    ...(modes === undefined ? {} : { modes }),
    ...(sendDestinations === undefined ? {} : { sendDestinations }),
    ...(fiatCurrency === undefined ? {} : { fiatCurrency }),
    ...(rampProviders === undefined ? {} : { rampProviders }),
    ...(presentation === undefined ? {} : { presentation }),
  };
}
