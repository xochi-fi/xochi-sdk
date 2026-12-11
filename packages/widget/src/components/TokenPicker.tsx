/**
 * TokenPicker: Candidate D's token and network picker (`look: "candidate-d"`,
 * staging only; `look.ts`), drawn after Jan's artboard v2.1. TokenSelector
 * renders it in place of TokenSearchModal only in that look, with the same
 * props and the same data, so classic is unchanged.
 *
 * A focus-trapped sub-page over the widget, in two steps:
 *   - Token ("Select Token · From/To"): Popular chips, a search over symbol,
 *     name or contract address, and one row per symbol with the badges of the
 *     networks it is on and the wallet's balance. A symbol on one network is
 *     picked at once; on several, the next step asks which.
 *   - Network ("Select Network · From/To", search "Name or chain ID"): one row
 *     per network the chosen symbol is on, with its balance there. Opened
 *     directly to change only the network (a fixed token, or zk.money).
 * Rows are a WAI-ARIA listbox: arrows, Home and End move, Enter or Space
 * picks, and ArrowDown in the search goes to the first row. Back (or Escape)
 * leaves the network step for the token step, or closes; closing returns
 * focus to the opener (TokenSelector).
 *
 * Only what the capabilities serve is listed (`chainIds`, `tokensByChain`, D3).
 * A row the current pair cannot take stays, with its reason, and cannot be
 * picked; on the receive side the send token's own deployment says "Transfer
 * possible" and opens Transfer instead (D5), since a swap to itself is no
 * route.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AZTEC_ICON, CHAIN_ICONS } from "../assets/chains/index.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { useFocusKeeper } from "../hooks/useFocusKeeper.js";
import { formatHolding } from "../lib/balances.js";
import { heldToken, type PickerWallet } from "../lib/heldTokens.js";
import {
  isSelectable,
  pairAvailabilityHint,
  type PairAvailability,
} from "../lib/pairAvailability.js";
import { shortAddress, tokenContractAddress } from "../lib/tokenAddress.js";
import type { Token } from "../types/intent.js";
import { TokenIcon } from "./TokenIcon.js";
import {
  favoriteTokens,
  type ChainSelection,
  type TokenSearchModalProps,
} from "./TokenSearchModal.js";
import {
  CHAIN_SHORT_NAMES,
  EXTENDED_CHAIN_NAMES,
  isCantonDestinationChainId,
  type SelectableChainId,
} from "@xochi/client";
import { CANTON_RECEIVE_ROUTE } from "../constants.js";

export interface TokenPickerProps extends TokenSearchModalProps {
  /** Which leg: the title's "From" or "To". */
  side: "From" | "To";
  /**
   * Receive side only: the send token and Transfer. Its own deployment, which
   * no route swaps to, offers Transfer instead (D5).
   */
  transfer?: { token: Token; onTransfer: () => void };
  /** Token step limited to one network (Stealth destination browsing). */
  restrictChainId?: SelectableChainId | null;
}

/** One symbol across the networks that list it, pickable deployments first. */
export interface SymbolRow {
  symbol: string;
  name: string;
  deployments: { token: Token; availability: PairAvailability }[];
}

const sameDeployment = (a: Token, b: Token): boolean =>
  a.chainId === b.chainId && a.address.toLowerCase() === b.address.toLowerCase();

/**
 * The token step's rows: one per symbol over `chainIds` order, a symbol with
 * a pickable deployment before one without, `query` matched against symbol,
 * name or contract address.
 */
export function symbolRows(
  chainIds: readonly SelectableChainId[],
  tokensByChain: ReadonlyMap<SelectableChainId, readonly Token[]>,
  classify: (token: Token) => PairAvailability,
  query: string,
): SymbolRow[] {
  const q = query.trim().toLowerCase();
  const bySymbol = new Map<string, SymbolRow>();
  for (const chainId of chainIds) {
    for (const token of tokensByChain.get(chainId) ?? []) {
      const address = tokenContractAddress(token)?.toLowerCase() ?? "";
      if (
        q !== "" &&
        !token.symbol.toLowerCase().includes(q) &&
        !token.name.toLowerCase().includes(q) &&
        !(q.length >= 3 && address.includes(q))
      )
        continue;
      const row = bySymbol.get(token.symbol) ?? {
        symbol: token.symbol,
        name: token.name,
        deployments: [],
      };
      row.deployments.push({ token, availability: classify(token) });
      bySymbol.set(token.symbol, row);
    }
  }
  const rows = [...bySymbol.values()].map((row) => ({
    ...row,
    deployments: [
      ...row.deployments.filter(({ availability }) => isSelectable(availability)),
      ...row.deployments.filter(({ availability }) => !isSelectable(availability)),
    ],
  }));
  const pickable = (row: SymbolRow): boolean =>
    row.deployments.some(({ availability }) => isSelectable(availability));
  return [...rows.filter(pickable), ...rows.filter((row) => !pickable(row))];
}

/** A network matches "Name or chain ID": its name, short name or id. */
export function networkMatches(chainId: number, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const name = `${EXTENDED_CHAIN_NAMES[chainId as SelectableChainId] ?? ""} ${
    (CHAIN_SHORT_NAMES as Readonly<Record<number, string | undefined>>)[chainId] ?? ""
  }`.toLowerCase();
  return name.includes(q) || String(chainId) === q || String(chainId).startsWith(q);
}

/**
 * Classic's heldFirst for symbol rows: among the rows that can be picked,
 * those the wallet holds (on a network that can be picked) come first, most
 * valuable first (unpriced after priced), and inside every row the held
 * deployments lead. Rows that can't be picked keep their place at the end.
 */
export function rankByHoldings(
  rows: readonly SymbolRow[],
  wallet: PickerWallet | undefined,
): SymbolRow[] {
  if (!wallet) return [...rows];
  const value = (row: SymbolRow): { held: boolean; usd: number | null } => {
    let held = false;
    let usd: number | null = null;
    for (const { token, availability } of row.deployments) {
      if (!isSelectable(availability)) continue;
      const entry = heldToken(token, wallet);
      if (!entry) continue;
      held = true;
      if (entry.usd !== null) usd = (usd ?? 0) + entry.usd;
    }
    return { held, usd };
  };
  const ranked = rows.map((row) => ({
    row: {
      ...row,
      deployments: [
        ...row.deployments.filter(
          ({ token, availability }) => isSelectable(availability) && heldToken(token, wallet),
        ),
        ...row.deployments.filter(
          ({ token, availability }) => !(isSelectable(availability) && heldToken(token, wallet)),
        ),
      ],
    },
    ...value(row),
    pickable: row.deployments.some(({ availability }) => isSelectable(availability)),
  }));
  const held = ranked
    .filter((entry) => entry.pickable && entry.held)
    .sort((a, b) => {
      if (a.usd !== null && b.usd !== null) return b.usd - a.usd;
      if (a.usd !== null) return -1;
      if (b.usd !== null) return 1;
      return 0;
    });
  return [
    ...held,
    ...ranked.filter((entry) => entry.pickable && !entry.held),
    ...ranked.filter((entry) => !entry.pickable),
  ].map((entry) => entry.row);
}

/** On the receive side, Canton (receive only) first, as the classic list. */
const cantonFirst = (
  chainIds: readonly SelectableChainId[],
  side: "From" | "To",
): SelectableChainId[] =>
  side === "To"
    ? [
        ...chainIds.filter(isCantonDestinationChainId),
        ...chainIds.filter((chainId) => !isCantonDestinationChainId(chainId)),
      ]
    : [...chainIds];

/** A network row's second line when nothing else needs saying. */
const networkLine = (chainId: number): string =>
  isCantonDestinationChainId(chainId as SelectableChainId)
    ? CANTON_RECEIVE_ROUTE
    : `Chain ID ${chainId}`;

const chainName = (chainId: number): string =>
  EXTENDED_CHAIN_NAMES[chainId as SelectableChainId] ?? `Chain ${chainId}`;

function BackIcon() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M7.5 3 4.5 6l3 3" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    >
      <circle cx="6" cy="6" r="4.9" />
      <path d="M6 5.4v3" />
      <circle cx="6" cy="3.6" r="0.35" fill="currentColor" />
    </svg>
  );
}

function CoinsIcon() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <ellipse cx="6" cy="3.4" rx="4" ry="1.6" />
      <path d="M2 3.4v5.2c0 .9 1.8 1.6 4 1.6s4-.7 4-1.6V3.4" />
      <path d="M2 6c0 .9 1.8 1.6 4 1.6s4-.7 4-1.6" />
    </svg>
  );
}

/** At most this many network badges on a token row; more read "+N". */
const MAX_BADGES = 3;
/** Popular shows at most this many chips, at every width. */
const MAX_POPULAR = 4;
/**
 * Symbols picked in this page's lifetime, newest first, a Popular tie-break.
 * Keyed by symbol because Popular ranks symbols: USDC picked on Base lifts
 * USDC on every network. Memory only: a privacy product does not write the
 * user's token history to storage.
 */
let recentPickerSymbols: readonly string[] = [];

type NetworkRow =
  | {
      kind: "deployment";
      token: Token;
      availability: PairAvailability;
      transfer: boolean;
    }
  | { kind: "chain"; chainId: SelectableChainId; blocked: string | null }
  | { kind: "zk.money" };

function revealOption(list: HTMLElement, option: Element): void {
  const { top, bottom } = option.getBoundingClientRect();
  const bounds = list.getBoundingClientRect();
  if (top < bounds.top) list.scrollTop += top - bounds.top;
  else if (bottom > bounds.bottom) list.scrollTop += bottom - bounds.bottom;
}

export function TokenPicker({
  open,
  onClose,
  onSelect,
  selectedToken,
  chainIds,
  tokensByChain,
  initialChainId,
  classify,
  mode = "token",
  onChainSelect,
  chainBlockedReason,
  zkMoney,
  portalTarget,
  wallet,
  side,
  transfer,
  restrictChainId = null,
}: TokenPickerProps) {
  // The chosen network in the network step: the chosen token's, else the
  // network the opener names (Transfer's Pay from has no token to pass).
  const chosenChainId = selectedToken?.chainId ?? initialChainId;
  const [symbol, setSymbol] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [recentSymbols, setRecentSymbols] = useState<readonly string[]>(() => recentPickerSymbols);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const step: "token" | "network" = mode === "chain" || symbol !== null ? "network" : "token";

  // A fresh picker on every open, the search focused (after the trap's own
  // first focus, so it wins).
  useEffect(() => {
    if (!open) return;
    setSymbol(null);
    setQuery("");
    setActive(0);
  }, [open, mode]);
  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open, step]);
  useEffect(() => {
    const list = listRef.current;
    if (!open || !list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const option = list.ownerDocument.activeElement;
      if (option && list.contains(option)) revealOption(list, option);
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [open]);

  const visibleChains = useMemo(
    () => (restrictChainId !== null ? [restrictChainId] : chainIds),
    [restrictChainId, chainIds],
  );
  const tokens = useMemo(
    () =>
      rankByHoldings(
        symbolRows(visibleChains, tokensByChain, classify, step === "token" ? query : ""),
        wallet,
      ),
    [visibleChains, tokensByChain, classify, query, step, wallet],
  );
  const favorites = useMemo(() => {
    const candidates = favoriteTokens(
      visibleChains.flatMap((chainId) =>
        (tokensByChain.get(chainId) ?? []).map((token) => ({
          token,
          availability: classify(token),
        })),
      ),
      (selectedToken?.chainId as SelectableChainId | undefined) ?? null,
    );
    const heldValue = (token: Token): { held: boolean; usd: number } => {
      const deployments = visibleChains.flatMap((chainId) => tokensByChain.get(chainId) ?? []);
      const entries = deployments
        .filter((candidate) => candidate.symbol === token.symbol)
        .map((candidate) => (wallet ? heldToken(candidate, wallet) : null))
        .filter((entry) => entry !== null);
      return {
        held: entries.length > 0,
        usd: entries.reduce((sum, entry) => sum + (entry.usd ?? 0), 0),
      };
    };
    return candidates
      .map((token, fallback) => {
        const held = heldValue(token);
        const recent = recentSymbols.indexOf(token.symbol);
        const route = selectedToken?.symbol === token.symbol ? 1 : 0;
        return { token, fallback, ...held, recent, route };
      })
      .sort(
        (a, b) =>
          Number(b.held) - Number(a.held) ||
          b.usd - a.usd ||
          (a.recent < 0 ? Number.MAX_SAFE_INTEGER : a.recent) -
            (b.recent < 0 ? Number.MAX_SAFE_INTEGER : b.recent) ||
          b.route - a.route ||
          a.fallback - b.fallback,
      )
      .slice(0, MAX_POPULAR)
      .map(({ token }) => token);
  }, [visibleChains, tokensByChain, classify, selectedToken, wallet, recentSymbols]);

  const networks = useMemo<NetworkRow[]>(() => {
    if (mode === "chain") {
      return [
        ...(zkMoney && "zk.money".includes(query.trim().toLowerCase())
          ? [{ kind: "zk.money" as const }]
          : []),
        ...cantonFirst(chainIds, side)
          .filter((chainId) => networkMatches(chainId, query))
          .map((chainId) => ({
            kind: "chain" as const,
            chainId,
            blocked: chainBlockedReason?.(chainId) ?? null,
          })),
      ];
    }
    const row = rankByHoldings(symbolRows(visibleChains, tokensByChain, classify, ""), wallet).find(
      (candidate) => candidate.symbol === symbol,
    );
    const deployments = row?.deployments ?? [];
    const order = cantonFirst(
      deployments.map(({ token }) => token.chainId as SelectableChainId),
      side,
    );
    return [...deployments]
      .sort(
        (a, b) =>
          order.indexOf(a.token.chainId as SelectableChainId) -
          order.indexOf(b.token.chainId as SelectableChainId),
      )
      .filter(({ token }) => networkMatches(token.chainId, query))
      .map(({ token, availability }) => ({
        kind: "deployment" as const,
        token,
        availability,
        transfer: transfer !== undefined && sameDeployment(token, transfer.token),
      }));
  }, [
    mode,
    zkMoney,
    chainIds,
    visibleChains,
    query,
    chainBlockedReason,
    symbol,
    tokensByChain,
    classify,
    transfer,
    wallet,
    side,
  ]);

  const count = step === "token" ? tokens.length : networks.length;
  // The list's tab stop: the chosen option, else the first (APG listbox).
  const selectedIndex =
    step === "token"
      ? tokens.findIndex((row) =>
          row.deployments.some(
            ({ token }) => selectedToken && sameDeployment(token, selectedToken),
          ),
        )
      : networks.findIndex((row) =>
          row.kind === "deployment"
            ? selectedToken !== undefined && sameDeployment(row.token, selectedToken)
            : row.kind === "chain"
              ? chosenChainId === row.chainId && zkMoney?.selected !== true
              : zkMoney?.selected === true,
        );
  useEffect(() => {
    setActive(Math.max(0, selectedIndex));
    // Only when the list itself changes: moving the tab stop is the keys' job.
  }, [open, step, query]);

  // Focus stays in the picker (focus outside, or on the body, comes back).
  useFocusKeeper(open, trapRef, searchRef);

  if (!open) return null;

  const balanceOf = (token: Token): string | null => {
    if (!wallet) return null;
    const held = heldToken(token, wallet);
    return held ? `${formatHolding(held.amount)} ${token.symbol}` : null;
  };
  const isSelected = (token: Token): boolean =>
    selectedToken !== undefined && sameDeployment(token, selectedToken);
  const selectToken = (token: Token): void => {
    recentPickerSymbols = [
      token.symbol,
      ...recentPickerSymbols.filter((symbol) => symbol !== token.symbol),
    ].slice(0, 12);
    setRecentSymbols(recentPickerSymbols);
    onSelect(token);
  };

  /** The send token's own deployment is listed here: Transfer, not a swap. */
  const transferOffered = (row: SymbolRow): boolean =>
    transfer !== undefined &&
    row.deployments.some(({ token }) => sameDeployment(token, transfer.token));
  const heldLoading =
    wallet !== undefined &&
    wallet.isLoading &&
    !tokens.some((row) => row.deployments.some(({ token }) => heldToken(token, wallet)));
  const heldFailed = wallet !== undefined && !wallet.isLoading && wallet.isError;

  const back = (): void => {
    if (mode === "token" && symbol !== null) {
      setSymbol(null);
      setQuery("");
      return;
    }
    onClose();
  };

  const pickSymbol = (row: SymbolRow): void => {
    const pickable = row.deployments.filter(({ availability }) => isSelectable(availability));
    const fromSide = transferOffered(row);
    // One network and nothing else to say there: pick it now.
    if (row.deployments.length === 1 && pickable.length === 1 && !fromSide) {
      selectToken(row.deployments[0]!.token);
      return;
    }
    setSymbol(row.symbol);
    setQuery("");
  };

  const pickNetwork = (row: NetworkRow): void => {
    if (row.kind === "zk.money") {
      onChainSelect?.({ kind: "zk.money" } satisfies ChainSelection);
      return;
    }
    if (row.kind === "chain") {
      if (row.blocked === null) onChainSelect?.({ kind: "chain", chainId: row.chainId });
      return;
    }
    if (row.transfer && transfer) {
      transfer.onTransfer();
      return;
    }
    if (isSelectable(row.availability)) selectToken(row.token);
  };

  const options = (): HTMLElement[] =>
    Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
  const moveTo = (index: number): void => {
    const next = Math.max(0, Math.min(index, count - 1));
    setActive(next);
    const option = options()[next];
    const list = listRef.current;
    if (!option || !list) return;
    option.focus({ preventScroll: true });
    revealOption(list, option);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const keys: Record<string, number> = {
      ArrowDown: active + 1,
      ArrowUp: active - 1,
      Home: 0,
      End: count - 1,
    };
    if (event.key in keys) {
      event.preventDefault();
      if (event.key === "ArrowUp" && active === 0) {
        searchRef.current?.focus();
        return;
      }
      moveTo(keys[event.key]!);
    }
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown" && count > 0) {
      event.preventDefault();
      moveTo(active);
    }
  };

  const onDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      back();
    }
  };

  const title = step === "token" ? "Select Token" : "Select Network";
  const backLabel = mode === "token" && symbol !== null ? "Back to tokens" : "Back";
  const searchLabel =
    step === "token"
      ? "Search tokens by symbol, name or address"
      : "Search networks by name or chain ID";
  const chosen =
    tokens.find((row) => row.symbol === symbol) ??
    symbolRows(visibleChains, tokensByChain, classify, "").find((row) => row.symbol === symbol);
  const portalRoot = portalTarget?.ownerDocument.body ?? document.body;

  const optionProps = (index: number, selected: boolean, disabled: boolean, label: string) => ({
    role: "option" as const,
    "aria-label": label,
    id: `${listId}-${index}`,
    tabIndex: index === active ? 0 : -1,
    "aria-selected": selected,
    "aria-disabled": disabled || undefined,
    onFocus: () => setActive(index),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      (event.currentTarget as HTMLElement).click();
    },
  });

  return createPortal(
    <div
      ref={trapRef}
      className="cd-picker"
      role="dialog"
      aria-modal="true"
      aria-label={`${title}, ${side}`}
      onKeyDown={onDialogKeyDown}
    >
      <div className="cd-picker__panel">
        <div className="cd-picker__head">
          <button type="button" className="cd-picker__back" onClick={back} aria-label={backLabel}>
            <BackIcon />
          </button>
          <h2 className="cd-picker__title" aria-hidden="true">
            {title} · <span className="cd-picker__side">{side}</span>
          </h2>
        </div>

        {step === "token" && query.trim() === "" && favorites.length > 0 && (
          <div className="cd-picker__popular" role="group" aria-label="Popular">
            {favorites.map((token) => (
              <button
                key={`${token.chainId}-${token.address}`}
                type="button"
                className="cd-picker__chip"
                aria-pressed={isSelected(token)}
                aria-label={`${token.symbol} on ${chainName(token.chainId)}`}
                onClick={() => selectToken(token)}
              >
                <span className="cd-picker__icon cd-picker__icon--small" aria-hidden="true">
                  <TokenIcon symbol={token.symbol} className="cd-picker__logo" />
                  <img src={CHAIN_ICONS[token.chainId]} alt="" className="cd-picker__badge" />
                </span>
                <span aria-hidden="true">{token.symbol}</span>
              </button>
            ))}
          </div>
        )}

        {step === "network" && mode === "token" && chosen && (
          <p className="cd-picker__chosen">
            <TokenIcon symbol={chosen.symbol} className="cd-picker__logo" />
            <span className="sr-only">Selected token: </span>
            <span>{chosen.symbol}</span>
            <span className="cd-picker__muted">{chosen.name}</span>
          </p>
        )}

        <label className="cd-picker__search">
          <span className="cd-picker__search-icon">
            <SearchIcon />
          </span>
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder={step === "token" ? "Symbol, name or address" : "Name or chain ID"}
            aria-label={searchLabel}
            aria-controls={listId}
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        {heldLoading && (
          <p className="cd-picker__note" role="status">
            Loading balances…
          </p>
        )}
        {heldFailed && (
          <p className="cd-picker__note" role="status">
            Balances unavailable.
          </p>
        )}
        {count === 0 && (
          <p className="cd-picker__empty" role="status">
            {step === "token" ? "No tokens found" : "No networks found"}
          </p>
        )}

        <div
          ref={listRef}
          id={listId}
          className="cd-picker__list"
          role="listbox"
          aria-label={step === "token" ? "Tokens" : "Networks"}
          onKeyDown={onListKeyDown}
        >
          {step === "token" &&
            tokens.map((row, index) => {
              const pickable = row.deployments.some(({ availability }) =>
                isSelectable(availability),
              );
              const transferRow = transferOffered(row);
              const selected = row.deployments.some(({ token }) => isSelected(token));
              // The chosen network's badge first, then the held ones (ranked).
              const chains = [
                ...row.deployments.filter(({ token }) => isSelected(token)),
                ...row.deployments.filter(({ token }) => !isSelected(token)),
              ].map(({ token }) => token.chainId);
              const held = row.deployments
                .map(({ token }) => (wallet ? heldToken(token, wallet) : null))
                .filter((entry) => entry !== null);
              const total = held.reduce((sum, entry) => sum + entry.amount, 0);
              const reason =
                pickable || transferRow
                  ? null
                  : pairAvailabilityHint(row.deployments[0]!.availability, row.symbol);
              return (
                <button
                  key={row.symbol}
                  type="button"
                  className="cd-picker__row"
                  onClick={() => (pickable || transferRow ? pickSymbol(row) : undefined)}
                  {...optionProps(
                    index,
                    selected,
                    !pickable && !transferRow,
                    [
                      row.symbol,
                      reason ?? row.name,
                      `on ${chains.map(chainName).join(", ")}`,
                      ...(held.length > 0 ? [`balance ${formatHolding(total)} ${row.symbol}`] : []),
                    ].join(", "),
                  )}
                >
                  <span className="cd-picker__icon" aria-hidden="true">
                    <TokenIcon symbol={row.symbol} className="cd-picker__logo" />
                  </span>
                  <span className="cd-picker__text">
                    <span className="cd-picker__symbol">{row.symbol}</span>
                    <span className="cd-picker__muted">{reason ?? row.name}</span>
                  </span>
                  <span className="cd-picker__end">
                    <span className="cd-picker__badges" aria-hidden="true">
                      {chains.slice(0, MAX_BADGES).map((chainId) => (
                        <img key={chainId} src={CHAIN_ICONS[chainId]} alt="" />
                      ))}
                      {chains.length > MAX_BADGES && (
                        <span className="cd-picker__more">+{chains.length - MAX_BADGES}</span>
                      )}
                    </span>
                    {held.length > 0 && (
                      <span className="cd-picker__balance">
                        <CoinsIcon />
                        <span>
                          <span className="cd-picker__balance-word">Balance </span>
                          {formatHolding(total)} {row.symbol}
                        </span>
                      </span>
                    )}
                  </span>
                </button>
              );
            })}

          {step === "network" &&
            networks.map((row, index) => {
              if (row.kind === "zk.money") {
                return (
                  <button
                    key="zk.money"
                    type="button"
                    className="cd-picker__row"
                    onClick={() => pickNetwork(row)}
                    {...optionProps(
                      index,
                      zkMoney?.selected === true,
                      false,
                      "zk.money, Shielded, on Aztec",
                    )}
                  >
                    <span className="cd-picker__icon" aria-hidden="true">
                      <img src={AZTEC_ICON} alt="" className="cd-picker__logo" />
                    </span>
                    <span className="cd-picker__text">
                      <span className="cd-picker__symbol">zk.money</span>
                      <span className="cd-picker__muted">Shielded, on Aztec</span>
                    </span>
                  </button>
                );
              }
              if (row.kind === "chain") {
                return (
                  <button
                    key={row.chainId}
                    type="button"
                    className="cd-picker__row"
                    onClick={() => pickNetwork(row)}
                    {...optionProps(
                      index,
                      chosenChainId === row.chainId && zkMoney?.selected !== true,
                      row.blocked !== null,
                      `${chainName(row.chainId)}, ${row.blocked ?? networkLine(row.chainId)}`,
                    )}
                  >
                    <span className="cd-picker__icon" aria-hidden="true">
                      <img src={CHAIN_ICONS[row.chainId]} alt="" className="cd-picker__logo" />
                    </span>
                    <span className="cd-picker__text">
                      <span className="cd-picker__symbol">{chainName(row.chainId)}</span>
                      <span className="cd-picker__muted">
                        {row.blocked ?? networkLine(row.chainId)}
                      </span>
                    </span>
                  </button>
                );
              }
              const pickable = isSelectable(row.availability);
              const balance = balanceOf(row.token);
              const address = tokenContractAddress(row.token);
              const reason = row.transfer
                ? null
                : pickable
                  ? null
                  : pairAvailabilityHint(row.availability, row.token.symbol);
              return (
                <button
                  key={`${row.token.chainId}-${row.token.address}`}
                  type="button"
                  className="cd-picker__row"
                  onClick={() => pickNetwork(row)}
                  {...optionProps(
                    index,
                    isSelected(row.token),
                    !pickable && !row.transfer,
                    [
                      chainName(row.token.chainId),
                      row.transfer
                        ? "Transfer possible: the same token and network as From, opens Transfer"
                        : (reason ?? networkLine(row.token.chainId)),
                      ...(balance !== null ? [`balance ${balance}`] : []),
                    ].join(", "),
                  )}
                >
                  <span className="cd-picker__icon" aria-hidden="true">
                    <img src={CHAIN_ICONS[row.token.chainId]} alt="" className="cd-picker__logo" />
                  </span>
                  <span className="cd-picker__text">
                    <span className="cd-picker__symbol">{chainName(row.token.chainId)}</span>
                    {row.transfer ? (
                      <span className="cd-picker__transfer">
                        <InfoIcon />
                        <span>Transfer possible</span>
                      </span>
                    ) : (
                      <span className="cd-picker__muted">
                        {reason ?? networkLine(row.token.chainId)}
                        {reason === null && address !== null && (
                          <span aria-hidden="true"> · {shortAddress(address)}</span>
                        )}
                      </span>
                    )}
                  </span>
                  {balance !== null && (
                    <span className="cd-picker__end">
                      <span className="cd-picker__balance">
                        <CoinsIcon />
                        <span>
                          <span className="cd-picker__balance-word">Balance </span>
                          {balance}
                        </span>
                      </span>
                    </span>
                  )}
                </button>
              );
            })}
        </div>
      </div>
    </div>,
    portalRoot,
  );
}
