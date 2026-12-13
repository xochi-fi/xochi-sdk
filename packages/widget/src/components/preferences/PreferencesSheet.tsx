/**
 * Preferences: country, language and currency, each opening a searchable
 * list (likely choices first, then A-Z, a check on the current one). Nothing
 * applies until Save.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  PREFERENCE_COUNTRIES,
  PREFERENCE_CURRENCIES,
  PREFERENCE_LOCALES,
  browserLocaleSettings,
  currencyForCountry,
  likelyFirst,
  suggestedCountries,
  suggestedCurrencies,
  suggestedLocales,
  type PreferenceCurrency,
  type PreferenceLocale,
  type Preferences,
} from "@xochi/widget-lib";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { CountryMark } from "./CountryMark.js";
import {
  countryName,
  currencyName,
  currencySymbol,
  localeLabel,
  localeRowLabel,
} from "./labels.js";

type View = "main" | "country" | "locale" | "currency";

/** Lists longer than this get an A-Z index (countries); shorter ones do not. */
const LETTERED_FROM = 30;

const TITLES: Record<Exclude<View, "main">, string> = {
  country: "Country",
  locale: "Language",
  currency: "Currency",
};

const PLACEHOLDERS: Record<Exclude<View, "main">, string> = {
  country: "Search country",
  locale: "Search language",
  currency: "Search currency",
};

/** Lowercase, accents removed: `Türkiye` matches `turkiye`. */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

interface Option<T extends string> {
  value: T;
  label: string;
  /** Extra text a search matches (the code, the English name). */
  keywords: string;
  icon?: ReactNode;
}

function CurrencyMark({ code }: { code: string }) {
  const symbol = currencySymbol(code);
  return (
    <span
      className={`prefs-currency-mark${symbol.length > 1 ? " prefs-currency-mark--long" : ""}`}
      aria-hidden="true"
    >
      {symbol}
    </span>
  );
}

function Check() {
  return (
    <svg className="prefs-check" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 8.5l3.2 3L13 4.5" />
    </svg>
  );
}

function ChevronRight() {
  return (
    <svg className="prefs-chevron" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 3l5 5-5 5" />
    </svg>
  );
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="prefs-icon-btn" onClick={onClick} aria-label="Close">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 3l10 10M13 3L3 13" />
      </svg>
    </button>
  );
}

function OptionList<T extends string>({
  title,
  placeholder,
  current,
  likely,
  options,
  onPick,
  onBack,
  onClose,
}: {
  title: string;
  placeholder: string;
  current: T;
  likely: readonly T[];
  options: readonly Option<T>[];
  onPick: (value: T) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => searchRef.current?.focus(), []);

  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  const q = fold(query.trim());
  const sorted = useMemo(
    () => [...options].sort((a, b) => a.label.localeCompare(b.label, "en")),
    [options],
  );
  const matches = q ? sorted.filter((o) => fold(`${o.label} ${o.keywords}`).includes(q)) : sorted;
  const head = q ? [] : likely.map((v) => byValue.get(v)).filter((o) => o !== undefined);
  // A long list repeats its likely rows above an A-Z index; a short one lists
  // each choice once, likely ones first.
  const lettered = options.length > LETTERED_FROM;
  const rest = lettered ? matches : matches.filter((o) => !head.includes(o));

  const groups: { letter: string; items: Option<T>[] }[] = [];
  for (const option of lettered ? matches : []) {
    const letter = fold(option.label).charAt(0).toUpperCase();
    const last = groups.at(-1);
    if (last?.letter === letter) last.items.push(option);
    else groups.push({ letter, items: [option] });
  }

  const row = (option: Option<T>, key: string) => {
    const selected = option.value === current;
    return (
      <li key={key}>
        <button
          type="button"
          className={`prefs-option${selected ? " prefs-option--selected" : ""}`}
          aria-current={selected ? "true" : undefined}
          onClick={() => onPick(option.value)}
        >
          {option.icon}
          <span className="prefs-option-label">{option.label}</span>
          {selected && <Check />}
        </button>
      </li>
    );
  };

  return (
    <>
      <div className="prefs-header">
        <button type="button" className="prefs-icon-btn" onClick={onBack} aria-label="Back">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13 8H3M7 4L3 8l4 4" />
          </svg>
        </button>
        <h2 className="prefs-title">{title}</h2>
        <CloseButton onClick={onClose} />
      </div>
      <label className="prefs-search">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.5 10.5L14 14" />
        </svg>
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <div className="prefs-list">
        {head.length > 0 && (
          <ul className="prefs-group">{head.map((o) => row(o, `l-${o.value}`))}</ul>
        )}
        {!lettered && rest.length > 0 && (
          <ul className="prefs-group">{rest.map((o) => row(o, o.value))}</ul>
        )}
        {groups.map((group) => (
          <section key={group.letter} aria-label={group.letter}>
            <div className="prefs-letter" aria-hidden="true">
              {group.letter}
            </div>
            <ul className="prefs-group">{group.items.map((o) => row(o, o.value))}</ul>
          </section>
        ))}
        {matches.length === 0 && <p className="prefs-empty">No results</p>}
      </div>
    </>
  );
}

export interface PreferencesSheetProps {
  value: Preferences;
  onSave: (next: Preferences) => void;
  onClose: () => void;
  /** Round flag for a country; the widget passes none and shows its code. */
  flagFor?: (country: string) => string | undefined;
  /** Where the sheet portals; defaults to the document body. */
  portalTarget?: HTMLElement | null;
}

export function PreferencesSheet({
  value,
  onSave,
  onClose,
  flagFor,
  portalTarget,
}: PreferencesSheetProps) {
  const [draft, setDraft] = useState(value);
  const [view, setViewState] = useState<View>("main");
  const lastList = useRef<View>("main");
  const trapRef = useFocusTrap<HTMLDivElement>(true);
  const setView = (next: View) => {
    if (next === "main") lastList.current = view;
    setViewState(next);
  };
  // Back on the main view, focus returns to the row that opened the list.
  useEffect(() => {
    if (view !== "main" || lastList.current === "main") return;
    trapRef.current?.querySelector<HTMLElement>(`[data-prefs-view="${lastList.current}"]`)?.focus();
  }, [view, trapRef]);
  const settings = useMemo(() => browserLocaleSettings(), []);

  const mark = (country: string) => <CountryMark country={country} flag={flagFor?.(country)} />;

  const countryOptions = useMemo<Option<string>[]>(
    () =>
      PREFERENCE_COUNTRIES.map((code) => ({
        value: code,
        label: countryName(code),
        keywords: code,
        icon: <CountryMark country={code} flag={flagFor?.(code)} />,
      })),
    [flagFor],
  );
  const localeOptions = useMemo<Option<PreferenceLocale>[]>(
    () =>
      PREFERENCE_LOCALES.map(({ tag }) => ({
        value: tag,
        label: localeRowLabel(tag),
        keywords: tag === "zh" ? `${tag} chinese 简体 繁體 simplified traditional` : tag,
      })),
    [],
  );
  const currencyOptions = useMemo<Option<PreferenceCurrency>[]>(
    () =>
      PREFERENCE_CURRENCIES.map((code) => ({
        value: code,
        label: `${code} - ${currencyName(code)}`,
        keywords: currencySymbol(code),
        icon: <CurrencyMark code={code} />,
      })),
    [],
  );

  const close = () => (view === "main" ? onClose() : setView("main"));
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
  };

  let body: ReactNode;
  if (view === "country") {
    body = (
      <OptionList
        title={TITLES.country}
        placeholder={PLACEHOLDERS.country}
        current={draft.country}
        likely={likelyFirst(draft.country, suggestedCountries(settings), PREFERENCE_COUNTRIES)}
        options={countryOptions}
        onPick={(country) => {
          // A new country brings its currency; the reader can still change it.
          setDraft({ ...draft, country, currency: currencyForCountry(country) });
          setView("main");
        }}
        onBack={() => setView("main")}
        onClose={onClose}
      />
    );
  } else if (view === "locale") {
    body = (
      <OptionList
        title={TITLES.locale}
        placeholder={PLACEHOLDERS.locale}
        current={draft.locale}
        likely={likelyFirst(
          draft.locale,
          suggestedLocales(settings),
          PREFERENCE_LOCALES.map((l) => l.tag),
        )}
        options={localeOptions}
        onPick={(locale) => {
          setDraft({ ...draft, locale });
          setView("main");
        }}
        onBack={() => setView("main")}
        onClose={onClose}
      />
    );
  } else if (view === "currency") {
    body = (
      <OptionList
        title={TITLES.currency}
        placeholder={PLACEHOLDERS.currency}
        current={draft.currency}
        likely={likelyFirst(
          draft.currency,
          suggestedCurrencies(draft.country),
          PREFERENCE_CURRENCIES,
        )}
        options={currencyOptions}
        onPick={(currency) => {
          setDraft({ ...draft, currency });
          setView("main");
        }}
        onBack={() => setView("main")}
        onClose={onClose}
      />
    );
  } else {
    body = (
      <>
        <div className="prefs-header">
          <span className="prefs-icon-spacer" aria-hidden="true" />
          <h2 className="prefs-title">Preferences</h2>
          <CloseButton onClick={onClose} />
        </div>
        <div className="prefs-rows">
          <div className="prefs-field">
            <span className="prefs-field-label" id="prefs-country">
              Country
            </span>
            <button
              type="button"
              className="prefs-row"
              aria-describedby="prefs-country"
              data-prefs-view="country"
              onClick={() => setView("country")}
            >
              {mark(draft.country)}
              <span className="prefs-row-value">{countryName(draft.country)}</span>
              <ChevronRight />
            </button>
          </div>
          <div className="prefs-field">
            <span className="prefs-field-label" id="prefs-locale">
              Language
            </span>
            <button
              type="button"
              className="prefs-row"
              aria-describedby="prefs-locale"
              data-prefs-view="locale"
              onClick={() => setView("locale")}
            >
              <span className="prefs-row-value" lang={draft.locale}>
                {localeLabel(draft.locale)}
              </span>
              <ChevronRight />
            </button>
          </div>
          <div className="prefs-field">
            <span className="prefs-field-label" id="prefs-currency">
              Currency
            </span>
            <button
              type="button"
              className="prefs-row"
              aria-describedby="prefs-currency"
              data-prefs-view="currency"
              onClick={() => setView("currency")}
            >
              <CurrencyMark code={draft.currency} />
              <span className="prefs-row-value">
                {draft.currency} - {currencyName(draft.currency)}
              </span>
              <ChevronRight />
            </button>
          </div>
        </div>
        <button
          type="button"
          className="prefs-save"
          onClick={() => {
            onSave(draft);
            onClose();
          }}
        >
          Save
        </button>
      </>
    );
  }

  return createPortal(
    <div
      ref={trapRef}
      className="prefs-overlay"
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        key={view}
        className={`prefs-sheet${view === "main" ? "" : " prefs-sheet--list"}${view === "country" ? " prefs-sheet--tall" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={view === "main" ? "Preferences" : TITLES[view]}
      >
        {body}
      </div>
    </div>,
    portalTarget ?? document.body,
  );
}
