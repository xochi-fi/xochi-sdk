import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AZTEC_ICON, CHAIN_ICONS } from "../assets/chains/index.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { PAIR_GLYPH } from "../lib/glyphs.js";
import {
  isSelectable,
  pairAvailabilityHint,
  pairBadgeLabel,
  type PairAvailability,
} from "../lib/pairAvailability.js";
import type { Token } from "../types/intent.js";
import { formatHolding, formatHoldingUsd } from "../lib/balances.js";
import {
  heldFirst,
  heldToken,
  heldTokens,
  type HeldToken,
  type PickerWallet,
} from "../lib/heldTokens.js";
import {
  chainExplorerUrl,
  shortAddress,
  tokenContractAddress,
  tokenExplorerUrl,
} from "../lib/tokenAddress.js";
import { InfoMenu, type InfoMenuItem } from "./InfoMenu.js";
import { TokenIcon } from "./TokenIcon.js";
import {
  CHAIN_SHORT_NAMES,
  EXTENDED_CHAIN_NAMES,
  isCantonDestinationChainId,
  type SelectableChainId,
} from "@xochi/client";
import { CANTON_RECEIVE_ROUTE } from "../constants.js";

const SHORT_NAMES: Readonly<Record<number, string | undefined>> = CHAIN_SHORT_NAMES;

export type TokenSearchMode = "token" | "chain";

/**
 * How a token was picked: from the main list (undefined), a "Your tokens" row
 * ("held"), or that row's Max ("max"). The caller returns focus to the amount
 * for the last two, since the user came for a swap, not another token.
 */
export type TokenPickSource = "held" | "max";

export type ChainSelection =
  | { readonly kind: "chain"; readonly chainId: SelectableChainId }
  | { readonly kind: "zk.money" };

export interface TokenSearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (token: Token, source?: TokenPickSource) => void;
  selectedToken?: Token;
  chainIds: readonly SelectableChainId[];
  tokensByChain: ReadonlyMap<SelectableChainId, readonly Token[]>;
  classify: (token: Token) => PairAvailability;
  initialChainId?: SelectableChainId | null;
  mode?: TokenSearchMode;
  networkLeg?: "Pay" | "Receive";
  onChainSelect?: (selection: ChainSelection) => void;
  chainBlockedReason?: (chainId: SelectableChainId) => string | null;
  zkMoney?: { readonly selected: boolean };
  portalTarget?: HTMLElement | null;
  /**
   * The connected wallet's existing reads. Present only while connected; absent,
   * the picker renders exactly as it does for a visitor.
   */
  wallet?: PickerWallet;
  /** Offer Max on held rows. Passed only where the swap form has a Max itself. */
  offerMax?: boolean;
}

interface TokenRow {
  token: Token;
  availability: PairAvailability;
}

function matchesSearch(query: string, token: Token): boolean {
  const normalized = query.toLowerCase();
  return (
    token.symbol.toLowerCase().includes(normalized) || token.name.toLowerCase().includes(normalized)
  );
}

function buildTokenList(
  chainIds: readonly SelectableChainId[],
  tokensByChain: ReadonlyMap<SelectableChainId, readonly Token[]>,
  selectedChainId: SelectableChainId | null,
  search: string,
  classify: (token: Token) => PairAvailability,
): TokenRow[] {
  const visibleChainIds = selectedChainId === null ? chainIds : [selectedChainId];
  const advertisedTokens = visibleChainIds.flatMap((chainId) => tokensByChain.get(chainId) ?? []);
  const matchedTokens = search
    ? advertisedTokens.filter((token) => matchesSearch(search, token))
    : advertisedTokens;
  const rows = matchedTokens.map((token) => ({ token, availability: classify(token) }));

  return [
    ...rows.filter(({ availability }) => isSelectable(availability)),
    ...rows.filter(({ availability }) => !isSelectable(availability)),
  ];
}

function tokenKey(token: Token): string {
  return `${token.chainId}-${token.address}`;
}

/**
 * The stablecoins offered as one-tap chips above "All tokens", in this order,
 * where the visible chains list them. Curated, not user-editable.
 */
export const FAVORITE_SYMBOLS = ["USDC", "USDT", "DAI", "EURC", "ZCHF", "USDG"] as const;

/**
 * One chip per favorite symbol: the token on `preferredChainId` when that chain
 * lists it, else on the first chain in `rows` order. Only pickable tokens.
 */
export function favoriteTokens(
  rows: readonly TokenRow[],
  preferredChainId: SelectableChainId | null,
): Token[] {
  const pickable = rows.filter(({ availability }) => isSelectable(availability));
  return FAVORITE_SYMBOLS.flatMap((symbol) => {
    const matches = pickable.filter(({ token }) => token.symbol === symbol);
    const pick = matches.find(({ token }) => token.chainId === preferredChainId) ?? matches[0];
    return pick ? [pick.token] : [];
  });
}

/** Copy address and View details for a token with a contract, else null. */
function tokenMenu(token: Token): { label: string; items: InfoMenuItem[] } | null {
  const address = tokenContractAddress(token);
  if (address === null) return null;
  const href = tokenExplorerUrl(token.chainId as SelectableChainId, address);
  return {
    label: `${token.symbol} ${shortAddress(address)}`,
    items: [
      { kind: "copy", label: "Copy address", value: address },
      ...(href ? [{ kind: "link" as const, label: "View details", href }] : []),
    ],
  };
}

function TokenAddress({ token }: { token: Token }) {
  const address = tokenContractAddress(token);
  if (address === null) return null;
  // The full address is one tap away in the menu; reading the short form aloud
  // with every row would only slow a screen reader down.
  return (
    <span className="token-search-row-address" aria-hidden="true">
      {shortAddress(address)}
    </span>
  );
}

function chainMenuItems(chainId: SelectableChainId): InfoMenuItem[] {
  const href = chainExplorerUrl(chainId);
  return [
    { kind: "copy", label: "Copy chain ID", value: String(chainId) },
    ...(href ? [{ kind: "link" as const, label: "View details", href }] : []),
  ];
}

function SearchIcon() {
  return (
    <svg
      className="token-search-input-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="5" />
      <path d="M11 11L14 14" />
    </svg>
  );
}

export function TokenSearchModal({
  open,
  onClose,
  onSelect,
  selectedToken,
  chainIds,
  tokensByChain,
  classify,
  initialChainId = null,
  mode = "token",
  networkLeg,
  onChainSelect,
  chainBlockedReason,
  zkMoney,
  portalTarget,
  wallet,
  offerMax = false,
}: TokenSearchModalProps) {
  const initialVisibleChain =
    initialChainId !== null && chainIds.includes(initialChainId) ? initialChainId : null;
  const [selectedChainId, setSelectedChainId] = useState<SelectableChainId | null>(
    initialVisibleChain,
  );
  const [chainSearch, setChainSearch] = useState("");
  const [tokenSearch, setTokenSearch] = useState("");
  const [focusedIndex, setFocusedIndex] = useState(0);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const tokenSearchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const chainsRef = useRef<HTMLDivElement>(null);
  const [condensed, setCondensed] = useState(false);

  // Token mode keeps the full network rows while they fit the column and swaps
  // in a compact grid when they would scroll. The rows' height is remembered
  // from the last time they were shown, so the grid goes back to rows once the
  // column is tall enough again. Phone layout wraps pills and never overflows.
  useEffect(() => {
    const column = chainsRef.current;
    if (!open || mode !== "token" || !column || typeof ResizeObserver === "undefined") return;
    let rowsHeight = 0;
    let isCondensed = false;
    const measure = (): void => {
      if (!isCondensed) {
        rowsHeight = column.scrollHeight;
        isCondensed = column.scrollHeight > column.clientHeight + 1;
      } else {
        isCondensed = column.clientHeight < rowsHeight;
      }
      setCondensed(isCondensed);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    return () => {
      observer.disconnect();
      setCondensed(false);
    };
  }, [open, mode, chainIds.length]);

  useEffect(() => {
    if (!open) return;

    setSelectedChainId(
      initialChainId !== null && chainIds.includes(initialChainId) ? initialChainId : null,
    );
    setChainSearch("");
    setTokenSearch("");
    setFocusedIndex(0);
    if (mode === "token") {
      requestAnimationFrame(() => tokenSearchRef.current?.focus());
    }
  }, [open, initialChainId, chainIds, mode]);

  const normalizedChainSearch = chainSearch.trim().toLowerCase();
  const filteredChains = useMemo(() => {
    const matchingChains = chainIds.filter((chainId) => {
      const name = EXTENDED_CHAIN_NAMES[chainId] ?? "";
      const shortName = CHAIN_SHORT_NAMES[chainId] ?? "";
      return (
        normalizedChainSearch === "" ||
        `${name} ${shortName}`.toLowerCase().includes(normalizedChainSearch)
      );
    });

    // Canton is a Receive-only destination. Keep it at the top of the ordinary
    // Receive network list so it is discoverable without scrolling, while
    // preserving the capability-derived order everywhere else. This changes
    // presentation only; route eligibility still comes from `chainIds`.
    if (mode !== "chain" || networkLeg !== "Receive") return matchingChains;
    return [
      ...matchingChains.filter(isCantonDestinationChainId),
      ...matchingChains.filter((chainId) => !isCantonDestinationChainId(chainId)),
    ];
  }, [chainIds, mode, networkLeg, normalizedChainSearch]);
  const showAllNetwork =
    mode === "token" && (normalizedChainSearch === "" || "all".includes(normalizedChainSearch));
  const showZkMoneyNetwork =
    mode === "chain" &&
    zkMoney &&
    (normalizedChainSearch === "" || "zk.money".includes(normalizedChainSearch));
  const hasVisibleNetwork =
    showAllNetwork || Boolean(showZkMoneyNetwork) || filteredChains.length > 0;

  const tokens = useMemo(() => {
    const rows = buildTokenList(chainIds, tokensByChain, selectedChainId, tokenSearch, classify);
    return wallet
      ? heldFirst(rows, wallet, ({ availability }) => isSelectable(availability))
      : rows;
  }, [chainIds, tokensByChain, selectedChainId, tokenSearch, classify, wallet]);
  const showAllChains = selectedChainId === null;

  // Cross-chain and independent of the chain filter: the point is to start from
  // what the wallet holds. Only pickable tokens; a held token whose pair is
  // locked or unsupported keeps its explained row in the list below.
  const held = useMemo<HeldToken[]>(
    () =>
      mode === "token" && wallet
        ? heldTokens(
            chainIds,
            tokensByChain,
            wallet,
            (token) =>
              isSelectable(classify(token)) && (!tokenSearch || matchesSearch(tokenSearch, token)),
          )
        : [],
    [mode, wallet, chainIds, tokensByChain, classify, tokenSearch],
  );
  const heldLoading = wallet !== undefined && wallet.isLoading && held.length === 0;
  const heldFailed = wallet !== undefined && !wallet.isLoading && wallet.isError;
  const showHeld = held.length > 0 || heldLoading || (heldFailed && !tokenSearch);
  const favorites = useMemo(
    () =>
      mode === "token" && !tokenSearch
        ? favoriteTokens(
            tokens,
            selectedChainId ?? (selectedToken?.chainId as SelectableChainId | undefined) ?? null,
          )
        : [],
    [mode, tokenSearch, tokens, selectedChainId, selectedToken],
  );
  const inlineLabels = wallet !== undefined || favorites.length > 0;
  const rowCount = held.length + tokens.length;

  useEffect(() => {
    setFocusedIndex(0);
  }, [selectedChainId, tokenSearch]);

  useEffect(() => {
    if (!listRef.current) return;
    const rows = listRef.current.querySelectorAll(".token-search-row");
    rows[focusedIndex]?.scrollIntoView({ block: "nearest" });
  }, [focusedIndex]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (mode !== "token" || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;

      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        (target !== tokenSearchRef.current && !target.classList.contains("token-search-row"))
      ) {
        return;
      }

      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next =
        target === tokenSearchRef.current
          ? event.key === "ArrowDown"
            ? 0
            : Math.max(rowCount - 1, 0)
          : Math.max(0, Math.min(focusedIndex + delta, rowCount - 1));
      setFocusedIndex(next);
      requestAnimationFrame(() => {
        const rows = listRef.current?.querySelectorAll<HTMLElement>(".token-search-row");
        rows?.[next]?.focus();
      });
    },
    [focusedIndex, mode, onClose, rowCount],
  );

  const handleOverlayClick = useCallback(
    (event: React.MouseEvent) => {
      if (event.target === event.currentTarget) onClose();
    },
    [onClose],
  );

  const selectChain = (chainId: SelectableChainId): void => {
    if (mode === "token") {
      setSelectedChainId(chainId);
      return;
    }
    if ((chainBlockedReason?.(chainId) ?? null) === null) {
      onChainSelect?.({ kind: "chain", chainId });
    }
  };

  if (!open) return null;

  const networkLabel = networkLeg ? `Select network for ${networkLeg}` : "Select network";
  const networkSearchLabel = networkLeg
    ? `Search ${networkLeg.toLowerCase()} networks`
    : "Search networks";
  const dialogLabel = mode === "chain" ? networkLabel : "Select token";
  const portalRoot = portalTarget?.ownerDocument.body ?? document.body;

  return createPortal(
    <div
      ref={trapRef}
      className="token-search-modal"
      onKeyDown={handleKeyDown}
      onClick={handleOverlayClick}
      role="dialog"
      aria-modal="true"
      aria-label={dialogLabel}
    >
      <div
        className={`token-search-content${mode === "chain" ? " token-search-content--chain" : ""}`}
      >
        <div className="token-search-header">
          <span className="token-search-title">{dialogLabel}</span>
          <button type="button" className="token-search-close" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 3l10 10M13 3L3 13" />
            </svg>
          </button>
        </div>

        <div
          className={`token-search-panels${mode === "chain" ? " token-search-panels--chain" : ""}`}
        >
          <div
            ref={chainsRef}
            className={`token-search-chains${condensed ? " token-search-chains--condensed" : ""}`}
          >
            {/* The token picker filters by tapping a network; its search is the
                token field on the right. Only the network picker searches here. */}
            {mode === "chain" && (
              <div className="token-search-chain-search">
                <div className="token-search-input-container">
                  <SearchIcon />
                  <input
                    className="token-search-input"
                    type="text"
                    placeholder={networkSearchLabel}
                    value={chainSearch}
                    onChange={(event) => setChainSearch(event.target.value)}
                    aria-label={networkSearchLabel}
                  />
                </div>
              </div>
            )}

            {showAllNetwork && (
              <button
                type="button"
                className={`token-search-chain-item ${selectedChainId === null ? "active" : ""}`}
                onClick={() => setSelectedChainId(null)}
                aria-current={selectedChainId === null ? "true" : undefined}
              >
                <svg className="token-search-chain-all-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z" />
                </svg>
                All
              </button>
            )}

            {showZkMoneyNetwork && (
              <button
                type="button"
                className={`token-search-chain-item${zkMoney.selected ? " active" : ""}`}
                aria-current={zkMoney.selected ? "true" : undefined}
                onClick={() => onChainSelect?.({ kind: "zk.money" })}
              >
                <img src={AZTEC_ICON} alt="" className="token-search-chain-icon" />
                <span>zk.money</span>
              </button>
            )}

            {!hasVisibleNetwork && <div className="token-search-empty">No networks found</div>}

            {filteredChains.map((chainId) => {
              const blocked = mode === "chain" ? (chainBlockedReason?.(chainId) ?? null) : null;
              const selected =
                selectedChainId === chainId && (mode !== "chain" || zkMoney?.selected !== true);
              return (
                <div key={chainId} className="token-search-chain">
                  <button
                    type="button"
                    className={`token-search-chain-item${selected ? " active" : ""}${blocked === null ? "" : " token-search-chain-item--blocked"}`}
                    onClick={() => selectChain(chainId)}
                    aria-current={selected ? "true" : undefined}
                    aria-disabled={blocked === null ? undefined : true}
                    title={blocked ?? undefined}
                  >
                    <img src={CHAIN_ICONS[chainId]} alt="" className="token-search-chain-icon" />
                    <span className="token-search-chain-copy">
                      <span>{EXTENDED_CHAIN_NAMES[chainId]}</span>
                      {isCantonDestinationChainId(chainId) && (
                        <span className="token-search-chain-reason">{CANTON_RECEIVE_ROUTE}</span>
                      )}
                      {blocked !== null && (
                        <span className="token-search-chain-reason">{blocked}</span>
                      )}
                    </span>
                  </button>
                  <InfoMenu
                    label={`Chain ${chainId}`}
                    items={chainMenuItems(chainId)}
                    className="token-search-chain-menu"
                  />
                </div>
              );
            })}
          </div>

          {mode === "token" && (
            <div className="token-search-tokens">
              <div className="token-search-input-wrap">
                <div className="token-search-input-container">
                  <SearchIcon />
                  <input
                    ref={tokenSearchRef}
                    className="token-search-input"
                    type="text"
                    placeholder="Search tokens"
                    value={tokenSearch}
                    onChange={(event) => setTokenSearch(event.target.value)}
                    aria-label="Search tokens"
                  />
                </div>
              </div>

              {!inlineLabels && (
                <div className="token-search-section-label">
                  {tokenSearch ? "Results" : "All tokens"}
                </div>
              )}
              <div className="token-search-list" ref={listRef}>
                {showHeld && (
                  <div role="group" aria-labelledby="token-search-held-label">
                    <div
                      id="token-search-held-label"
                      className="token-search-section-label token-search-section-label--inline"
                    >
                      Your tokens
                    </div>
                    {heldLoading ? (
                      <div className="token-search-held-skeleton" aria-hidden="true">
                        {[0, 1].map((key) => (
                          <div key={key} className="token-search-skeleton-row">
                            <div className="skeleton-icon token-search-row-icon" />
                            <div className="token-search-row-info">
                              <div className="skeleton-line skeleton-line--short" />
                              <div className="skeleton-line skeleton-line--medium" />
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : held.length === 0 ? (
                      <p className="token-search-held-note" role="status">
                        Balances unavailable.
                      </p>
                    ) : (
                      held.map(({ token, amount, usd }, index) => {
                        const selected =
                          selectedToken?.address === token.address &&
                          selectedToken.chainId === token.chainId;
                        const amountLabel = `${formatHolding(amount)} ${token.symbol}`;
                        const heldMenu = tokenMenu(token);
                        return (
                          <div
                            key={`held-${tokenKey(token)}`}
                            className={`token-search-held${selected ? " token-search-held--selected" : ""}`}
                          >
                            <div
                              className={`token-search-item${heldMenu ? " token-search-item--menu" : ""}`}
                            >
                              <button
                                type="button"
                                className={`token-search-row token-search-row--held${selected ? " selected" : ""}${
                                  index === focusedIndex ? " focused" : ""
                                }`}
                                tabIndex={index === focusedIndex ? 0 : -1}
                                onClick={() => onSelect(token, "held")}
                                onMouseEnter={() => setFocusedIndex(index)}
                                onKeyDown={(event) => {
                                  if (event.key !== "Enter" && event.key !== " ") return;
                                  event.preventDefault();
                                  onSelect(token, "held");
                                }}
                              >
                                <TokenIcon
                                  symbol={token.symbol}
                                  className="token-search-row-icon"
                                />
                                <div className="token-search-row-info">
                                  <span className="token-search-row-title">
                                    <span className="token-search-row-symbol">{token.symbol}</span>
                                    <TokenAddress token={token} />
                                  </span>
                                  <span className="token-search-row-chain">
                                    <img
                                      src={CHAIN_ICONS[token.chainId]}
                                      alt=""
                                      className="token-search-row-chain-icon"
                                    />
                                    <span className="token-search-row-chain-name">
                                      {SHORT_NAMES[token.chainId]}
                                    </span>
                                  </span>
                                </div>
                                <span className="token-search-row-holding">
                                  <span className="token-search-row-amount">
                                    {formatHolding(amount)}
                                  </span>
                                  {usd !== null && (
                                    <span className="token-search-row-usd">
                                      {formatHoldingUsd(usd)}
                                    </span>
                                  )}
                                </span>
                              </button>
                              {heldMenu && (
                                <InfoMenu
                                  label={heldMenu.label}
                                  items={heldMenu.items}
                                  tabIndex={index === focusedIndex ? 0 : -1}
                                  className="token-search-row-menu"
                                />
                              )}
                            </div>
                            {offerMax && (
                              <button
                                type="button"
                                className="balance-max token-search-held-max"
                                tabIndex={index === focusedIndex ? 0 : -1}
                                onClick={() => onSelect(token, "max")}
                                aria-label={`Use max balance: ${amountLabel}`}
                              >
                                Max
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
                {favorites.length > 0 && (
                  <div className="token-search-favorites">
                    {favorites.map((token) => {
                      const selected =
                        selectedToken?.address === token.address &&
                        selectedToken.chainId === token.chainId;
                      return (
                        <button
                          key={`favorite-${tokenKey(token)}`}
                          type="button"
                          className={`token-search-favorite${selected ? " selected" : ""}`}
                          aria-current={selected ? "true" : undefined}
                          aria-label={`${token.symbol} ${EXTENDED_CHAIN_NAMES[token.chainId]}`}
                          onClick={() => onSelect(token)}
                        >
                          <span className="token-search-favorite-icon">
                            <TokenIcon
                              symbol={token.symbol}
                              className="token-search-favorite-logo"
                            />
                            <img
                              src={CHAIN_ICONS[token.chainId]}
                              alt=""
                              className="token-search-favorite-chain"
                            />
                          </span>
                          {token.symbol}
                        </button>
                      );
                    })}
                  </div>
                )}
                {inlineLabels && (
                  <div className="token-search-section-label token-search-section-label--inline">
                    {tokenSearch ? "Results" : "All tokens"}
                  </div>
                )}
                {tokens.length === 0 ? (
                  <div className="token-search-empty">No tokens found</div>
                ) : (
                  tokens.map(({ token, availability }, listIndex) => {
                    const index = held.length + listIndex;
                    const holding = wallet ? heldToken(token, wallet) : null;
                    const selected =
                      selectedToken?.address === token.address &&
                      selectedToken.chainId === token.chainId;
                    const selectable = isSelectable(availability);
                    const badge = pairBadgeLabel(availability);
                    const hint = pairAvailabilityHint(availability, token.symbol);
                    const menu = tokenMenu(token);
                    return (
                      <div
                        key={tokenKey(token)}
                        className={`token-search-item${menu ? " token-search-item--menu" : ""}`}
                      >
                        <button
                          type="button"
                          className={`token-search-row${selected ? " selected" : ""}${
                            index === focusedIndex && selectable ? " focused" : ""
                          }${
                            availability.state === "trust_locked"
                              ? " token-search-row--locked"
                              : availability.state === "unsupported"
                                ? " token-search-row--unsupported"
                                : ""
                          }`}
                          tabIndex={index === focusedIndex ? 0 : -1}
                          onClick={() => selectable && onSelect(token)}
                          onMouseEnter={() => selectable && setFocusedIndex(index)}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            if (selectable) onSelect(token);
                          }}
                          aria-disabled={!selectable}
                          title={hint ?? undefined}
                        >
                          <TokenIcon symbol={token.symbol} className="token-search-row-icon" />
                          <div className="token-search-row-info">
                            <span className="token-search-row-title">
                              <span className="token-search-row-symbol">{token.symbol}</span>
                              <TokenAddress token={token} />
                            </span>
                            <span
                              className={`token-search-row-name${availability.state === "unsupported" && availability.reason !== undefined ? " token-search-row-name--reason" : ""}`}
                            >
                              {hint ?? token.name}
                            </span>
                          </div>
                          {holding && (
                            <span className="token-search-row-holding">
                              <span className="token-search-row-amount">
                                {formatHolding(holding.amount)}
                              </span>
                            </span>
                          )}
                          {badge && (
                            <span
                              className={`token-search-row-badge token-search-row-badge--${availability.state === "trust_locked" ? "locked" : "unsupported"}`}
                            >
                              <span aria-hidden="true">
                                {availability.state === "trust_locked"
                                  ? PAIR_GLYPH.locked
                                  : PAIR_GLYPH.unsupported}
                              </span>{" "}
                              {badge}
                            </span>
                          )}
                          {availability.state === "available" && (
                            <span className="token-search-row-glyph" aria-hidden="true">
                              {PAIR_GLYPH.available}
                            </span>
                          )}
                          {showAllChains && (
                            <div className="token-search-row-chain">
                              <img
                                src={CHAIN_ICONS[token.chainId]}
                                alt=""
                                className="token-search-row-chain-icon"
                              />
                              <span className="token-search-row-chain-name">
                                {SHORT_NAMES[token.chainId]}
                              </span>
                            </div>
                          )}
                        </button>
                        {menu && (
                          <InfoMenu
                            label={menu.label}
                            items={menu.items}
                            tabIndex={index === focusedIndex ? 0 : -1}
                            className="token-search-row-menu"
                          />
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    portalRoot,
  );
}
