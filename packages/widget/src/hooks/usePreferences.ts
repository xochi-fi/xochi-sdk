/**
 * The reader's country, language and display currency in the frame.
 *
 * Framed by a host: the host's choice (`xochi:preferences`, else its URL
 * `country` / `locale` / `fiatCurrency`), then the browser's own settings.
 * The frame shows no picker: the host owns it.
 *
 * Opened directly: the reader's saved choice (this browser only), then the
 * URL, then the browser's settings; the frame shows its own picker. Nothing
 * is detected over the network.
 */

import { createContext, use, useCallback, useMemo, useSyncExternalStore } from "react";
import {
  browserLocaleSettings,
  parseEmbedParams,
  parsePreferences,
  resolveLocale,
  resolvePreferences,
  type HostConnection,
  type Preferences,
} from "@xochi/widget-lib";
import { STORAGE_KEYS } from "../constants.js";

export const PREFERENCES_STORAGE_KEY = STORAGE_KEYS.preferences;

export interface PreferencesValue {
  readonly preferences: Preferences;
  /** The BCP 47 tag to render in (`zh` resolved to `zh-Hans` / `zh-Hant`). */
  readonly lang: string;
  /** Present only when the reader may change them here (no host owns them). */
  readonly save?: (next: Preferences) => void;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readSavedPreferences(): Partial<Preferences> {
  try {
    const raw = storage()?.getItem(PREFERENCES_STORAGE_KEY);
    return raw ? parsePreferences(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

const listeners = new Set<() => void>();
let memory: Partial<Preferences> | null = null;
let savedSnapshot: { raw: string | null; value: Partial<Preferences> } | null = null;

function saved(): Partial<Preferences> {
  if (memory !== null) return memory;
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(PREFERENCES_STORAGE_KEY) ?? null;
  } catch {
    raw = null;
  }
  if (savedSnapshot?.raw !== raw) savedSnapshot = { raw, value: readSavedPreferences() };
  return savedSnapshot.value;
}

/**
 * Saves the country and currency only. Language has no picker yet, so it is
 * never saved: it keeps following the browser.
 */
function savePreferences(next: Preferences): void {
  const value = { country: next.country, currency: next.currency };
  try {
    const store = storage();
    if (store === null) throw new Error("storage unavailable");
    store.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(value));
    memory = null;
  } catch (error) {
    // Keep the choice for this page when the browser refuses storage.
    memory = value;
    console.warn("[preferences] Could not save the choice in this browser:", error);
  }
  for (const listener of listeners) listener();
}

function subscribeSaved(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PREFERENCES_STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function urlPreferences(search: string): Partial<Preferences> {
  const params = parseEmbedParams(search);
  return parsePreferences({
    country: params.country,
    locale: params.locale,
    currency: params.fiatCurrency,
  });
}

const noHost = () => () => {};
const nothing = () => null;

/** Resolve the frame's preferences. Call once, in the app root. */
export function usePreferencesSource(bridge: HostConnection | null): PreferencesValue {
  const subscribeHost = useCallback(
    (onChange: () => void) => bridge?.onPreferences(onChange) ?? (() => {}),
    [bridge],
  );
  const hostSnapshot = useCallback(() => bridge?.preferences() ?? null, [bridge]);
  const host = useSyncExternalStore(
    bridge ? subscribeHost : noHost,
    bridge ? hostSnapshot : nothing,
    nothing,
  );
  const stored = useSyncExternalStore(subscribeSaved, saved, () => ({}));
  const [url] = useMemo(() => [urlPreferences(window.location.search)], []);

  return useMemo(() => {
    const settings = browserLocaleSettings();
    const framed = bridge !== null;
    const chosen = framed ? { ...url, ...(host ?? {}) } : { ...url, ...stored };
    const preferences = resolvePreferences(chosen, settings);
    return {
      preferences,
      lang: resolveLocale(preferences.locale, settings.languages),
      ...(framed ? {} : { save: savePreferences }),
    };
  }, [bridge, host, stored, url]);
}

const fallback: PreferencesValue = {
  preferences: { country: "US", locale: "en-US", currency: "USD" },
  lang: "en-US",
};

export const PreferencesContext = createContext<PreferencesValue>(fallback);

export function usePreferences(): PreferencesValue {
  return use(PreferencesContext);
}
