import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { CHAIN_NAMES, type ChainId } from "@xochi/client";

import { CHAIN_ICONS } from "../assets/chains/index.js";
import { usePortfolioHistory, type PortfolioRange } from "../hooks/usePortfolioHistory.js";
import { usePreferences } from "../hooks/usePreferences.js";
import { useNameAvatar } from "../hooks/useNameAvatar.js";
import { usePrimaryName } from "../hooks/usePrimaryName.js";
import { usePublicBalances } from "../hooks/usePublicBalances.js";
import { usePrices } from "../hooks/usePrices.js";
import { formatHolding, pricingSymbol } from "../lib/balances.js";
import { formatUsdIn } from "../lib/fiatDisplay.js";
import { truncateAddress } from "../utils/format.js";
import { AddressMark } from "./AddressMark.js";
import { BalanceGraph } from "./BalanceGraph.js";
import { InfoPopover } from "./InfoPopover.js";
import { PrivacyBars } from "./PrivacyBars.js";
import { TokenIcon } from "./TokenIcon.js";
import { WrapModal } from "./WrapModal.js";
import { useOverviewListFit } from "./useOverviewListFit.js";
import { WidgetTabs, widgetTabIds, type WidgetTab } from "../pages/trade/WidgetTabs.js";

export type OverviewTab = "tokens" | "history";

interface TokenRow {
  symbol: string;
  chainId: number;
  amount: number;
  usd: number | null;
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={spinning ? "activity-refresh-icon activity-refresh-icon--spinning" : undefined}
      aria-hidden="true"
    >
      <path d="M13.65 4.5A6 6 0 1 0 14 8" />
      <path d="M14 1.5V5h-3.5" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="7" height="7" />
      <path d="M3.5 10.5h-1v-8h8v1" />
    </svg>
  );
}

export function AccountOverview({
  history,
  historyCount,
  historyLoading,
  onRefreshHistory,
  onSelectToken,
  onShowStealth,
  stealthScanned,
}: {
  history: ReactNode;
  historyCount: number;
  historyLoading: boolean;
  onRefreshHistory: () => void;
  onSelectToken: (chainId: number, symbol: string) => void;
  onShowStealth: () => void;
  stealthScanned: boolean;
}) {
  const { address } = useAccount();
  const primaryName = usePrimaryName(address);
  const avatar = useNameAvatar(primaryName, address, "self");
  const balances = usePublicBalances();
  const { estimateUsd, livePrices } = usePrices();
  const { currency } = usePreferences().preferences;
  const [range, setRange] = useState<PortfolioRange>("1d");
  const [tab, setTab] = useState<OverviewTab>("tokens");
  const [copied, setCopied] = useState(false);
  const [wrapOpen, setWrapOpen] = useState(false);
  const historySeries = usePortfolioHistory(balances.holdings, range);

  const tokenRows = useMemo<TokenRow[]>(
    () =>
      balances.holdings
        .flatMap((holding) =>
          holding.perChain.map(({ chainId, amount }) => ({
            symbol: holding.symbol,
            chainId,
            amount,
            usd: estimateUsd(amount, pricingSymbol(holding.symbol)),
          })),
        )
        .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1)),
    [balances.holdings, estimateUsd],
  );
  const totalUsd = tokenRows.reduce((total, row) => total + (row.usd ?? 0), 0);
  const incomplete = balances.hasUnread || balances.isLoading || balances.isError;
  const first = historySeries.points[0]?.value;
  const last = historySeries.points.at(-1)?.value;
  const change = first && last !== undefined ? ((last - first) / first) * 100 : null;
  const tabs: readonly WidgetTab<OverviewTab>[] = [
    { id: "tokens", label: "Tokens", count: tokenRows.length },
    { id: "history", label: "History", count: historyCount },
  ];
  const tokenPanel = widgetTabIds("wallet-overview", "tokens");
  const historyPanel = widgetTabIds("wallet-overview", "history");

  const copyAddress = (): void => {
    if (!address) return;
    void navigator.clipboard.writeText(address).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1_500);
      },
      (error: unknown) => console.warn("Could not copy the wallet address.", error),
    );
  };
  const refresh = (): void => {
    balances.refetch();
    onRefreshHistory();
  };
  const overviewRef = useRef<HTMLElement>(null);
  const listFit = useOverviewListFit(overviewRef);
  const accountLabel = primaryName?.name ?? (address ? truncateAddress(address) : "Wallet");
  const formatUsd = (value: number | null) => formatUsdIn(value, currency, livePrices);

  return (
    <section
      ref={overviewRef}
      style={
        listFit === null
          ? undefined
          : ({ "--cd-overview-list-max": `${listFit}px` } as CSSProperties)
      }
      className="wallet-overview"
      aria-label="Wallet overview"
      data-tap-target-exemption="compact-wallet-overview"
    >
      <header className="wallet-overview__head">
        <div className="wallet-overview__account">
          {address && (
            <AddressMark
              value={address}
              className="wallet-overview__account-mark"
              shape="square"
              sources={avatar}
            />
          )}
          <span className="wallet-overview__account-name" title={address}>
            {accountLabel}
          </span>
          {primaryName && address && (
            <span className="wallet-overview__address">{truncateAddress(address)}</span>
          )}
          {primaryName && <span className="wallet-overview__service">{primaryName.service}</span>}
          <button
            type="button"
            className="wallet-overview__icon-button"
            onClick={copyAddress}
            aria-label={copied ? "Copied" : "Copy address"}
            title={copied ? "Copied" : "Copy address"}
          >
            <CopyIcon />
          </button>
        </div>

        <div className="wallet-overview__value-row">
          <span className="wallet-overview__value">
            {incomplete && tokenRows.length > 0 ? "At least " : ""}
            {incomplete && tokenRows.length === 0 ? "--" : formatUsd(totalUsd)}
          </span>
          <span
            className={`wallet-overview__change${change === null ? "" : change >= 0 ? " wallet-overview__change--up" : " wallet-overview__change--down"}`}
          >
            {change === null ? "--" : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`}
          </span>
          <InfoPopover label="About wallet value" align="start">
            <p>
              Tokens Xochi can send on the networks it supports. Stealth counts once found; Shielded
              funds stay in zk.money and are not counted. The line is your current tokens at past
              prices; deposits and withdrawals do not move it.
            </p>
          </InfoPopover>
          <div className="wallet-overview__ranges" aria-label="Balance graph range">
            {(["1d", "1w", "1m"] as const).map((option) => (
              <button
                key={option}
                type="button"
                className="wallet-overview__range"
                aria-pressed={option === range}
                onClick={() => setRange(option)}
              >
                {option.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <BalanceGraph
          points={historySeries.points}
          range={range}
          change={change}
          loading={historySeries.isLoading}
          error={historySeries.isError}
        />

        <div className="wallet-overview__privacy" aria-label="Balance privacy split">
          <span className="wallet-overview__privacy-cell">
            <PrivacyBars count={1} active />
            <span>Public</span>
            <strong>{formatUsd(totalUsd)}</strong>
          </span>
          <span className="wallet-overview__privacy-cell">
            <PrivacyBars count={2} active />
            <span>Stealth</span>
            {stealthScanned ? (
              <strong>Scanned</strong>
            ) : (
              <button type="button" onClick={onShowStealth}>
                Show
              </button>
            )}
          </span>
          <span className="wallet-overview__privacy-cell">
            <PrivacyBars count={3} active />
            <span>Shielded</span>
            <a href="https://zk.money" target="_blank" rel="noopener noreferrer">
              zk.money<span className="sr-only"> (opens in new tab)</span>
            </a>
          </span>
        </div>
      </header>

      <div className="wallet-overview__section-bar">
        <WidgetTabs
          baseId="wallet-overview"
          tabs={tabs}
          active={tab}
          onSelect={setTab}
          label="Wallet overview sections"
          className="wallet-overview__tabs"
        />
        <button
          type="button"
          className="wallet-overview__refresh"
          onClick={refresh}
          disabled={historyLoading || balances.isLoading}
          aria-label="Refresh wallet overview"
          title="Refresh"
        >
          <RefreshIcon spinning={historyLoading || balances.isLoading} />
        </button>
      </div>

      <div
        role="tabpanel"
        id={tokenPanel.panel}
        aria-labelledby={tokenPanel.tab}
        hidden={tab !== "tokens"}
        className="wallet-overview__panel"
      >
        {balances.isError && (
          <p className="wallet-overview__notice" role="status">
            Some balances unavailable. <button onClick={balances.refetch}>Retry</button>
          </p>
        )}
        {tokenRows.length === 0 && !balances.isLoading ? (
          <p className="wallet-overview__empty">No tokens Xochi can send yet.</p>
        ) : (
          <div className="wallet-overview__token-list">
            {tokenRows.map((row) => {
              const chainIcon = CHAIN_ICONS[row.chainId as ChainId];
              const chain = CHAIN_NAMES[row.chainId as ChainId] ?? String(row.chainId);
              return (
                <button
                  key={`${row.symbol}-${row.chainId}`}
                  type="button"
                  className="wallet-overview__token-row"
                  onClick={() => onSelectToken(row.chainId, row.symbol)}
                  aria-label={`Trade ${formatHolding(row.amount)} ${row.symbol} on ${chain}`}
                >
                  <span className="wallet-overview__token-art">
                    <TokenIcon symbol={row.symbol} className="wallet-overview__token-icon" />
                    {chainIcon && (
                      <img
                        src={chainIcon}
                        alt=""
                        title={chain}
                        className="wallet-overview__chain-icon"
                      />
                    )}
                  </span>
                  <span className="wallet-overview__token-name">
                    <strong>{row.symbol}</strong>
                    <span>{chain}</span>
                  </span>
                  <span className="wallet-overview__token-amount">
                    <strong>{formatHolding(row.amount)}</strong>
                    <span>{formatUsd(row.usd)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {tokenRows.some(({ symbol }) => symbol === "WETH") && (
          <button
            type="button"
            className="wallet-overview__unwrap"
            onClick={() => setWrapOpen(true)}
          >
            Unwrap WETH
          </button>
        )}
      </div>

      <div
        role="tabpanel"
        id={historyPanel.panel}
        aria-labelledby={historyPanel.tab}
        hidden={tab !== "history"}
        className="wallet-overview__panel wallet-overview__panel--history"
      >
        {history}
      </div>
      <WrapModal open={wrapOpen} onClose={() => setWrapOpen(false)} unwrapOnly />
    </section>
  );
}
