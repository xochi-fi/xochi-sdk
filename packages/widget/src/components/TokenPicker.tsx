/**
 * TokenPicker: Candidate D's token and network picker (`look: "candidate-d"`,
 * staging only; `look.ts`), drawn after Jan's artboard v2.1. TokenSelector
 * renders it in place of TokenSearchModal only in that look, with the same
 * props and the same data, so classic is unchanged.
 *
 * A focus-trapped sub-page over the widget, in two steps:
 *   - Token: one search field over symbol, name or a pasted contract
 *     address, with Close beside it; a row of network chips (All, the default,
 *     then each network's mark, then More for the rest) that narrows the
 *     list; and one row per symbol with the badges of the networks it is on
 *     and the wallet's balance over its value. Only the list scrolls. A symbol
 *     on one network shows its address there and is picked at once; on several,
 *     the next step asks which.
 *   - Network (Back, the chosen token and "Name or chain ID" on one line): one row
 *     per network the chosen symbol is on, with its address, balance and value
 *     there. Opened directly to change only the network (a fixed token).
 *     zk.money is no network: Shielded's segment chooses it (item 545).
 * A value is in the display currency at live prices only: "--" without one.
 * Rows are a WAI-ARIA grid of two cells, the row to pick and, by a written
 * address, the button that copies it whole. A refused clipboard puts the whole
 * address in the row itself, selected, and moves nothing. Up, Down, Home and End move by
 * row, Left and Right between the cells (Tab reaches the active row's copy
 * too), Enter or Space acts, and ArrowDown in the search goes to the active
 * row. Back (or Escape) leaves the network step for the token step, or closes;
 * closing returns focus to the opener (TokenSelector).
 *
 * Only what the capabilities serve is listed (`chainIds`, `tokensByChain`, D3).
 * A row the current pair cannot take stays, with its reason, and cannot be
 * picked; on the receive side the send token's own deployment says "Transfer
 * possible" and opens Transfer instead (D5), since a swap to itself is no
 * route.
 */

import {
  useEffect,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { CHAIN_ICONS } from "../assets/chains/index.js";
import { TIMEOUTS } from "../config.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { useFocusKeeper } from "../hooks/useFocusKeeper.js";
import { usePreferences } from "../hooks/usePreferences.js";
import { formatHolding } from "../lib/balances.js";
import { formatValueIn } from "../lib/fiatDisplay.js";
import { byValue, heldToken, type PickerWallet } from "../lib/heldTokens.js";
import {
  isSelectable,
  pairAvailabilityHint,
  type PairAvailability,
} from "../lib/pairAvailability.js";
import { shortAddress, tokenContractAddress } from "../lib/tokenAddress.js";
import type { Token } from "../types/intent.js";
import { Chevron } from "./Chevron.js";
import { CheckIcon, CopyIcon, IconButton } from "./Icons.js";
import { TokenIcon } from "./TokenIcon.js";
import { type TokenSearchModalProps } from "./TokenSearchModal.js";
import {
  tokenLabel,
  CHAIN_SHORT_NAMES,
  EXTENDED_CHAIN_NAMES,
  isCantonDestinationChainId,
  type SelectableChainId,
} from "@xochi/client";
import { CANTON_RECEIVE_ROUTE } from "../constants.js";

export interface TokenPickerProps extends Omit<TokenSearchModalProps, "initialChainId"> {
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
        !tokenLabel(token.symbol).toLowerCase().includes(q) &&
        !token.name.toLowerCase().includes(q) &&
        !(q.length >= 3 && address.includes(q))
      )
        continue;
      const row = bySymbol.get(token.symbol) ?? {
        symbol: token.symbol,
        name: tokenLabel(token.name),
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
  const holding = ({ token, availability }: SymbolRow["deployments"][number]) =>
    isSelectable(availability) ? heldToken(token, wallet) : null;
  const ranked = rows.map((row) => {
    const held = row.deployments.flatMap((entry) => holding(entry) ?? []);
    const values = held.flatMap(({ usd }) => usd ?? []);
    return {
      row: {
        ...row,
        deployments: [
          ...row.deployments.filter(holding),
          ...row.deployments.filter((entry) => !holding(entry)),
        ],
      },
      held: held.length > 0,
      usd: values.length > 0 ? values.reduce((sum, usd) => sum + usd, 0) : null,
    };
  });
  return [...byValue(ranked.filter(({ held }) => held)), ...ranked.filter(({ held }) => !held)].map(
    ({ row }) => row,
  );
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

function CloseIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6 6 18" />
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

/** At most this many network badges on a token row; more read "+N". */
const MAX_BADGES = 3;
/** Network chips shown before "More", at every width (All and More beside them). */
const MAX_CHAIN_CHIPS = 4;

type NetworkRow =
  | {
      kind: "deployment";
      token: Token;
      availability: PairAvailability;
      transfer: boolean;
    }
  | { kind: "chain"; chainId: SelectableChainId; blocked: string | null };

/** What the wallet holds of a row's token, as shown and as read out. */
interface Holding {
  amount: string;
  value: string;
  spoken: string;
}

/**
 * One grid row: the cell that picks it and, by a written address, the cell that
 * copies it. The name says the row whole, so what it shows is hidden.
 */
/** A copy button, and how its last press went: `refused` counts, so each one selects anew. */
interface Copy {
  label: string;
  address: string;
  done: boolean;
  refused: number | null;
  onCopy: (button: HTMLButtonElement) => void;
}

/** The whole address selected, ready for the visitor to copy. */
const selectWhole = (code: HTMLElement | null): void => {
  if (code) window.getSelection()?.selectAllChildren(code);
};

function PickerRow({
  icon,
  title,
  name = null,
  line,
  holding,
  opens = false,
  copy,
  label,
  active,
  selected,
  disabled,
  onPick,
  onFocus,
}: {
  icon: ReactNode;
  title: string;
  /** Beside the title, when it is what was searched for. */
  name?: string | null;
  line: ReactNode;
  holding: Holding | null;
  /** Picking it asks for the network next. */
  opens?: boolean;
  copy: Copy | null;
  label: string;
  active: boolean;
  selected: boolean;
  disabled: boolean;
  onPick: () => void;
  onFocus: () => void;
}) {
  const tabIndex = active ? 0 : -1;
  return (
    <div role="row" className="cd-picker__item" onFocus={onFocus}>
      <button
        type="button"
        role="gridcell"
        className="cd-picker__row"
        aria-label={holding ? `${label}, ${holding.spoken}` : label}
        tabIndex={tabIndex}
        aria-selected={selected}
        aria-disabled={disabled || undefined}
        onClick={disabled ? undefined : onPick}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.currentTarget.click();
        }}
      >
        <span className="cd-picker__icon" aria-hidden="true">
          {icon}
        </span>
        <span className="cd-picker__text" aria-hidden="true">
          <span className="cd-picker__symbol">
            {title}
            {name !== null && <span className="cd-picker__muted">{name}</span>}
          </span>
          {line}
        </span>
        {holding && (
          <span className="cd-picker__holding" aria-hidden="true">
            <span className="cd-picker__amount">{holding.amount}</span>
            <span className="cd-picker__value">{holding.value}</span>
          </span>
        )}
        {opens && <Chevron className="cd-picker__chevron" />}
      </button>
      {copy && copy.refused !== null && (
        <code
          key={copy.refused}
          ref={selectWhole}
          role="gridcell"
          className="cd-picker__whole"
          // A press on the address keeps it, its selection and the focus.
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
        >
          {copy.address}
        </code>
      )}
      {copy && (
        <span role="gridcell" className="cd-picker__copy">
          <IconButton
            label={copy.label}
            title={copy.address}
            tabIndex={tabIndex}
            onClick={(event) => {
              // Safari focuses no pressed button; focus moving later would drop the selection.
              event.currentTarget.focus();
              copy.onCopy(event.currentTarget);
            }}
          >
            {copy.done ? <CheckIcon /> : <CopyIcon />}
          </IconButton>
        </span>
      )}
    </div>
  );
}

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
  classify,
  mode = "token",
  onChainSelect,
  chainBlockedReason,
  portalTarget,
  wallet,
  side,
  transfer,
  restrictChainId = null,
}: TokenPickerProps) {
  const { currency } = usePreferences().preferences;
  const chosenChainId = selectedToken?.chainId;
  const [symbol, setSymbol] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // The list's tab stop by its row's key, not its place: rows move as balances arrive.
  const [activeKey, setActiveKey] = useState<string | number | null>(null);
  // The token step's network filter: null is All (the default on every open).
  const [chainFilter, setChainFilter] = useState<SelectableChainId | null>(null);
  const [allChainsShown, setAllChainsShown] = useState(false);
  // How the last copy went; `count` remounts what it shows and says, so a second one is read out too.
  const [copied, setCopied] = useState<{ token: Token; ok: boolean; count: number } | null>(null);
  // A submitted write cannot be cancelled. Only its original, still focused
  // button may present the result, and only until another action supersedes it.
  const attempt = useRef<{ button: HTMLButtonElement; address: string } | null>(null);
  const dismissCopy = (): void => {
    attempt.current = null;
    setCopied(null);
  };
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
    setChainFilter(null);
    setAllChainsShown(false);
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

  useEffect(() => {
    if (!copied?.ok) return;
    const timer = setTimeout(() => setCopied(null), TIMEOUTS.clipboardFeedback);
    return () => clearTimeout(timer);
  }, [copied]);

  const visibleChains = useMemo(
    () =>
      restrictChainId !== null
        ? [restrictChainId]
        : chainFilter !== null && chainIds.includes(chainFilter)
          ? [chainFilter]
          : chainIds,
    [restrictChainId, chainFilter, chainIds],
  );
  const tokens = useMemo(
    () =>
      rankByHoldings(
        symbolRows(visibleChains, tokensByChain, classify, step === "token" ? query : ""),
        wallet,
      ),
    [visibleChains, tokensByChain, classify, query, step, wallet],
  );
  const networks = useMemo<NetworkRow[]>(() => {
    if (mode === "chain") {
      return cantonFirst(chainIds, side)
        .filter((chainId) => networkMatches(chainId, query))
        .map((chainId) => ({
          kind: "chain" as const,
          chainId,
          blocked: chainBlockedReason?.(chainId) ?? null,
        }));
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

  const keys: (string | number)[] =
    step === "token"
      ? tokens.map((row) => row.symbol)
      : networks.map((row) => (row.kind === "deployment" ? row.token.chainId : row.chainId));
  const count = keys.length;
  const isSelected = (token: Token): boolean =>
    selectedToken !== undefined && sameDeployment(token, selectedToken);
  // Until a listed row has had focus, the tab stop is the chosen row, else the first (APG grid).
  const selectedIndex =
    step === "token"
      ? tokens.findIndex((row) => row.deployments.some(({ token }) => isSelected(token)))
      : networks.findIndex((row) =>
          row.kind === "deployment" ? isSelected(row.token) : chosenChainId === row.chainId,
        );
  const activeIndex = activeKey === null ? -1 : keys.indexOf(activeKey);
  const active = activeIndex === -1 ? Math.max(0, selectedIndex) : activeIndex;
  useEffect(() => {
    setActiveKey(null);
  }, [open, step, query]);
  useLayoutEffect(dismissCopy, [
    open,
    mode,
    side,
    symbol,
    query,
    chainFilter,
    restrictChainId,
    chosenChainId,
    selectedToken?.address,
    selectedToken?.symbol,
  ]);
  useLayoutEffect(() => {
    const current = attempt.current;
    if (current && (!current.button.isConnected || current.button.title !== current.address))
      dismissCopy();
  });
  // A late balance can move the active row without resizing the list.
  useLayoutEffect(() => {
    const list = listRef.current;
    const focused = list?.ownerDocument.activeElement;
    if (list && focused && list.contains(focused)) revealOption(list, focused);
  }, [activeIndex]);
  // Focus stays in the picker (focus outside, or on the body, comes back).
  useFocusKeeper(open, trapRef, searchRef);

  if (!open) return null;

  /** What the wallet holds of `tokens` (one symbol) together; null when nothing. */
  const holdingOf = (...tokens: Token[]): Holding | null => {
    const held = tokens.flatMap((token) => (wallet && heldToken(token, wallet)) ?? []);
    if (!wallet || held.length === 0) return null;
    const amount = formatHolding(held.reduce((sum, entry) => sum + entry.amount, 0));
    // One symbol has one price: every network's balance is valued, or none is.
    const usd = held.reduce((sum, entry) => sum + (entry.usd ?? 0), 0);
    const value = formatValueIn(usd, currency, wallet.livePrices);
    return {
      amount,
      value,
      spoken: `balance ${amount} ${tokenLabel(held[0]!.token.symbol)}, ${value}`,
    };
  };
  const copyOf = (token: Token, address: string): Copy => {
    const last = copied !== null && sameDeployment(copied.token, token) ? copied : null;
    return {
      address,
      label: `Copy address, ${tokenLabel(token.symbol)} ${chainName(token.chainId)}`,
      done: last?.ok === true,
      refused: last?.ok === false ? last.count : null,
      onCopy: async (button) => {
        const current = { button, address };
        attempt.current = current;
        setCopied(null);
        let ok = true;
        try {
          await navigator.clipboard.writeText(address);
        } catch {
          ok = false;
        }
        if (attempt.current !== current || button.ownerDocument.activeElement !== button) return;
        setCopied((before) => ({ token, ok, count: (before?.count ?? 0) + 1 }));
      },
    };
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
      onSelect(row.deployments[0]!.token);
      return;
    }
    setSymbol(row.symbol);
    setQuery("");
  };

  const pickNetwork = (row: NetworkRow): void => {
    if (row.kind === "chain") {
      if (row.blocked === null) onChainSelect?.({ kind: "chain", chainId: row.chainId });
      return;
    }
    if (row.transfer && transfer) {
      transfer.onTransfer();
      return;
    }
    if (isSelectable(row.availability)) onSelect(row.token);
  };

  /** Every row's buttons: the row itself, then its copy. */
  const grid = (): HTMLButtonElement[][] =>
    Array.from(listRef.current?.querySelectorAll('[role="row"]') ?? [], (row) =>
      Array.from(row.querySelectorAll("button")),
    );
  const moveTo = (index: number, column = 0): void => {
    const cells = grid()[Math.max(0, Math.min(index, count - 1))] ?? [];
    const cell = cells[Math.max(0, Math.min(column, cells.length - 1))];
    const list = listRef.current;
    if (!cell || !list) return;
    cell.focus({ preventScroll: true });
    revealOption(list, cell);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const column = grid()[active]?.indexOf(event.target as HTMLButtonElement) ?? 0;
    const keys: Record<string, [row: number, column: number]> = {
      ArrowDown: [active + 1, column],
      ArrowUp: [active - 1, column],
      ArrowRight: [active, column + 1],
      ArrowLeft: [active, column - 1],
      Home: [0, 0],
      End: [count - 1, 0],
    };
    const to = keys[event.key];
    // Alt or Command with an arrow is the browser's Back and Forward.
    if (!to || event.altKey || event.metaKey) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && active === 0) searchRef.current?.focus();
    else moveTo(...to);
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown" && count > 0) {
      event.preventDefault();
      moveTo(active);
    }
  };

  const onDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (/^(Arrow|Home|End|Tab)/.test(event.key)) dismissCopy();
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

  const cell = (index: number) => ({
    active: index === active,
    onFocus: () => setActiveKey(keys[index] ?? null),
  });

  return createPortal(
    <div
      ref={trapRef}
      className="cd-picker"
      role="dialog"
      aria-modal="true"
      aria-label={`${title}, ${side}`}
      onKeyDown={onDialogKeyDown}
      onPointerDown={dismissCopy}
      onBlur={dismissCopy}
    >
      <div className="cd-picker__panel">
        <div className="cd-picker__searchline">
          {step === "network" && (
            <button type="button" className="cd-picker__back" onClick={back} aria-label={backLabel}>
              <BackIcon />
            </button>
          )}
          {step === "network" && mode === "token" && chosen && (
            <p className="cd-picker__chosen">
              <TokenIcon symbol={chosen.symbol} className="cd-picker__logo" />
              <span className="sr-only">Selected token: </span>
              <span>{tokenLabel(chosen.symbol)}</span>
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
              placeholder={step === "token" ? "Search or paste address" : "Name or chain ID"}
              aria-label={searchLabel}
              aria-controls={listId}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          {step === "token" && (
            <button type="button" className="cd-picker__close" onClick={back} aria-label="Close">
              <CloseIcon />
            </button>
          )}
        </div>

        {/* The token step's networks: All, then each network's mark, then More. */}
        {step === "token" && restrictChainId === null && chainIds.length > 1 && (
          <div
            className="cd-picker__chains"
            role="group"
            aria-label="Network"
            data-all={allChainsShown ? "" : undefined}
          >
            <button
              type="button"
              className="cd-picker__chain cd-picker__chain--all"
              aria-pressed={chainFilter === null}
              onClick={() => setChainFilter(null)}
            >
              All
            </button>
            {(allChainsShown ? chainIds : chainIds.slice(0, MAX_CHAIN_CHIPS)).map((chainId) => (
              <button
                key={chainId}
                type="button"
                className="cd-picker__chain"
                aria-pressed={chainFilter === chainId}
                aria-label={chainName(chainId)}
                data-tip={chainName(chainId)}
                onClick={() => setChainFilter(chainFilter === chainId ? null : chainId)}
              >
                <img src={CHAIN_ICONS[chainId]} alt="" className="cd-picker__chain-mark" />
              </button>
            ))}
            {chainIds.length > MAX_CHAIN_CHIPS && (
              <button
                type="button"
                className="cd-picker__chain cd-picker__chain--more"
                aria-expanded={allChainsShown}
                onClick={() => setAllChainsShown((shown) => !shown)}
              >
                {allChainsShown ? "Less" : "More"}
              </button>
            )}
          </div>
        )}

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

        <span className="sr-only" aria-live="polite">
          {copied && (
            <span key={copied.count}>
              {copied.ok ? "Copied" : "Copy failed. The full value is shown and selected."}
            </span>
          )}
        </span>
        <div
          ref={listRef}
          id={listId}
          className="cd-picker__list"
          role="grid"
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
              const reason =
                pickable || transferRow
                  ? null
                  : pairAvailabilityHint(row.deployments[0]!.availability);
              // Found by its name alone: the name is on the row to say why.
              const typed = query.trim().toLowerCase();
              const named =
                typed !== "" &&
                !row.symbol.toLowerCase().includes(typed) &&
                !tokenLabel(row.symbol).toLowerCase().includes(typed) &&
                row.name.toLowerCase().includes(typed);
              const only = row.deployments.length === 1 ? row.deployments[0]!.token : null;
              const address = only && reason === null ? tokenContractAddress(only) : null;
              return (
                <PickerRow
                  key={row.symbol}
                  {...cell(index)}
                  icon={<TokenIcon symbol={row.symbol} className="cd-picker__logo" />}
                  title={tokenLabel(row.symbol)}
                  name={named ? row.name : null}
                  line={
                    reason !== null ? (
                      <span className="cd-picker__muted">{reason}</span>
                    ) : (
                      <span className="cd-picker__badges">
                        {chains.slice(0, MAX_BADGES).map((chainId) => (
                          <img key={chainId} src={CHAIN_ICONS[chainId]} alt="" />
                        ))}
                        {chains.length > MAX_BADGES && (
                          <span className="cd-picker__more">+{chains.length - MAX_BADGES}</span>
                        )}
                        {address !== null && (
                          <span className="cd-picker__muted">{shortAddress(address)}</span>
                        )}
                      </span>
                    )
                  }
                  holding={holdingOf(...row.deployments.map(({ token }) => token))}
                  opens={only === null && reason === null}
                  copy={only && address !== null ? copyOf(only, address) : null}
                  label={`${tokenLabel(row.symbol)}, ${reason ?? row.name}, on ${chains.map(chainName).join(", ")}`}
                  selected={selected}
                  disabled={reason !== null}
                  onPick={() => pickSymbol(row)}
                />
              );
            })}

          {step === "network" &&
            networks.map((row, index) => {
              const token = row.kind === "deployment" ? row.token : null;
              const chainId = row.kind === "deployment" ? row.token.chainId : row.chainId;
              const transferRow = row.kind === "deployment" && row.transfer;
              const reason =
                row.kind === "chain"
                  ? row.blocked
                  : row.transfer || isSelectable(row.availability)
                    ? null
                    : pairAvailabilityHint(row.availability);
              // Another line in the address's place takes its copy button too.
              const address =
                token && reason === null && !transferRow ? tokenContractAddress(token) : null;
              return (
                <PickerRow
                  key={chainId}
                  {...cell(index)}
                  icon={<img src={CHAIN_ICONS[chainId]} alt="" className="cd-picker__logo" />}
                  title={chainName(chainId)}
                  line={
                    transferRow ? (
                      <span className="cd-picker__transfer">
                        <InfoIcon />
                        <span>Transfer possible</span>
                      </span>
                    ) : (
                      <span className="cd-picker__muted">
                        {reason ??
                          (address !== null ? shortAddress(address) : networkLine(chainId))}
                      </span>
                    )
                  }
                  holding={token && holdingOf(token)}
                  copy={token && address !== null ? copyOf(token, address) : null}
                  label={`${chainName(chainId)}, ${
                    transferRow
                      ? "Transfer possible: the same token and network as From, opens Transfer"
                      : (reason ?? networkLine(chainId))
                  }`}
                  selected={token ? isSelected(token) : chosenChainId === chainId}
                  disabled={reason !== null}
                  onPick={() => pickNetwork(row)}
                />
              );
            })}
        </div>
      </div>
    </div>,
    portalRoot,
  );
}
