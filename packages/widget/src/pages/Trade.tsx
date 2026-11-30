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

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useAccount, useConfig } from "wagmi";
import { watchAccount } from "wagmi/actions";
import type { ResolvedRecipient } from "../lib/recipient/index.js";
import { useOrderHistory } from "../hooks/useOrderHistory.js";
import { useWalletSession } from "../hooks/useWalletSession.js";
import { useLocalActivity } from "../hooks/useLocalActivity.js";
import { useAgentRegistry } from "../hooks/useAgentRegistry.js";
import { useAgentStream } from "../hooks/useAgentStream.js";
import { useStealthClaim } from "../hooks/useStealthClaim.js";
import { useTrustScore } from "../hooks/useTrustScore.js";
import { useSettlements } from "../hooks/useSettlements.js";
import { useCapabilities } from "../hooks/useCapabilities.js";
import { useToast } from "../components/Toast.js";
import { AssetsStrip } from "../components/AssetsStrip.js";
import { MobileSigningBanner } from "../components/MobileSigningBanner.js";
import { ActivityFeed } from "../components/ActivityFeed.js";
import { PrivacyPanel } from "../components/PrivacyPanel.js";
import { StealthClaims, type ClaimsAction, type ClaimsBusy } from "../components/StealthClaims.js";
import {
  StealthCompletionContext,
  type StealthCompletion,
} from "../components/stealthCompletionContext.js";
import { describeWaiting, waitingPayouts } from "../lib/waitingPayouts.js";
import { AccountChip } from "../components/AccountChip.js";
import { useLocalSends } from "../hooks/useLocalSends.js";
import { useLocalOfframps } from "../ramp/offramp/OfframpActivityList.js";
import { useRampSummaries } from "../hooks/useRampSummaries.js";
import { SwapPanel, type SwapPrefill } from "./trade/SwapPanel.js";
import { PaymentAppSend } from "../ramp/offramp/PaymentAppSend.js";
import { RAMP_HOST_GATE_COPY, useRampHostGate } from "../lib/rampHostGate.js";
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
import { truncateAddress } from "../utils/format.js";
import { SendPanel } from "./send/SendPanel.js";
import {
  WidgetTabs,
  widgetTabIds,
  type TradeMode,
  type WidgetTab,
  type WidgetTabId,
} from "./trade/WidgetTabs.js";
import { SHIELDED_ACCOUNTS_LIVE, STEALTH_CLAIM_LIVE } from "./trade/config.js";
import { CLAIMS_HASH, claimsPath, type EmbedLook } from "./trade/embedParams.js";
import { widgetSurfaces } from "./trade/embedNarrowing.js";
import {
  CLAIM_IN_XOCHI_APP,
  ClaimInXochiAppContext,
  WidgetTabsContext,
} from "../components/widgetTabsContext.js";
import { HOST_WALLET_ID } from "../wagmi.js";
import { reportSwapFailure } from "../lib/reportClient.js";
import { buildHistoryFailureRef } from "../lib/swapFlowPhase.js";
import { mergeHistorySwap } from "../lib/localActivity.js";
import {
  getWalletSessionAddress,
  getWalletSessionGeneration,
  getWalletToken,
  hasWalletSession,
} from "../lib/walletSession.js";
import { getTokenInfoForChain } from "@xochi/client";
import type { SwapActivityItem } from "../types/activity.js";
import { hostBridge } from "../lib/hostBridge.js";
import { parseEmbedParams, type HostConnection, type WalletUi } from "@xochi/widget-lib";

import {
  APP_VERSION,
  STEALTH_CASHOUT,
  readWidgetEmbedConfig,
  type WidgetEmbedConfig,
} from "../config.js";
import { OfframpRoute } from "../ramp/offramp/OfframpRoute.js";
import { cashoutEligible } from "../ramp/offramp/stealthCashout.js";
import { useCashoutRails } from "../ramp/offramp/useStealthCashout.js";
import type { ChainStealthPayment } from "../hooks/useStealthScanner.js";

// Minimum spin time for the activity refresh button, so a fast or no-op refresh
// still gives visible feedback instead of flickering imperceptibly.
const MIN_REFRESH_SPIN_MS = 550;

type WalletUiConnection = Pick<HostConnection, "walletUi" | "requestConnect" | "onWalletUi">;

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

export function Trade({
  look,
  hostConnection = hostBridge,
  embed,
  enableAgents = typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("agents") === "1",
}: TradeProps) {
  const { isConnected, address, connector } = useAccount();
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
  const [cashingOut, setCashingOut] = useState<ChainStealthPayment | null>(null);
  // Effective score: 0 while trust economics is off, so the panel shows Standard.
  const { trustScore, verifyState } = useTrustScore();
  // Server-owned trust launch flags (xochi#656); all off until the server says so.
  const { features } = useCapabilities();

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
  const { claimableCount, claimable, refresh: refreshSettlements } = useSettlements();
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
        getTokenInfoForChain(item.data.fromToken, item.data.fromChainId)?.symbol ??
        item.data.fromToken;
      const to =
        getTokenInfoForChain(item.data.toToken, item.data.toChainId)?.symbol ?? item.data.toToken;
      const send = item.data.sendRecipientDisplay;
      showToast(
        send
          ? `Sent with ${send.mode} to ${send.label}`
          : item.data.swapRecipientLabel || item.data.recipientTag
            ? `Sent to ${item.data.swapRecipientLabel ?? `@${item.data.recipientTag}`}`
            : `${from} to ${to} swap complete`,
        "success",
      );
    },
    [showToast],
  );
  const { swaps: localSwaps, refresh: refreshLocal } = useLocalActivity({
    onComplete: handleSwapComplete,
  });
  const localSends = useLocalSends();
  const localOfframps = useLocalOfframps();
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
  const waitingAmounts = waiting.every((payout) => payout.kind === "known")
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

  // In-frame tabs. Claims exists only where its content can render (stealth
  // receive live + a connected wallet); when it disappears while selected (the
  // wallet disconnects), the selection falls back to Trade. Every panel stays
  // mounted and is only hidden, so leaving Swap mid-quote keeps the quote, the
  // flow modal and every in-progress field exactly as they were. The same holds
  // one level down: Trade's Buy | Swap mode and Send's destination kind.
  //
  // The three selections use the embed contract's vocabularies (WidgetTabs.tsx),
  // so frame-URL parameters can seed and narrow them without reshaping this.
  //
  // A host can narrow tabs, modes and destinations (embedNarrowing.ts); only
  // the full layout has them, so a tabless frame stays the Swap card.
  const { openConnectModal } = useConnectModal();
  const rampGate = useRampHostGate();
  const tabsBaseId = useId();
  const modesBaseId = useId();
  const [{ surfaces, fiatCurrency, fromChainId }] = useState(() => {
    const config = tabsShown ? (embed ?? readWidgetEmbedConfig()) : {};
    return {
      surfaces: widgetSurfaces(config),
      fiatCurrency: config.fiatCurrency,
      fromChainId: parseEmbedParams(window.location.search).fromChainId,
    };
  });
  const tabShown = (tab: WidgetTabId): boolean => !tabsShown || surfaces.tabs.includes(tab);
  const swapShown = !tabsShown || surfaces.modes.includes("swap");
  const fallbackTab = surfaces.tabs.find((t) => t !== "claims");
  const claimsAvailable = tabsShown && STEALTH_CLAIM_LIVE && isConnected && tabShown("claims");
  const cashoutRails = useCashoutRails(claimsAvailable && !!STEALTH_CASHOUT, STEALTH_CASHOUT);
  const [selectedTab, setSelectedTab] = useState<WidgetTabId>(() =>
    surfaces.initialTab === "claims" ? (fallbackTab ?? "claims") : (surfaces.initialTab ?? "trade"),
  );
  if (selectedTab === "claims" && !claimsAvailable && fallbackTab !== undefined)
    setSelectedTab(fallbackTab);
  const [tradeMode, setTradeMode] = useState<TradeMode>(surfaces.initialMode ?? "swap");
  // Opened from a tabless frame's claim link (`#claims`), or by a host's
  // `initialTab=claims`: land on Claims as soon as it exists, which is after
  // the wallet reconnects. Any tab the user picks first wins.
  const [claimsWanted, setClaimsWanted] = useState(
    () => tabsShown && (window.location.hash === CLAIMS_HASH || surfaces.initialTab === "claims"),
  );
  if (claimsWanted && claimsAvailable) {
    setClaimsWanted(false);
    setSelectedTab("claims");
  }
  const pendingSendRetry = useRef<AbortController | undefined>(undefined);
  const cancelSendRetry = useCallback(() => pendingSendRetry.current?.abort(), []);
  const selectTab = useCallback((tab: WidgetTabId): void => {
    if (tab !== "send") pendingSendRetry.current?.abort();
    setClaimsWanted(false);
    setSelectedTab(tab);
    if (tab !== "send") {
      setSendQuoteRecipient(undefined);
      setRetryPrefill((prefill) => (prefill?.fromSend ? null : prefill));
    }
  }, []);
  const tabs: WidgetTab[] = [
    { id: "trade" as const, label: "Trade" },
    { id: "send" as const, label: "Send" },
    { id: "activity" as const, label: "Activity" },
  ].filter((t) => tabShown(t.id));
  if (claimsAvailable)
    tabs.push({
      id: "claims",
      label: "Claims",
      count: claimableCount,
      countLabel: "ready to claim",
    });
  const modeTabs: WidgetTab<TradeMode>[] = surfaces.modes.map((mode) => ({
    id: mode,
    label: mode === "onramp" ? "Buy" : mode === "offramp" ? "Cash out" : "Swap",
  }));
  const modePanelProps = (mode: TradeMode) => {
    if (!tabsShown) return { className: "widget-panel" } as const;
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
    return {
      role: "tabpanel",
      id: ids.panel,
      "aria-labelledby": ids.tab,
      hidden: selectedTab !== tab,
      className: "widget-panel",
    } as const;
  };

  // Retry: lift a prefill for SwapPanel. A monotonic nonce makes each click
  // distinct so re-clicking the same row re-applies (SwapPanel keys off it).
  const [retryPrefill, setRetryPrefill] = useState<SwapPrefill | null>(null);
  const retryNonce = useRef(0);
  const recipientDeps = useRecipientDeps();
  const [sendRetry, setSendRetry] = useState<SendRetryDraft>();
  useEffect(() => cancelSendRetry, [address, cancelSendRetry]);
  const [sendQuoteRecipient, setSendQuoteRecipient] = useState<ResolvedRecipient>();
  const showSendQuote = sendQuoteRecipient !== undefined;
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

  // A stealth swap settles to a one-time private address the user must claim. When
  // one settles in the full widget, switch to the Claims tab -- otherwise the
  // claim step is invisible (see #352) -- and, with the keys unlocked, scan so
  // the payment is there to claim. With the keys locked the Claims tab offers
  // the one-click unlock instead of prompting for a signature unasked. The
  // receipt's "Claim your payment" lands here too, in that layout.
  //
  // Without tabs (`layout=swap`) there is no Claims panel to land on, so a
  // settlement refreshes the count and does not scan; the receipt's Claim
  // payment goes to `openClaims` instead and never reaches this handler. The
  // count needs a wallet session, which the wallet-first default lacks, and the
  // receipt's Claim payment goes once the flow modal closes, so the settlement
  // is remembered and keeps the claims row up as the way to claim it (the #352
  // invisible-claim failure, in a tabless frame).
  const [stealthSettledHere, setStealthSettledHere] = useState(false);
  const handleStealthSettled = useCallback((): void => {
    // A stealth settlement is exactly when a new claimable row appears
    // server-side, and the count is otherwise only fetched once at page load.
    refreshSettlements();
    if (!tabsShown) {
      setStealthSettledHere(true);
      return;
    }
    if (stealthClaim.keysReady) void stealthClaim.scan();
    selectTab("claims");
  }, [tabsShown, stealthClaim, refreshSettlements, selectTab]);

  // The claims nudge (and the history row's claim action) promise "a payment is
  // ready", so the landing must show that payment or the step that unlocks it.
  // A navigation never prompts for a signature: with the keys locked the
  // Claims tab shows what is waiting and the one-click unlock.
  const handleClaimNudge = useCallback((): void => {
    if (stealthClaim.keysReady) {
      void stealthClaim.scan();
    }
    refreshSettlements();
    selectTab("claims");
  }, [stealthClaim, refreshSettlements, selectTab]);

  // A tabless frame claims on the full widget, in a tab of its own.
  const openClaims = useCallback((): void => {
    window.open(claimsPath(look.theme), "_blank", "noopener,noreferrer");
  }, [look.theme]);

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
  const stealthCompletion: StealthCompletion | null =
    STEALTH_CLAIM_LIVE &&
    !claimInXochiApp &&
    address &&
    stealthClaim.keysReady &&
    !stealthNeedsSignIn
      ? {
          payments: stealthClaim.payments.filter(
            (payment) => !stealthClaim.settledPayments.has(payment),
          ),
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
          showToast("Send is unavailable in this widget.", "error");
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
        selectTab("send");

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
      setTradeMode("swap");
      selectTab("trade");
    },
    [recipientDeps, selectTab, showToast, surfaces.tabs],
  );

  const handleSendQuote = (order: Omit<SwapPrefill, "nonce">, recipient: ResolvedRecipient) => {
    pendingSendRetry.current?.abort();
    retryNonce.current += 1;
    const label = recipient.shieldedAlias
      ? `@${recipient.shieldedAlias}`
      : (recipient.name ??
        (recipient.address
          ? truncateAddress(recipient.address)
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

  // Report: assemble a failure reference from the history row and fire the same
  // best-effort POST /api/report the live modal uses. It never throws (the
  // client swallows + logs transport errors), so confirm optimistically.
  const handleReportSwap = useCallback(
    (item: SwapActivityItem): void => {
      const ref = buildHistoryFailureRef(item, address, APP_VERSION);
      void reportSwapFailure(ref);
      showToast("Thanks. Report received.", "success");
    },
    [address, showToast],
  );

  return (
    <WidgetTabsContext value={tabsShown}>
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
            <div className="widget-bar">
              {tabsShown && (
                <WidgetTabs
                  baseId={tabsBaseId}
                  tabs={tabs}
                  active={selectedTab}
                  onSelect={selectTab}
                />
              )}
              {!hostOwnsWalletUi && <AccountChip />}
            </div>

            {tabsShown && tabs.length === 0 && (
              <p className="send-note" role="note">
                This host has not enabled any section of the widget.
              </p>
            )}

            {tabShown("trade") && (
              <div {...panelProps("trade")}>
                {tabsShown && (
                  <div className="widget-bar">
                    <WidgetTabs
                      baseId={modesBaseId}
                      tabs={modeTabs}
                      active={tradeMode}
                      onSelect={setTradeMode}
                      label="Trade mode"
                      className="widget-tabs trade-modes"
                    />
                  </div>
                )}

                {tabsShown && surfaces.modes.includes("onramp") && (
                  <div {...modePanelProps("onramp")}>
                    <BuyPanel
                      active={selectedTab === "trade" && tradeMode === "onramp"}
                      fiatCurrency={fiatCurrency}
                      onConnectRequest={hostOwnsWalletUi ? requestHostConnect : openConnectModal}
                    />
                  </div>
                )}

                {tabsShown && surfaces.modes.includes("offramp") && (
                  <div {...modePanelProps("offramp")}>
                    <div className="send-card">
                      {rampGate === "ready" ? (
                        <PaymentAppSend
                          active={selectedTab === "trade" && tradeMode === "offramp"}
                          fiatCurrency={fiatCurrency}
                          stealthClaimedTo={stealthClaim.claimedTo}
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
                            `${waitingAmounts}. Open Claims`
                          ) : claimableCount > 0 ? (
                            <>
                              <span className="claims-nudge__count">{claimableCount}</span>
                              {claimableCount === 1 ? "payment is" : "payments are"} ready to claim
                            </>
                          ) : (
                            "Open Claims"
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
                <SendPanel
                  active={selectedTab === "send"}
                  initialChain={fromChainId}
                  destinations={surfaces.destinations}
                  showQuote={showSendQuote}
                  retry={sendRetry}
                  onEditRetry={cancelSendRetry}
                  quoteMount={sendSwapMount}
                  onQuote={handleSendQuote}
                  onCloseQuote={() => {
                    setSendQuoteRecipient(undefined);
                    setRetryPrefill(null);
                  }}
                  onConnectRequest={hostOwnsWalletUi ? requestHostConnect : undefined}
                />
              </div>
            )}

            {(swapShown || retryPrefill) &&
              createPortal(
                <SwapPanel
                  prefill={retryPrefill}
                  sendRecipient={selectedTab === "send" ? sendQuoteRecipient : undefined}
                  onStealthSettled={handleStealthSettled}
                  onGoToClaims={tabsShown || claimInXochiApp ? undefined : openClaims}
                  howItWorks={look.howItWorks && !(selectedTab === "send" && showSendQuote)}
                  onConnectRequest={hostOwnsWalletUi ? requestHostConnect : undefined}
                />,
                swapSurface,
              )}

            {tabsShown && tabShown("activity") && (
              <div {...panelProps("activity")}>
                {/* Holdings breakdown. Disconnected visitors already see balance context
              inline in the pay field ("--"), so the strip's old connect prompt
              would be a second wallet ask; render nothing instead. */}
                {isConnected && <AssetsStrip />}

                {/* Narrowing removes ways to start a Peer operation, never the
                  way back to one already submitted (trade/RampRecovery.tsx). */}
                {tabsShown && !surfaces.modes.includes("onramp") && <PurchaseRecovery />}
                {tabsShown && !surfaces.modes.includes("offramp") && (
                  <CashOutRecovery
                    items={localOfframps}
                    fiatCurrency={fiatCurrency}
                    active={selectedTab === "activity"}
                  />
                )}

                <section className="launch-txlog" aria-label="Transaction log">
                  {!isConnected ? (
                    <div className="send-card">
                      <p className="send-note">
                        See your swaps, sends, purchases and cash outs here.
                      </p>
                      <button
                        className="submit-btn send-cta"
                        type="button"
                        onClick={hostOwnsWalletUi ? requestHostConnect : openConnectModal}
                      >
                        Connect wallet
                      </button>
                    </div>
                  ) : (
                    <ActivityFeed
                      activities={activities}
                      localHistory={{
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
                      onReportSwap={handleReportSwap}
                      onRetrySwap={swapShown ? handleRetrySwap : undefined}
                      onClaimNudge={STEALTH_CLAIM_LIVE ? handleClaimNudge : undefined}
                      claimWaiting={waitingAmounts}
                    />
                  )}
                </section>
              </div>
            )}

            {/* Standalone privacy/trust UI renders only when it is relevant: a
          connected wallet can initialize keys, register, scan, and claim; an
          anonymous visitor can do none of that, so the Claims tab does not
          exist for them (trade-widget-mvp.md: "appears only when relevant or
          requested"). The in-form surfaces (toggle captions, contextual stealth
          notices) carry the education. */}
            {claimsAvailable && (
              <div {...panelProps("claims")}>
                <section className="launch-stealth" aria-label="Stealth receiving">
                  <PrivacyPanel
                    trustScore={trustScore}
                    disclosuresLive={features.verificationBetaLive}
                    shieldedAccountsLive={SHIELDED_ACCOUNTS_LIVE}
                    connectedProviders={verifyState?.connectedProviders ?? []}
                    isConnected={isConnected}
                    stealthKeys={stealthClaim.keyStatus}
                    stealthRegistrable={stealthClaim.isInitialized}
                    stealthRegistered={stealthClaim.isRegistered}
                    onInitializeStealth={stealthClaim.initializeKeys}
                    onUnlockStealth={handleClaimsAction}
                    onRegisterStealth={stealthClaim.registerMetaAddress}
                    stealthKeysBusy={claimsBusy !== null}
                    stealthRegistering={stealthClaim.isRegistering}
                  />

                  <StealthClaims
                    payments={stealthClaim.payments}
                    isClaiming={stealthClaim.isClaiming}
                    isConfirming={stealthClaim.isConfirming}
                    action={claimsAction}
                    busy={claimsBusy}
                    onAction={handleClaimsAction}
                    walletAddress={address}
                    error={stealthClaim.error}
                    lastScannedBlock={stealthClaim.lastScannedBlock}
                    hasScanned={stealthClaim.hasScanned}
                    waiting={waiting}
                    onClaim={stealthClaim.claim}
                    onClaimAll={stealthClaim.claimAll}
                    cashOut={
                      STEALTH_CASHOUT
                        ? {
                            eligible: (payment) =>
                              !stealthClaim.settledPayments.has(payment) &&
                              cashoutEligible(payment, STEALTH_CASHOUT, cashoutRails),
                            onCashOut: setCashingOut,
                            active: cashingOut,
                          }
                        : undefined
                    }
                  />
                  {cashingOut && STEALTH_CASHOUT && stealthClaim.payments.includes(cashingOut) && (
                    <OfframpRoute
                      key={`${address ?? ""}:${cashingOut.chainId}:${cashingOut.announcement.txHash}:${cashingOut.announcement.logIndex}`}
                      from={{ kind: "stealth", payment: cashingOut }}
                      rails={cashoutRails}
                      onClose={() => setCashingOut(null)}
                    />
                  )}
                </section>
              </div>
            )}
          </main>
        </StealthCompletionContext>
      </ClaimInXochiAppContext>
    </WidgetTabsContext>
  );
}
