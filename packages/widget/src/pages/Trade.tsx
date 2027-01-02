import { heldMoveFlags } from "../lib/heldMove/capabilities.js";
import type { HeldPayment } from "../lib/restealth.js";
import { useSendMarks } from "./send/stealth/sendMarks.js";
import { useHeldSends } from "./send/stealth/useHeldSends.js";
import { saleRows } from "./send/stealth/cashout/saleRows.js";
import { useStealthSales, type StealthSale } from "./send/stealth/cashout/useStealthSales.js";
import { BugReport } from "../components/BugReport.js";
/**
 * Trade -- the widget.
 *
 * Trade (Buy, Swap and Cash out), Send (wallet or Stealth address),
 * Activity (holdings and transaction logs) and Claims
 * (private receiving). No site chrome: the widget is served alone, framed by
 * its host (xochi-fi/xochi-widget#20). Most protocol traffic is agents (via the MCP /
 * OpenAPI surface); this is the simple human path: connect a wallet, swap
 * cross-chain with public or stealth settlement, watch it settle.
 *
 * A host may drop parts of it (`look`, from the frame URL, xochi-widget#38):
 * `layout=swap` leaves the card without the tab row, so a stealth recipient
 * claims on the full widget in a tab of its own, opened on Claims.
 */

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

/** Loaded only when a deploy turns the credential proof on. */
const CredentialProofPanel = lazy(() =>
  import("../credential/CredentialProofPanel.js").then((module) => ({
    default: module.CredentialProofPanel,
  })),
);
/** Candidate D's Trust row: loaded only for a staging build that picks that look. */
import type { OrderQuote } from "../credential/savings.js";
const TrustRow = lazy(() =>
  import("../credential/TrustRow.js").then((module) => ({ default: module.TrustRow })),
);
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useAccount, useConfig } from "wagmi";
import { watchAccount } from "wagmi/actions";
import type { ResolvedRecipient } from "../lib/recipient/index.js";
import { useOrderHistory } from "../hooks/useOrderHistory.js";
import { useWalletSession } from "../hooks/useWalletSession.js";
import { useLocalActivity } from "../hooks/useLocalActivity.js";
import { useAgentRegistry } from "../hooks/useAgentRegistry.js";
import { useAgentStream } from "../hooks/useAgentStream.js";
import { actionableClaims, useStealthClaim } from "../hooks/useStealthClaim.js";
import { useTrustScore } from "../hooks/useTrustScore.js";
import { useSettlements } from "../hooks/useSettlements.js";
import { useCapabilities } from "../hooks/useCapabilities.js";
import { useToast } from "../components/Toast.js";
import { AssetsStrip } from "../components/AssetsStrip.js";
import { AccountOverview } from "../components/AccountOverview.js";
import { MobileSigningBanner } from "../components/MobileSigningBanner.js";
import { ActivityFeed } from "../components/ActivityFeed.js";
import { PrivacyPanel } from "../components/PrivacyPanel.js";
import { StealthClaims, type ClaimsAction, type ClaimsBusy } from "../components/StealthClaims.js";
import { StealthIdentityControls } from "../components/StealthIdentityControls.js";
import {
  StealthCompletionContext,
  type StealthCompletion,
} from "../components/stealthCompletionContext.js";
import { describeWaiting, waitingPayouts } from "../lib/waitingPayouts.js";
import { AccountChip } from "../components/AccountChip.js";
import { usePreferences } from "../hooks/usePreferences.js";
import { useMediaQuery } from "./configurator/useMediaQuery.js";
import { PreferencesChip } from "../components/preferences/PreferencesChip.js";
import { useLocalSends } from "../hooks/useLocalSends.js";
import { useOfframpSnapshots } from "../ramp/offramp/OfframpActivityList.js";
import { useRampAttention } from "../hooks/useRampAttention.js";
import { useRampSummaries } from "../hooks/useRampSummaries.js";
import { SwapPanel, type SwapPrefill, type TrustRowGuideControls } from "./trade/SwapPanel.js";
import { PaymentAppSend } from "../ramp/offramp/PaymentAppSend.js";
import { RAMP_HOST_GATE_COPY, useRampHostGate } from "../lib/rampHostGate.js";
import { useDiagOnce } from "../lib/diagnostics.js";
import { BuyPanel } from "./trade/BuyPanel.js";
import { CashOutRecovery, PurchaseRecovery } from "./trade/RampRecovery.js";
import { useRecipientDeps } from "./send/useSendRecipient.js";
import {
  recallSendRecipient,
  rememberSendRecipient,
  type SendRetryDraft,
} from "./send/sendRetry.js";
import type { SendRecipientDisplay } from "./send/sendCopy.js";
import { resolveRecipient, classifyRecipientInput } from "../lib/recipient/index.js";
import { parseStealthMetaAddress, abbreviateMetaAddress } from "./send/stealthRecipient.js";
import { checkedAddress } from "../utils/format.js";
import { SendPanel } from "./send/SendPanel.js";
import {
  WidgetTabs,
  widgetTabIds,
  type TradeMode,
  type WidgetTab,
  type WidgetTabId,
} from "./trade/WidgetTabs.js";
import {
  DEFAULT_CHAIN_ID,
  DEFAULT_FROM_TOKEN,
  DEFAULT_TO_CHAIN_ID,
  DEFAULT_TO_TOKEN,
  findTokenBySymbol,
  SHIELDED_ACCOUNTS_LIVE,
  STEALTH_CLAIM_LIVE,
} from "./trade/config.js";
import {
  CLAIMS_HASH,
  claimsPath,
  embedOffer,
  swapToBaseUsdcHref,
  type EmbedLook,
} from "./trade/embedParams.js";
import { widgetSurfaces } from "./trade/embedNarrowing.js";
import { candidateDNav, candidateDNavActive, type CandidateDNavId } from "./trade/candidateDNav.js";
import { useWidgetLook } from "../look.js";
import { frameLook } from "../hooks/useLook.js";
import {
  CLAIM_IN_XOCHI_APP,
  ClaimInXochiAppContext,
  WidgetPlaces,
} from "../components/widgetTabsContext.js";
import { HOST_WALLET_ID } from "../wagmi.js";
import { mergeHistorySwap } from "../lib/localActivity.js";
import { hasStealthClaim } from "../lib/stealthClaimMarks.js";
import {
  getWalletSessionAddress,
  getWalletSessionGeneration,
  getWalletToken,
  hasWalletSession,
} from "../lib/walletSession.js";
import { tokenLabel, isChainId } from "@xochi/client";
import { listedTokenInfo } from "../lib/tokenInfo.js";
import type { SwapActivityItem } from "../types/activity.js";
import { hostBridge } from "../lib/hostBridge.js";
import {
  EMBED_PATH,
  parseEmbedParams,
  type HostConnection,
  type TradeNavigation,
  type WalletUi,
} from "@xochi/widget-lib";

import {
  HIGH_FEE_ACKNOWLEDGEMENT_LIVE,
  CREDENTIAL_PROOF,
  WORLD_ID_LAUNCHER,
  readWidgetEmbedConfig,
  type WidgetEmbedConfig,
} from "../config.js";

function legacyClaimsRequest(initialTab: WidgetTabId | undefined): boolean {
  return (
    initialTab === "claims" || (initialTab === undefined && window.location.hash === CLAIMS_HASH)
  );
}

// Minimum spin time for the activity refresh button, so a fast or no-op refresh
// still gives visible feedback instead of flickering imperceptibly.
const MIN_REFRESH_SPIN_MS = 550;

type WalletUiConnection = Pick<HostConnection, "walletUi" | "requestConnect" | "onWalletUi"> &
  Partial<
    Pick<
      HostConnection,
      | "cantonRecipient"
      | "onCantonParty"
      | "canConnectCanton"
      | "connectCanton"
      | "onNavigation"
      | "emitNavigation"
    >
  >;

interface TradeProps {
  /**
   * What the frame shows and how tall it is (embedParams.ts). Required, so a
   * caller cannot silently drop the host's layout: EmbedApp passes the URL's.
   */
  look: EmbedLook;
  /** Connection override for focused host/standalone behavior tests. */
  hostConnection?: WalletUiConnection | null;
  /**
   * The host's tab/mode/destination narrowing and fiat default. Defaults to
   * the frame URL's (`readWidgetEmbedConfig`), read once on mount.
   */
  embed?: WidgetEmbedConfig;
  /** Show agent authorization even when this wallet has no agents yet. */
  enableAgents?: boolean;
  /** Enable review of server-offered high-fee preferences. Off by default. */
  enableHighFeeAcknowledgement?: boolean;
}

function useWalletUi(connection: WalletUiConnection | null): WalletUi {
  const [walletUi, setWalletUi] = useState<WalletUi>(() => connection?.walletUi() ?? "widget");

  useEffect(() => {
    if (connection === null) {
      setWalletUi("widget");
      return;
    }
    setWalletUi(connection.walletUi());
    return connection.onWalletUi(setWalletUi);
  }, [connection]);

  return walletUi;
}

const ignoreCantonParty = () => () => {};
const noCantonParty = () => null;
const noCantonConnect = () => false;

export function Trade({
  look,
  hostConnection = hostBridge,
  embed,
  enableHighFeeAcknowledgement = HIGH_FEE_ACKNOWLEDGEMENT_LIVE,
  enableAgents = typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("agents") === "1",
}: TradeProps) {
  const hostCantonRecipient = useSyncExternalStore(
    hostConnection?.onCantonParty ?? ignoreCantonParty,
    hostConnection?.cantonRecipient ?? noCantonParty,
    noCantonParty,
  );
  const hostCantonConnect = useSyncExternalStore(
    hostConnection?.onCantonParty ?? ignoreCantonParty,
    hostConnection?.canConnectCanton ?? noCantonConnect,
    noCantonConnect,
  );
  const connectHostCanton =
    hostCantonConnect && hostConnection?.connectCanton ? hostConnection.connectCanton : undefined;
  const { isConnected, address, connector, chainId } = useAccount();
  const config = useConfig();
  const { showToast } = useToast();
  const tabsShown = look.layout === "full";
  // A tabless frame on the host page's wallet cannot claim in a tab of its own.
  const claimInXochiApp = !tabsShown && connector?.id === HOST_WALLET_ID;
  const hostOwnsWalletUi = useWalletUi(hostConnection) === "host";
  const requestHostConnect = useCallback((): void => {
    hostConnection?.requestConnect();
  }, [hostConnection]);

  // Stealth receive (register + scan + claim). Gated behind STEALTH_CLAIM_LIVE
  // (the receive side), decoupled from the send toggle: when stealth SENDING is
  // paused (STEALTH_SETTLEMENT_LIVE off) recipients of existing stealth payments
  // must still be able to scan + claim, so this section stays live off the claim
  // flag. Keys come from the app-wide StealthProvider, so Setup, Register, Scan
  // and the swap panel's send side all act on the same instance.
  const stealthClaim = useStealthClaim();
  // Effective score: 0 while trust economics is off, so the panel shows Standard.
  const { trustScore, verifyState } = useTrustScore();
  // Server-owned trust launch flags (xochi#656); all off until the server says so.
  const {
    features,
    capabilities,
    state: capabilityState,
    credentialUnlocks,
    readNow,
  } = useCapabilities();
  const heldFlags = useMemo(() => heldMoveFlags(capabilities.raw), [capabilities]);
  const readHeldFlags = useCallback(async () => heldMoveFlags((await readNow()).raw), [readNow]);

  const {
    orders,
    isLoading: ordersLoading,
    error: ordersError,
    refresh: refreshOrders,
    hasMore: hasMoreOrders,
    loadMore: loadMoreOrders,
    needsSignIn: historyNeedsSignIn,
  } = useOrderHistory();

  // Sign-in-with-wallet is lazy: no prompt on connect. The Activity feed offers
  // an explicit "Sign in to view" affordance that calls this, then loads history.
  const { state: sessionState, ensureSession } = useWalletSession();
  const sessionWallet = getWalletSessionAddress() ?? undefined;

  // Claimable settlements, shared by the assets strip chip and the stealth panel
  // badge. Lifted here (rather than a second useSettlements inside each) so a
  // settle can refresh it once and every surface updates together.
  const {
    claimableCount: serverClaimableCount,
    claimable,
    refresh: refreshSettlements,
  } = useSettlements();
  useEffect(() => {
    if (stealthClaim.reconciliationRevision > 0) refreshSettlements();
  }, [stealthClaim.reconciliationRevision, refreshSettlements]);
  const handleActivitySignIn = useCallback(async (): Promise<void> => {
    const token = await ensureSession();
    if (token) refreshOrders();
  }, [ensureSession, refreshOrders]);

  // Wallet-first swap log (localStorage + public status polling). Populates the
  // feed for wallet-only users; server history layers on top for Members. A swap
  // crossing into completed (e.g. while the flow modal is closed) toasts once.
  const handleSwapComplete = useCallback(
    (item: SwapActivityItem): void => {
      const from =
        listedTokenInfo(item.data.fromToken, item.data.fromChainId)?.symbol ?? item.data.fromToken;
      const to =
        listedTokenInfo(item.data.toToken, item.data.toChainId)?.symbol ?? item.data.toToken;
      const send = item.data.sendRecipientDisplay;
      showToast(
        send
          ? `Sent with ${send.mode} to ${send.label}`
          : item.data.swapRecipientLabel || item.data.recipientTag
            ? `Sent to ${item.data.swapRecipientLabel ?? `@${item.data.recipientTag}`}`
            : `${tokenLabel(from)} to ${tokenLabel(to)} swap complete`,
        "success",
      );
    },
    [showToast],
  );
  const { swaps: localSwaps, refresh: refreshLocal } = useLocalActivity({
    onComplete: handleSwapComplete,
  });
  const localSends = useLocalSends();
  const { activity: localOfframps, attention: receipts } = useOfframpSnapshots();
  const localRamps = useRampSummaries();

  // Subscribe to the user's authorized agents' streams. Verified agent activity
  // is fed into the same local log (tagged "agent"), so it flows through
  // localSwaps above with no extra merge. Server never learns the link.
  const { agents } = useAgentRegistry();
  useAgentStream(agents);

  // Merge local swaps with server history, deduped by intent id. The server
  // record is authoritative, so it wins on conflict; anything only known
  // locally (a fresh wallet-first swap with no Member token) still shows.
  const activities = useMemo((): SwapActivityItem[] => {
    const serverSwaps: SwapActivityItem[] = orders.map((order) => ({
      id: order.id,
      type: "swap" as const,
      timestamp: order.timestamp,
      status:
        order.status === "completed"
          ? "completed"
          : order.status === "failed" || order.status === "expired"
            ? "failed"
            : "pending",
      intentStatus: order.status,
      data: {
        fromChainId: order.fromChainId,
        toChainId: order.toChainId,
        fromToken: order.fromToken,
        toToken: order.toToken,
        fromAmount: order.fromAmount,
        toAmount: order.toAmount,
        tier: order.tier,
        feeRate: order.feeRate,
        txHash: order.txHash,
        receivingTxHash: order.receivingTxHash,
        isCrossChain: order.isCrossChain,
        substatus: order.substatus,
        ...(order.settlementType === "public" && {
          settlementType: "public" as const,
          ...(order.recipientTag !== undefined && { recipientTag: order.recipientTag }),
        }),
        // Stealth would also put the claim action on server rows, a change of its own.
        ...(order.settlementType === "shielded" && {
          settlementType: "shielded" as const,
          destinationType: "aztec" as const,
        }),
      },
    }));
    const byId = new Map<string, SwapActivityItem>();

    for (const s of localSwaps) byId.set(s.id, s);
    for (const s of serverSwaps) {
      const local = byId.get(s.id);
      const merged = mergeHistorySwap(s, local);
      if (merged !== s && local) {
        merged.data.sendRecipientDisplay = local.data.sendRecipientDisplay;
        merged.data.stealthPayee = local.data.stealthPayee;
        merged.data.swapRecipientLabel = local.data.swapRecipientLabel;
        merged.data.swapRecipientRetryInput = local.data.swapRecipientRetryInput;
      }
      byId.set(s.id, merged);
    }
    return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp);
  }, [orders, localSwaps]);

  // The destination chain of each swap on record, so a claimable settlement row
  // (which names a token and amount, not a chain) reads "4.98 DAI waiting on Base".
  const waiting = useMemo(
    () =>
      waitingPayouts(claimable, new Map(activities.map((item) => [item.id, item.data.toChainId]))),
    [claimable, activities],
  );
  // Once this session has scanned, the scan is what is claimable (item 533): the
  // server's rows cannot see dust, already-claimed or refused payments.
  const heldPayments = stealthClaim.payments.filter(
    (payment) => !stealthClaim.settledPayments.has(payment),
  );
  const scannedClaimable = stealthClaim.hasScanned
    ? actionableClaims(heldPayments, stealthClaim).length
    : null;
  const claimableCount = scannedClaimable ?? serverClaimableCount;
  const waitingAmounts =
    scannedClaimable === null && waiting.every((payout) => payout.kind === "known")
      ? describeWaiting(waiting)
      : null;

  // Drive the refresh-button spinner from the action itself, not from the
  // server hook's incidental loading flag: that flag never turns on for the
  // common wallet-first / no-session path (doFetch short-circuits before it
  // sets loading), so the button looked inert. Floor the spin at a perceptible
  // duration so a fast or no-op refresh still reads as "refreshing".
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshActivity = useCallback((): void => {
    setIsRefreshing(true);
    const settled = Promise.allSettled([refreshOrders(), refreshLocal()]);
    const floor = new Promise((resolve) => setTimeout(resolve, MIN_REFRESH_SPIN_MS));
    void Promise.all([settled, floor]).then(() => setIsRefreshing(false));
  }, [refreshOrders, refreshLocal]);

  // Keep the requested selection while wallet gates temporarily hide a panel.
  // Narrowed embeds can only navigate within the surfaces available at mount.
  const { openConnectModal } = useConnectModal();
  const rampGate = useRampHostGate();
  const tabsBaseId = useId();
  const modesBaseId = useId();
  const [{ surfaces, fiatCurrency, fromChainId, presentation, widgetLook }] = useState(() => {
    const config = embed ?? readWidgetEmbedConfig();
    return {
      surfaces: widgetSurfaces(tabsShown ? config : {}),
      fiatCurrency: config.fiatCurrency,
      fromChainId: parseEmbedParams(window.location.search).fromChainId,
      presentation: config.presentation,
      widgetLook: frameLook(config.presentation),
    };
  });
  const tabShown = (tab: WidgetTabId): boolean => !tabsShown || surfaces.tabs.includes(tab);
  const swapShown = !tabsShown || surfaces.modes.includes("swap");
  const cashOutSwapHref = useMemo(
    () =>
      swapShown && surfaces.modes.includes("offramp")
        ? swapToBaseUsdcHref(window.location.search, embedOffer(capabilities, capabilityState))
        : undefined,
    [swapShown, surfaces.modes, capabilities, capabilityState],
  );
  const fallbackTab = surfaces.tabs.find((t) => t !== "claims");
  const claimsAvailable = tabsShown && STEALTH_CLAIM_LIVE && isConnected && tabShown("claims");
  // Candidate D keeps claims in Claim. Transfer's Receive surface stays compact
  // and exposes the receiving addresses, while classic retains its established
  // combined Receive + Stealth funds layout.
  const fundsInReceive =
    tabsShown && STEALTH_CLAIM_LIVE && tabShown("send") && widgetLook !== "candidate-d";
  const [requestedTab, setRequestedTab] = useState<WidgetTabId>(() => {
    const { initialTab } = parseEmbedParams(window.location.search);
    if (
      legacyClaimsRequest(initialTab ?? (surfaces.initialTab === "claims" ? "claims" : undefined))
    ) {
      if (fundsInReceive) return "send";
      if (surfaces.tabs.includes("claims")) return "claims";
    }
    return surfaces.initialTab ?? fallbackTab ?? "trade";
  });
  const selectedTab =
    requestedTab === "claims" && !claimsAvailable ? (fallbackTab ?? requestedTab) : requestedTab;
  const [tradeMode, setTradeMode] = useState<TradeMode>(surfaces.initialMode ?? "swap");
  // Candidate D mounts a surface on its first selection and keeps it. The
  // selected surface is mounted in the same render (`surfaceMounted`); the
  // effect only remembers it for later renders.
  const [visitedSurfaces, setVisitedSurfaces] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setVisitedSurfaces((current) => {
      if (current.has(selectedTab) && (selectedTab !== "trade" || current.has(tradeMode)))
        return current;
      const next = new Set(current);
      next.add(selectedTab);
      if (selectedTab === "trade") next.add(tradeMode);
      return next;
    });
  }, [selectedTab, tradeMode]);
  const [receive, setReceive] = useState(() => {
    const params = parseEmbedParams(window.location.search);
    return (
      params.receive === true ||
      (fundsInReceive &&
        legacyClaimsRequest(
          params.initialTab ?? (surfaces.initialTab === "claims" ? "claims" : undefined),
        ))
    );
  });
  const [receiveReviewRequested, setReceiveReviewRequested] = useState(false);
  useDiagOnce(
    rampGate !== "ready" &&
      surfaces.modes.includes("offramp") &&
      selectedTab === "trade" &&
      tradeMode === "offramp"
      ? { kind: "stuck", flow: "cashout", stage: "rails", code: `host_${rampGate}` }
      : null,
  );
  const pendingSendRetry = useRef<AbortController | undefined>(undefined);
  const cancelSendRetry = useCallback(() => pendingSendRetry.current?.abort(), []);
  const standalone =
    hostConnection === null && window.parent === window && window.location.pathname === EMBED_PATH;
  const applyNavigation = useCallback(
    (navigation: TradeNavigation): boolean => {
      if (!tabsShown || !surfaces.tabs.includes(navigation.tab)) return false;
      if (navigation.tab === "trade") {
        if (!surfaces.modes.includes(navigation.mode)) return false;
        setTradeMode(navigation.mode);
      }
      if (navigation.tab === "send") {
        setReceive(navigation.receive);
      } else {
        cancelSendRetry();
        setSendQuoteRecipient(undefined);
        setRetryPrefill((prefill) => (prefill?.fromSend ? null : prefill));
      }
      setReceiveReviewRequested(false);
      setRequestedTab(navigation.tab);
      return true;
    },
    [cancelSendRetry, surfaces, tabsShown],
  );
  useEffect(
    () =>
      hostConnection?.onNavigation?.((navigation) =>
        applyNavigation(
          navigation.tab === "claims" && fundsInReceive
            ? { tab: "send", receive: true }
            : navigation,
        ),
      ),
    [applyNavigation, fundsInReceive, hostConnection],
  );
  useEffect(() => {
    if (!standalone || !tabsShown) return;
    const onPopState = () => {
      const { initialTab, initialMode, receive } = parseEmbedParams(window.location.search);
      const tab =
        initialTab !== undefined && surfaces.tabs.includes(initialTab)
          ? initialTab
          : initialTab === undefined &&
              window.location.hash === CLAIMS_HASH &&
              surfaces.tabs.includes("claims")
            ? "claims"
            : fallbackTab;
      if (fundsInReceive && legacyClaimsRequest(initialTab)) {
        applyNavigation({ tab: "send", receive: true });
      } else if (tab === "trade") {
        const mode =
          initialMode && surfaces.modes.includes(initialMode)
            ? initialMode
            : surfaces.modes.includes("swap")
              ? "swap"
              : surfaces.modes[0];
        if (mode) applyNavigation({ tab, mode });
      } else if (tab === "send") {
        applyNavigation({ tab, receive: receive === true });
      } else if (tab) {
        applyNavigation({ tab });
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [applyNavigation, fallbackTab, fundsInReceive, standalone, surfaces, tabsShown]);

  const selectNavigation = useCallback(
    (navigation: TradeNavigation): void => {
      if (
        navigation.tab === requestedTab &&
        (navigation.tab !== "trade" || navigation.mode === tradeMode) &&
        (navigation.tab !== "send" || navigation.receive === receive)
      )
        return;
      if (!applyNavigation(navigation)) return;
      if (standalone) {
        const url = new URL(window.location.href);
        url.searchParams.set("initialTab", navigation.tab);
        url.searchParams.delete("initialMode");
        url.searchParams.delete("receive");
        if (url.hash === CLAIMS_HASH) url.hash = "";
        if (navigation.tab === "trade") url.searchParams.set("initialMode", navigation.mode);
        if (navigation.tab === "send" && navigation.receive) url.searchParams.set("receive", "1");
        window.history.pushState(null, "", url);
      } else {
        hostConnection?.emitNavigation?.(navigation);
      }
    },
    [applyNavigation, hostConnection, receive, requestedTab, standalone, tradeMode],
  );
  const selectTab = useCallback(
    (tab: WidgetTabId): void => {
      if (tab === "trade") selectNavigation({ tab, mode: tradeMode });
      else if (tab === "send") selectNavigation({ tab, receive });
      else selectNavigation({ tab });
    },
    [receive, selectNavigation, tradeMode],
  );
  const openPurchase = useCallback(
    () => selectNavigation({ tab: "trade", mode: "onramp" }),
    [selectNavigation],
  );
  const openCashOut = useCallback(
    () => selectNavigation({ tab: "trade", mode: "offramp" }),
    [selectNavigation],
  );
  const { observe, needs } = useRampAttention(
    isConnected ? address : undefined,
    localRamps,
    receipts ?? [],
  );
  const attention = tabsShown && surfaces.modes.some(needs);
  // Publish only aggregate transitions. The empty region precedes the words
  // even on reload, and changing which level carries the dot never repeats them.
  const [announce, setAnnounce] = useState(false);
  useEffect(() => setAnnounce(attention), [attention]);
  const modeTabs: WidgetTab<TradeMode>[] = surfaces.modes.map((mode) => ({
    id: mode,
    attention: needs(mode),
    label: mode === "onramp" ? "Buy" : mode === "offramp" ? "Cash out" : "Swap",
  }));
  // Candidate D (`candidateDNav.ts`): Swap and Ramp in the section bar, and
  // Buy | Cash out as Ramp's own choice when both are offered.
  // The widget's look (`look.ts`), not the frame's `look` prop (EmbedLook).
  const candidateD = widgetLook === "candidate-d";
  const rampModes = surfaces.modes.filter((mode) => mode !== "swap");
  const shownModeTabs = candidateD
    ? tradeMode !== "swap" && rampModes.length > 1
      ? modeTabs.filter((tab) => tab.id !== "swap")
      : []
    : modeTabs;
  const showModes = tabsShown && shownModeTabs.length > 0;
  const tabs: WidgetTab[] = [
    {
      id: "trade" as const,
      label: "Trade",
      attention: attention && (selectedTab !== "trade" || !showModes),
    },
    { id: "send" as const, label: "Transfer" },
    { id: "activity" as const, label: "Activity" },
  ].filter((t) => tabShown(t.id));
  if (claimsAvailable)
    tabs.push({
      id: "claims",
      label: "Claims",
      count: claimableCount,
      countLabel: "ready to claim",
    });
  // Candidate D: Activity keeps the swap card's height (owner rule), read
  // from the Trade panel whenever it shows the swap card. Swap carries its
  // "Report a bug" row inside the card; Activity's sits under it, so that row
  // is left out of the height Activity holds, or Activity outgrows Swap by it
  // and the host page scrolls (item 527).
  const [swapPanelHeight, setSwapPanelHeight] = useState<number | null>(null);
  const swapPanelObserver = useRef<ResizeObserver | null>(null);
  const receiveButton = useRef<HTMLButtonElement>(null);
  const tradePanelRef = useCallback((panel: HTMLDivElement | null) => {
    swapPanelObserver.current?.disconnect();
    swapPanelObserver.current = null;
    if (panel === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (panel.hidden || panel.querySelector(".trade-card:not(.widget-panel[hidden] *)") === null)
        return;
      const report = panel.querySelector(".trade-card__actions .widget-report");
      const height = Math.round(
        panel.getBoundingClientRect().height - (report?.getBoundingClientRect().height ?? 0),
      );
      if (height > 0) setSwapPanelHeight(height);
    });
    observer.observe(panel);
    swapPanelObserver.current = observer;
  }, []);
  const surfaceMounted = (surface: string): boolean =>
    !candidateD ||
    visitedSurfaces.has(surface) ||
    surface === selectedTab ||
    (selectedTab === "trade" && surface === tradeMode);
  useWidgetLook(widgetLook);
  const lastRampMode = useRef<TradeMode | undefined>(undefined);
  useEffect(() => {
    if (tradeMode !== "swap") lastRampMode.current = tradeMode;
  }, [tradeMode]);
  const navTabs = candidateDNav({ tabs, modes: surfaces.modes, attention });
  const navActive = candidateDNavActive(selectedTab, tradeMode);
  const selectNav = (id: CandidateDNavId): void => {
    if (id === "swap") selectNavigation({ tab: "trade", mode: "swap" });
    else if (id === "ramp")
      selectNavigation({
        tab: "trade",
        mode: tradeMode !== "swap" ? tradeMode : (lastRampMode.current ?? rampModes[0] ?? "swap"),
      });
    else selectTab(id);
  };
  const modePanelProps = (mode: TradeMode) => {
    if (!tabsShown) return { className: "widget-panel" } as const;
    // A mode with no tab showing (Candidate D's Swap, or a lone ramp mode) is
    // a plain panel: the section bar's entry names it.
    if (!shownModeTabs.some((tab) => tab.id === mode))
      return { className: "widget-panel", hidden: tradeMode !== mode } as const;
    const ids = widgetTabIds(modesBaseId, mode);
    return {
      role: "tabpanel",
      id: ids.panel,
      "aria-labelledby": ids.tab,
      hidden: tradeMode !== mode,
      className: "widget-panel",
    } as const;
  };
  const panelProps = (tab: WidgetTabId) => {
    // Without the tab row the swap card is the whole widget, not a tab panel.
    if (!tabsShown) return { className: "widget-panel" } as const;
    const ids = widgetTabIds(tabsBaseId, tab);
    // Candidate D: Trade's panel is named by Swap or Ramp, whichever shows it.
    const labelledBy =
      candidateD && tab === "trade"
        ? widgetTabIds(tabsBaseId, tradeMode === "swap" ? "swap" : "ramp").tab
        : ids.tab;
    return {
      role: "tabpanel",
      id: ids.panel,
      "aria-labelledby": labelledBy,
      hidden: selectedTab !== tab,
      className: "widget-panel",
    } as const;
  };

  // Retry: lift a prefill for SwapPanel. A monotonic nonce makes each click
  // distinct so re-clicking the same row re-applies (SwapPanel keys off it).
  const [retryPrefill, setRetryPrefill] = useState<SwapPrefill | null>(null);
  const retryNonce = useRef(0);
  const handleOverviewToken = useCallback(
    (chainId: number, symbol: string): void => {
      if (!isChainId(chainId)) {
        showToast("Network unavailable.", "error");
        return;
      }
      const fromToken = findTokenBySymbol(chainId, symbol);
      if (!fromToken) {
        showToast(`${tokenLabel(symbol)} can't be traded here.`, "error");
        return;
      }
      retryNonce.current += 1;
      const fromDefaultDestination = chainId === DEFAULT_TO_CHAIN_ID;
      const toChainId = fromDefaultDestination ? DEFAULT_CHAIN_ID : DEFAULT_TO_CHAIN_ID;
      // A held long-tail token opens against WETH; its USDC sales stay in the picker.
      const saleToken = fromToken.longTail && findTokenBySymbol(toChainId, "WETH");
      setRetryPrefill({
        nonce: retryNonce.current,
        fromChainId: chainId,
        toChainId,
        fromToken: fromToken.address,
        toToken: (saleToken || (fromDefaultDestination ? DEFAULT_FROM_TOKEN : DEFAULT_TO_TOKEN))
          .address,
        fromAmount: "0",
      });
      selectNavigation({ tab: "trade", mode: "swap" });
    },
    [selectNavigation, showToast],
  );
  const recipientDeps = useRecipientDeps();
  const [sendRetry, setSendRetry] = useState<SendRetryDraft>();
  useEffect(() => cancelSendRetry, [address, cancelSendRetry]);
  const [sendQuoteRecipient, setSendQuoteRecipient] = useState<ResolvedRecipient>();
  const showSendQuote = sendQuoteRecipient !== undefined;
  const closeSendQuote = () => {
    setSendQuoteRecipient(undefined);
    setRetryPrefill(null);
  };
  const [selectedHeld, setSelectedHeld] = useState<{
    row: HeldPayment;
    for: "send" | "cashout" | StealthSale;
  }>();
  const openHeld = (row: HeldPayment, to: "send" | "cashout" | StealthSale = "send"): void => {
    cancelSendRetry();
    setSendRetry(undefined);
    closeSendQuote();
    setSelectedHeld({ row, for: to });
    selectNavigation({ tab: "send", receive: false });
  };
  const tradeSwapMount = useRef<HTMLDivElement>(null);
  const sendSwapMount = useRef<HTMLDivElement>(null);
  const [swapSurface] = useState(() => {
    const element = document.createElement("div");
    element.className = "send-swap-mount";
    return element;
  });
  // Move one mounted Swap surface between tabs so the quote, confirmations
  // and any in-progress settlement keep the same lifetime and DOM IDs.
  useLayoutEffect(() => {
    const target =
      selectedTab === "send" && showSendQuote ? sendSwapMount.current : tradeSwapMount.current;
    if (target) target.append(swapSurface);
    else swapSurface.remove();
  }, [selectedTab, showSendQuote, swapShown, swapSurface]);

  const openClaims = useCallback((): void => {
    window.open(claimsPath(look.theme, presentation), "_blank", "noopener,noreferrer");
  }, [look.theme, presentation]);
  const showStealthFunds = useCallback((): void => {
    if (fundsInReceive) selectNavigation({ tab: "send", receive: true });
    else if (claimsAvailable) selectTab("claims");
    else if (!claimInXochiApp) openClaims();
  }, [claimInXochiApp, claimsAvailable, fundsInReceive, openClaims, selectNavigation, selectTab]);

  const canSendHeld = tabsShown && tabShown("send") && surfaces.destinations.includes("address");
  const sendMarks = useSendMarks();
  const claimsWatched = fundsInReceive
    ? selectedTab === "send" && receive
    : selectedTab === "claims";
  const stealthSales = useStealthSales({
    authority: stealthClaim.authority,
    moved: stealthClaim.moved,
    watching: claimsWatched || selectedTab === "send",
  });
  const heldSends = useHeldSends({
    authority: stealthClaim.authority,
    held: stealthClaim.held,
    moved: stealthClaim.moved,
    sales: stealthSales,
    flags: heldFlags,
    marks: sendMarks,
    watching: claimsWatched,
  });
  const claimsTitle = useRef<HTMLHeadingElement>(null);
  const returning = useRef(false);
  const returnToClaims = (): void => {
    returning.current = true;
    showStealthFunds();
  };
  useEffect(() => {
    if (!returning.current) return;
    returning.current = false;
    claimsTitle.current?.setAttribute("tabindex", "-1");
    claimsTitle.current?.focus();
  }, [selectedTab, receive]);

  // Keep the receipt's existing automatic scan when its wallet session and
  // unlocked keys authorize it. Tabless frames surface the claim nudge.
  const [stealthSettledHere, setStealthSettledHere] = useState(false);
  const handleStealthSettled = useCallback((): void => {
    refreshSettlements();
    if (!tabsShown) {
      setStealthSettledHere(true);
      return;
    }
    if (stealthClaim.keysReady && address && hasWalletSession(address)) void stealthClaim.scan();
    showStealthFunds();
  }, [address, tabsShown, stealthClaim, refreshSettlements, showStealthFunds]);

  const handleClaimNudge = useCallback((): void => {
    refreshSettlements();
    showStealthFunds();
  }, [refreshSettlements, showStealthFunds]);

  // Scanning reads the Member-gated announcements index, so a wallet-first user
  // (the documented default: no passkey, no sign-in) cannot scan at all. Offer
  // the sign-in from the panel rather than only reporting it as an error.
  const stealthNeedsSignIn = isConnected && !!address && !hasWalletSession(address);
  const stealthSignInRequest = useRef<object | null>(null);
  const [pendingStealthScan, setPendingStealthScan] = useState<{
    request: object;
    token: string;
    generation: number;
  } | null>(null);
  useEffect(() => {
    const unsubscribe = watchAccount(config, {
      onChange(account, previous) {
        if (
          account.status !== "connected" ||
          account.address?.toLowerCase() !== previous.address?.toLowerCase() ||
          account.chainId !== previous.chainId ||
          account.connector?.uid !== previous.connector?.uid
        ) {
          stealthSignInRequest.current = null;
        }
      },
    });
    return () => {
      stealthSignInRequest.current = null;
      unsubscribe();
    };
  }, [config]);
  const handleStealthSignIn = useCallback((): void => {
    const request = {};
    stealthSignInRequest.current = request;
    const release = (): void => {
      if (stealthSignInRequest.current === request) stealthSignInRequest.current = null;
    };
    void ensureSession().then((token) => {
      if (stealthSignInRequest.current !== request) return;
      if (token) {
        setPendingStealthScan({ request, token, generation: getWalletSessionGeneration() });
      } else {
        release();
      }
    }, release);
  }, [ensureSession]);
  // Signing in revokes the pre-auth scanner. Consume the explicit request only
  // after rendering its replacement, never through the callback that signed in.
  useEffect(() => {
    if (!pendingStealthScan) return;
    setPendingStealthScan(null);
    if (stealthSignInRequest.current !== pendingStealthScan.request) return;
    stealthSignInRequest.current = null;
    if (
      sessionState !== "active" ||
      getWalletToken() !== pendingStealthScan.token ||
      getWalletSessionGeneration() !== pendingStealthScan.generation
    ) {
      return;
    }
    // Derives the keys first when they are locked: the scan never runs keyless.
    void stealthClaim.scan();
    refreshSettlements();
  }, [pendingStealthScan, sessionState, stealthClaim.scan, refreshSettlements]);

  const claimsBusy: ClaimsBusy =
    sessionState === "signing" || stealthClaim.isLoading
      ? "signing"
      : stealthClaim.isScanning
        ? "scanning"
        : null;
  // The Claims tab's one action: sign in, then set up or unlock the keys, then
  // scan, skipping whichever step is already done. Single-flight: a sign-in in
  // flight blocks another, and key derivation and scanning join their pending run.
  const handleClaimsAction = (): void => {
    if (claimsBusy !== null || stealthSignInRequest.current !== null) return;
    if (stealthNeedsSignIn) handleStealthSignIn();
    else void stealthClaim.scan();
  };
  const firstSetup = stealthClaim.keyStatus === "none";
  const claimsAction: ClaimsAction = stealthClaim.keysReady
    ? stealthNeedsSignIn
      ? "sign-in"
      : "scan"
    : stealthNeedsSignIn
      ? firstSetup
        ? "sign-in-and-set-up"
        : "sign-in-and-unlock"
      : firstSetup
        ? "set-up"
        : "unlock";
  const stealthFunds =
    STEALTH_CLAIM_LIVE && isConnected && !claimInXochiApp ? (
      <>
        <StealthIdentityControls
          key={`${address}:${connector?.uid}`}
          allowHistorical
          chainId={chainId}
          onScanHistory={stealthClaim.scanHistory}
          scanning={stealthClaim.isScanning}
        />
        <StealthClaims
          payments={heldPayments}
          isClaiming={stealthClaim.isClaiming}
          isConfirming={stealthClaim.isConfirming}
          action={claimsAction}
          busy={claimsBusy}
          onAction={handleClaimsAction}
          walletAddress={address}
          error={stealthClaim.error}
          scanError={stealthClaim.scanError}
          authority={stealthClaim.authority}
          hasScanned={stealthClaim.hasScanned}
          waiting={waiting}
          onClaim={stealthClaim.claim}
          onClaimAll={stealthClaim.claimAll}
          held={heldSends.held}
          heldSendable={canSendHeld ? heldSends.sendable : undefined}
          onSendHeld={openHeld}
          onCashOutHeld={(row) => openHeld(row, "cashout")}
          sales={saleRows(
            stealthSales.sales,
            canSendHeld ? (sale) => openHeld(sale.row, sale) : undefined,
          )}
          salesUnchecked={stealthSales.unchecked}
          onRetrySales={stealthSales.refresh}
          titleRef={claimsTitle}
          arriving={stealthClaim.arriving}
          arrivalFor={stealthClaim.arrivalFor}
          claimAllProgress={stealthClaim.claimAllProgress}
          requiresClaimCli={stealthClaim.requiresClaimCli}
          claimBlock={stealthClaim.claimBlock}
          onSweepLeftovers={stealthClaim.sweepLeftovers}
          sweepBlock={stealthClaim.sweepBlock}
          isAlreadyClaimed={stealthClaim.isAlreadyClaimed}
          onStopClaimAll={stealthClaim.stopClaimAll}
        />
      </>
    ) : null;
  const stealthCompletion: StealthCompletion | null =
    STEALTH_CLAIM_LIVE &&
    !claimInXochiApp &&
    address &&
    stealthClaim.keysReady &&
    !stealthNeedsSignIn
      ? {
          payments: heldPayments.filter((payment) => !stealthClaim.isAlreadyClaimed(payment)),
          isScanning: stealthClaim.isScanning,
          scan: () => void stealthClaim.scan(),
          claim: (payment) => stealthClaim.claim(payment, address),
        }
      : null;

  const handleRetrySwap = useCallback(
    (item: SwapActivityItem): void => {
      pendingSendRetry.current?.abort();
      retryNonce.current += 1;
      const prefill: SwapPrefill = {
        nonce: retryNonce.current,
        fromChainId: item.data.fromChainId,
        toChainId: item.data.toChainId,
        fromToken: item.data.fromToken,
        toToken: item.data.toToken,
        fromAmount: item.data.fromAmount,
        settlement: item.data.settlementType,
        stealthPayee: item.data.stealthPayee,
        recipientTag: item.data.recipientTag,
        refundAddress: item.data.deposit?.attested.refund_address ?? undefined,
      };
      setSendQuoteRecipient(undefined);
      const send = item.data.sendRecipientDisplay;
      if (send) {
        if (!surfaces.tabs.includes("send")) {
          showToast("Send is unavailable here.", "error");
          return;
        }
        const remembered = recallSendRecipient(item.id);
        const kind = classifyRecipientInput(send.retryInput ?? "");
        const input =
          remembered?.input ??
          (kind === "ens" || kind === "gns" || kind === "wns" || kind === "zkmoney"
            ? send.retryInput
            : undefined);
        setRetryPrefill(null);
        setSendRetry({ ...prefill, input, mode: send.mode });
        selectNavigation({ tab: "send", receive: false });

        const controller = new AbortController();
        pendingSendRetry.current = controller;
        const reopen = (recipient: ResolvedRecipient) => {
          if (controller.signal.aborted) return;
          const meta = parseStealthMetaAddress(recipient.stealthMetaAddress ?? "");
          const incomingTag = recipient.shieldedAlias;
          if (send.mode === "Stealth" ? !meta.ok : !incomingTag) return;
          const display: SendRecipientDisplay = {
            mode: send.mode,
            label: send.label,
            retryInput: remembered ? undefined : input,
          };
          rememberSendRecipient(display, recipient);
          setRetryPrefill({
            ...prefill,
            fromSend: true,
            sendRecipientDisplay: display,
            settlement: send.mode === "Stealth" ? "stealth" : "public",
            stealthRecipient: send.mode === "Stealth" && meta.ok ? meta.recipient : undefined,
            recipientTag: send.mode === "Shielded" ? incomingTag : undefined,
          });
          setSendQuoteRecipient(recipient);
        };
        if (remembered) {
          reopen(remembered);
        } else if (input && recipientDeps) {
          void resolveRecipient(input, recipientDeps, controller.signal).then((result) => {
            if (result.status === "resolved") reopen(result.recipient);
          });
        }
        return;
      }

      if (
        item.data.swapRecipientLabel ||
        prefill.stealthPayee === "other" ||
        prefill.recipientTag
      ) {
        const input = item.data.swapRecipientRetryInput;
        const kind = classifyRecipientInput(input ?? "");
        setRetryPrefill({
          ...prefill,
          recipientTag: undefined,
          swapRecipientRetry: {
            zkMoneyDestination: !!prefill.recipientTag,
            input:
              kind === "ens" || kind === "gns" || kind === "wns" || kind === "zkmoney"
                ? input
                : undefined,
          },
        });
      } else {
        setRetryPrefill(prefill);
      }
      selectNavigation({ tab: "trade", mode: "swap" });
    },
    [recipientDeps, selectNavigation, showToast, surfaces.tabs],
  );

  const handleSendQuote = (order: Omit<SwapPrefill, "nonce">, recipient: ResolvedRecipient) => {
    pendingSendRetry.current?.abort();
    retryNonce.current += 1;
    const label = recipient.shieldedAlias
      ? `@${recipient.shieldedAlias}`
      : (recipient.name ??
        (recipient.address
          ? checkedAddress(recipient.address)
          : abbreviateMetaAddress(recipient.stealthMetaAddress ?? "")));
    const display: SendRecipientDisplay = {
      label,
      mode: recipient.shieldedAlias ? "Shielded" : "Stealth",
      retryInput: recipient.shieldedAlias
        ? `${recipient.shieldedAlias}.zk.money`
        : recipient.kind === "ens" || recipient.kind === "gns" || recipient.kind === "wns"
          ? recipient.input
          : undefined,
    };
    rememberSendRecipient(display, recipient);
    setRetryPrefill({
      ...order,
      nonce: retryNonce.current,
      fromSend: true,
      sendRecipientDisplay: display,
    });
    setSendQuoteRecipient(recipient);
  };

  const short = useMediaQuery("(max-height: 629px)", false);
  const { save } = usePreferences();
  const compactBar = short && !candidateD && !save;
  const cardWallet =
    candidateD &&
    ((selectedTab === "trade" && tradeMode === "swap") ||
      (selectedTab === "send" && showSendQuote && !receive));
  // Stable keys preserve the open sheet when resizing reorders the controls.
  const controls = [
    !hostOwnsWalletUi && !cardWallet && <AccountChip key="account" />,
    <PreferencesChip
      key="preferences"
      walletSettings={enableHighFeeAcknowledgement && !candidateD}
      compact={compactBar}
    />,
  ];

  return (
    <WidgetPlaces
      look={widgetLook}
      tabsShown={tabsShown}
      openClaim={showStealthFunds}
      observeRamp={observe}
    >
      <ClaimInXochiAppContext value={claimInXochiApp}>
        <StealthCompletionContext value={stealthCompletion}>
          <main
            className={[
              "launch-screen",
              tabsShown ? "launch-screen--full" : null,
              look.height === null ? null : "launch-screen--fixed",
            ]
              .filter(Boolean)
              .join(" ")}
            style={look.height === null ? undefined : { height: `${look.height}px` }}
          >
            {/* Top row at the card's width: the tabs, plus the connected wallet's
          account chip. The card's own CTA is the one connect action, so the
          chip renders nothing while disconnected (and the row collapses). */}
            <div className={compactBar ? "widget-bar widget-bar--compact" : "widget-bar"}>
              {tabsShown &&
                (candidateD ? (
                  <WidgetTabs
                    baseId={tabsBaseId}
                    tabs={navTabs}
                    active={navActive}
                    onSelect={selectNav}
                  />
                ) : (
                  <WidgetTabs
                    baseId={tabsBaseId}
                    tabs={tabs}
                    active={selectedTab}
                    onSelect={selectTab}
                  />
                ))}
              {compactBar && tabsShown ? controls.reverse() : controls}
            </div>

            {tabsShown && tabs.length === 0 && (
              <p className="send-note" role="note">
                Nothing is enabled here.
              </p>
            )}

            {tabShown("trade") && (
              <div {...panelProps("trade")} ref={candidateD ? tradePanelRef : undefined}>
                {showModes && (
                  <div className="widget-bar">
                    <WidgetTabs
                      baseId={modesBaseId}
                      tabs={shownModeTabs}
                      active={tradeMode}
                      onSelect={(mode) => selectNavigation({ tab: "trade", mode })}
                      label={candidateD ? "Ramp" : "Trade mode"}
                      className="widget-tabs trade-modes"
                    />
                  </div>
                )}

                {tabsShown && surfaces.modes.includes("onramp") && (
                  <div {...modePanelProps("onramp")}>
                    {surfaceMounted("onramp") && (
                      <BuyPanel
                        active={selectedTab === "trade" && tradeMode === "onramp"}
                        fiatCurrency={fiatCurrency}
                        onConnectRequest={hostOwnsWalletUi ? requestHostConnect : openConnectModal}
                      />
                    )}
                  </div>
                )}

                {tabsShown && surfaces.modes.includes("offramp") && (
                  <div {...modePanelProps("offramp")}>
                    {surfaceMounted("offramp") && (
                      <div className="send-card">
                        {rampGate === "ready" ? (
                          <PaymentAppSend
                            active={selectedTab === "trade" && tradeMode === "offramp"}
                            fiatCurrency={fiatCurrency}
                            stealthClaimedTo={stealthClaim.claimedTo}
                            swapToBaseUsdcHref={cashOutSwapHref}
                            onFund={
                              swapShown
                                ? (prefill) => {
                                    selectNavigation({ tab: "trade", mode: "swap" });
                                    setRetryPrefill({ ...prefill, nonce: ++retryNonce.current });
                                  }
                                : undefined
                            }
                            onConnectRequest={
                              hostOwnsWalletUi ? requestHostConnect : openConnectModal
                            }
                          />
                        ) : (
                          <p className="ramp-resume__blocked" role="status">
                            {RAMP_HOST_GATE_COPY[rampGate]}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {swapShown && (
                  <div {...modePanelProps("swap")}>
                    <h2 className="sr-only">Swap</h2>
                    <div className="send-swap-mount" ref={tradeSwapMount} />

                    <MobileSigningBanner />

                    {/* Compact claims row, rendered only while something is actually waiting
            (the fable pass-1 ruling: claimable settlements surface after the
            card, not as a standing panel). Clicking scans and switches to the
            Claims tab, or without tabs opens the full widget on Claims; there
            it also stays after a stealth swap settles in this frame, even
            before a session can count the payment. */}
                    {STEALTH_CLAIM_LIVE &&
                      (claimableCount > 0 || (!tabsShown && stealthSettledHere)) &&
                      (claimInXochiApp ? (
                        // The host's wallet: no claim here or in a tab of the widget's own.
                        <p className="claims-nudge" role="note">
                          {waitingAmounts !== null
                            ? `${waitingAmounts}. `
                            : claimableCount > 0
                              ? `${claimableCount} ${claimableCount === 1 ? "payment is" : "payments are"} ready to claim. `
                              : "Your Stealth payment landed. "}
                          {CLAIM_IN_XOCHI_APP}
                        </p>
                      ) : (
                        <button
                          type="button"
                          className="claims-nudge"
                          onClick={tabsShown ? handleClaimNudge : openClaims}
                        >
                          {waitingAmounts !== null ? (
                            `Claim ${waitingAmounts.replace(/ waiting(?: on .*)?$/, "")}`
                          ) : claimableCount > 0 ? (
                            <>
                              <span className="claims-nudge__count">{claimableCount}</span>
                              {claimableCount === 1 ? "payment is" : "payments are"} ready to claim
                            </>
                          ) : (
                            "Open Stealth funds"
                          )}
                          <span className="claims-nudge__arrow" aria-hidden="true">
                            {"→"}
                          </span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}

            {tabsShown && tabShown("send") && (
              <div {...panelProps("send")}>
                {surfaceMounted("send") && (
                  <SendPanel
                    active={selectedTab === "send"}
                    receiveButton={receiveButton}
                    receive={receive}
                    receiveFunds={fundsInReceive ? stealthFunds : null}
                    receiveReviewRequested={receiveReviewRequested}
                    onReceiveConnect={hostOwnsWalletUi ? requestHostConnect : openConnectModal}
                    onReceiveChange={(receive) => selectNavigation({ tab: "send", receive })}
                    initialChain={fromChainId}
                    destinations={surfaces.destinations}
                    stealthFunds={
                      STEALTH_CLAIM_LIVE && !claimInXochiApp
                        ? {
                            claim: stealthClaim,
                            scan: handleClaimsAction,
                            scanning: claimsBusy !== null,
                            onConnect: hostOwnsWalletUi ? requestHostConnect : openConnectModal,
                            flags: heldFlags,
                            readFlags: readHeldFlags,
                            selected: selectedHeld?.row,
                            selectedFor: selectedHeld?.for,
                            sales: stealthSales,
                            onSelectedShown: () => setSelectedHeld(undefined),
                            onReturn: returnToClaims,
                            marks: sendMarks,
                          }
                        : undefined
                    }
                    showQuote={showSendQuote}
                    retry={sendRetry}
                    onEditRetry={cancelSendRetry}
                    quoteMount={sendSwapMount}
                    onQuote={handleSendQuote}
                    onCloseQuote={closeSendQuote}
                    onConnectRequest={hostOwnsWalletUi ? requestHostConnect : undefined}
                  />
                )}
              </div>
            )}

            {(swapShown || retryPrefill) &&
              createPortal(
                <SwapPanel
                  quotesSuspended={
                    !(
                      (selectedTab === "trade" && tradeMode === "swap") ||
                      (selectedTab === "send" && showSendQuote && !receive)
                    )
                  }
                  enableHighFeeAcknowledgement={enableHighFeeAcknowledgement}
                  hostCantonRecipient={tradeMode === "swap" ? hostCantonRecipient : null}
                  connectHostCanton={tradeMode === "swap" ? connectHostCanton : undefined}
                  prefill={retryPrefill}
                  sendRecipient={selectedTab === "send" ? sendQuoteRecipient : undefined}
                  onStealthSettled={handleStealthSettled}
                  onOpenActivity={
                    tabsShown && tabShown("activity") ? () => selectTab("activity") : undefined
                  }
                  onStealthReceive={
                    tabsShown && tabShown("send") && selectedTab === "trade" && !claimInXochiApp
                      ? () => {
                          selectNavigation({ tab: "send", receive: true });
                          requestAnimationFrame(() => receiveButton.current?.focus());
                        }
                      : undefined
                  }
                  onGoToClaims={tabsShown || claimInXochiApp ? undefined : openClaims}
                  howItWorks={look.howItWorks && !(selectedTab === "send" && showSendQuote)}
                  onConnectRequest={hostOwnsWalletUi ? requestHostConnect : undefined}
                  guideActivity={{
                    swapped: localSwaps.length > 0,
                    received:
                      localSwaps.some(
                        (swap) =>
                          swap.status === "completed" &&
                          (swap.data.settlementType === undefined ||
                            swap.data.settlementType === "public"),
                      ) ||
                      (address !== undefined && hasStealthClaim(address)),
                  }}
                  onTransfer={
                    // Send's own transfer form, never Receive: selectTab would
                    // keep the remembered receive flag.
                    // The picker's opener is hidden with Swap, so focus goes to
                    // the section bar's chosen entry (Transfer), not the body.
                    candidateD && tabsShown && tabShown("send")
                      ? () => {
                          selectNavigation({ tab: "send", receive: false });
                          requestAnimationFrame(() => {
                            document
                              .querySelector<HTMLElement>(
                                '[role="tablist"][aria-label="Widget sections"] [role="tab"][aria-selected="true"]',
                              )
                              ?.focus();
                          });
                        }
                      : undefined
                  }
                  trustRow={(() => {
                    const settings =
                      isConnected && candidateD && CREDENTIAL_PROOF !== undefined
                        ? CREDENTIAL_PROOF
                        : undefined;
                    return settings === undefined
                      ? undefined
                      : (quote: OrderQuote | null, guide: TrustRowGuideControls) => (
                          <Suspense fallback={null}>
                            <TrustRow
                              settings={settings}
                              unlocks={credentialUnlocks}
                              trustEconomicsLive={features.trustEconomicsLive}
                              quote={quote}
                              launchIdkit={WORLD_ID_LAUNCHER}
                              openRequest={guide.openRequest}
                              onProvenChange={guide.onProvenChange}
                            />
                          </Suspense>
                        );
                  })()}
                />,
                swapSurface,
              )}

            {tabsShown && tabShown("activity") && (
              <div
                {...panelProps("activity")}
                style={
                  candidateD && swapPanelHeight !== null
                    ? { minHeight: `${String(swapPanelHeight)}px` }
                    : undefined
                }
              >
                {surfaceMounted("activity") && (
                  <>
                    {/* Holdings breakdown. Disconnected visitors already see balance context
              inline in the pay field ("--"), so the strip's old connect prompt
              would be a second wallet ask; render nothing instead. */}
                    {isConnected && !candidateD && <AssetsStrip claimableCount={claimableCount} />}

                    {/* ERC-8262 credential proof (0x04), only while the deploy turns it on;
                  in the Candidate D look it is the Swap panel's Trust row instead. */}
                    {isConnected && CREDENTIAL_PROOF !== undefined && !candidateD && (
                      <Suspense fallback={null}>
                        <CredentialProofPanel
                          settings={CREDENTIAL_PROOF}
                          unlocks={credentialUnlocks}
                          trustEconomicsLive={features.trustEconomicsLive}
                        />
                      </Suspense>
                    )}

                    {/* Narrowing removes ways to start a Peer operation, never the
                  way back to one already submitted (trade/RampRecovery.tsx). */}
                    {tabsShown && !surfaces.modes.includes("onramp") && <PurchaseRecovery />}
                    {tabsShown && !surfaces.modes.includes("offramp") && (
                      <CashOutRecovery items={localOfframps} active={selectedTab === "activity"} />
                    )}

                    <section className="launch-txlog" aria-label="Transaction log">
                      {!isConnected ? (
                        <div className="send-card">
                          <p className="send-note">Your trades show here.</p>
                          <button
                            className="submit-btn send-cta"
                            type="button"
                            onClick={hostOwnsWalletUi ? requestHostConnect : openConnectModal}
                          >
                            Connect wallet
                          </button>
                        </div>
                      ) : candidateD ? (
                        selectedTab === "activity" ? (
                          <AccountOverview
                            historyCount={
                              activities.length +
                              localSends.length +
                              localRamps.length +
                              localOfframps.length
                            }
                            historyLoading={ordersLoading || isRefreshing}
                            onRefreshHistory={refreshActivity}
                            onSelectToken={handleOverviewToken}
                            onShowStealth={handleClaimNudge}
                            stealthScanned={stealthClaim.hasScanned}
                            history={
                              <ActivityFeed
                                activities={activities}
                                localHistory={{
                                  claims:
                                    STEALTH_CLAIM_LIVE && !claimInXochiApp
                                      ? stealthClaim.receipts
                                      : [],
                                  sends: localSends,
                                  purchases: localRamps,
                                  cashOuts: localOfframps,
                                }}
                                isLoading={ordersLoading || isRefreshing}
                                error={ordersError}
                                hasMore={hasMoreOrders}
                                isConnected={isConnected}
                                enableAgents={enableAgents}
                                connectedWallet={address}
                                sessionWallet={sessionWallet}
                                needsSignIn={historyNeedsSignIn}
                                isSigningIn={sessionState === "signing"}
                                onSignIn={handleActivitySignIn}
                                onRefresh={refreshActivity}
                                onLoadMore={loadMoreOrders}
                                onOpenPurchase={
                                  surfaces.modes.includes("onramp") ? openPurchase : undefined
                                }
                                onOpenCashOut={
                                  surfaces.modes.includes("offramp") ? openCashOut : undefined
                                }
                                onRetrySwap={swapShown ? handleRetrySwap : undefined}
                                onClaimNudge={STEALTH_CLAIM_LIVE ? handleClaimNudge : undefined}
                                claimWaiting={waitingAmounts}
                                claimableCount={claimableCount}
                                embedded
                              />
                            }
                          />
                        ) : null
                      ) : (
                        <ActivityFeed
                          activities={activities}
                          localHistory={{
                            claims:
                              STEALTH_CLAIM_LIVE && !claimInXochiApp ? stealthClaim.receipts : [],
                            sends: localSends,
                            purchases: localRamps,
                            cashOuts: localOfframps,
                          }}
                          isLoading={ordersLoading || isRefreshing}
                          error={ordersError}
                          hasMore={hasMoreOrders}
                          isConnected={isConnected}
                          enableAgents={enableAgents}
                          connectedWallet={address}
                          sessionWallet={sessionWallet}
                          needsSignIn={historyNeedsSignIn}
                          isSigningIn={sessionState === "signing"}
                          onSignIn={handleActivitySignIn}
                          onRefresh={refreshActivity}
                          onLoadMore={loadMoreOrders}
                          onOpenPurchase={
                            surfaces.modes.includes("onramp") ? openPurchase : undefined
                          }
                          onOpenCashOut={
                            surfaces.modes.includes("offramp") ? openCashOut : undefined
                          }
                          onRetrySwap={swapShown ? handleRetrySwap : undefined}
                          onClaimNudge={STEALTH_CLAIM_LIVE ? handleClaimNudge : undefined}
                          claimWaiting={waitingAmounts}
                          claimableCount={claimableCount}
                        />
                      )}
                    </section>
                  </>
                )}
              </div>
            )}

            {/* Standalone privacy/trust UI renders only when it is relevant: a
          connected wallet can initialize keys, scan, and claim; an
          anonymous visitor can do none of that, so the Claims tab does not
          exist for them (trade-widget-mvp.md: "appears only when relevant or
          requested"). The in-form surfaces (toggle captions, contextual stealth
          notices) carry the education. */}
            {claimsAvailable && (
              <div {...panelProps("claims")}>
                {surfaceMounted("claims") && (
                  <section className="launch-stealth" aria-label="Stealth receiving">
                    <PrivacyPanel
                      candidateD={candidateD}
                      trustScore={trustScore}
                      disclosuresLive={features.verificationBetaLive}
                      shieldedAccountsLive={SHIELDED_ACCOUNTS_LIVE}
                      connectedProviders={verifyState?.connectedProviders ?? []}
                      isConnected={isConnected}
                      stealthKeys={stealthClaim.keyStatus}
                      onInitializeStealth={stealthClaim.initializeKeys}
                      onUnlockStealth={handleClaimsAction}
                      onReviewWalletLookup={
                        tabsShown && tabShown("send")
                          ? () => {
                              selectNavigation({ tab: "send", receive: true });
                              setReceiveReviewRequested(true);
                            }
                          : undefined
                      }
                      stealthKeysBusy={claimsBusy !== null}
                    />

                    {fundsInReceive ? (
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        onClick={showStealthFunds}
                      >
                        Open Stealth funds
                      </button>
                    ) : (
                      stealthFunds
                    )}
                  </section>
                )}
              </div>
            )}
            {tabsShown &&
              !(selectedTab === "trade" && tradeMode === "swap") &&
              !(selectedTab === "send" && showSendQuote) && (
                <BugReport
                  key={selectedTab + tradeMode + receive}
                  screen={
                    selectedTab === "trade"
                      ? tradeMode
                      : selectedTab === "send" && receive
                        ? "receive"
                        : selectedTab
                  }
                />
              )}
          </main>
          <span
            className="sr-only"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            hidden={!attention && !announce}
          >
            {attention && announce ? "Your payment needs attention." : ""}
          </span>
        </StealthCompletionContext>
      </ClaimInXochiAppContext>
    </WidgetPlaces>
  );
}
