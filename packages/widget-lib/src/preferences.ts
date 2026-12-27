/**
 * Reader preferences: country, language and display currency. One model for
 * the Xochi site (the host) and the widget frame, so both list, detect and
 * validate the same values.
 *
 * Detection reads only what the browser already holds: `navigator.languages`,
 * the `Intl` locale and the time zone. No IP lookup, no third-party service.
 * A saved or host-supplied choice always wins over detection.
 *
 * The currency is a DISPLAY and ramp-default currency, never a settlement
 * asset: only fiat units Xochi can value from its own price feed (a live
 * EUR, GBP or CHF stablecoin print against USD) are listed.
 */

import { countryForTimeZone } from "./timezones.js";

/**
 * The language choices, by BCP 47 tag, each labelled in its own language so a
 * reader can switch back from an interface they cannot read. Chinese is one
 * choice (`zh`); its script follows the reader (`resolveLocale`).
 */
export const PREFERENCE_LOCALES = [
  { tag: "en-US", label: "English (US)" },
  { tag: "en-GB", label: "English (UK)" },
  { tag: "ca", label: "Català" },
  { tag: "zh", label: "中文" },
  { tag: "fr", label: "Français" },
  { tag: "de", label: "Deutsch" },
  { tag: "hi", label: "हिन्दी" },
  { tag: "ja", label: "日本語" },
  { tag: "ko", label: "한국어" },
  { tag: "pl", label: "Polski" },
  { tag: "pt", label: "Português" },
  { tag: "es", label: "Español" },
  { tag: "es-419", label: "Español (Latinoamérica)" },
  { tag: "ms", label: "Bahasa Melayu" },
  { tag: "th", label: "ไทย" },
  { tag: "id", label: "Bahasa Indonesia" },
  { tag: "it", label: "Italiano" },
  { tag: "nl", label: "Nederlands" },
] as const;

export type PreferenceLocale = (typeof PREFERENCE_LOCALES)[number]["tag"];

/** Display currencies: USD, plus each fiat unit the price feed can value live. */
export const PREFERENCE_CURRENCIES = ["USD", "EUR", "GBP", "CHF"] as const;
export type PreferenceCurrency = (typeof PREFERENCE_CURRENCIES)[number];

/**
 * Not offered: the hosted Service is not available there (Terms section 9,
 * comprehensive sanctions). A detected one is treated as no detection.
 */
const RESTRICTED_COUNTRIES: ReadonlySet<string> = new Set(["CU", "IR", "KP", "SY"]);

/** ISO 3166-1 alpha-2, as tzdata's `iso3166.tab` lists them. */
const ISO_COUNTRIES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR " +
  "BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ " +
  "EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW " +
  "GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY " +
  "KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV " +
  "MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY " +
  "QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG " +
  "TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW";

/**
 * ISO entries with no permanent population, so no one to choose them:
 * Antarctica, Bouvet Island, Heard and McDonald Islands, South Georgia and the
 * South Sandwich Islands, the French Southern Territories, the US Minor
 * Outlying Islands and the British Indian Ocean Territory.
 */
const UNINHABITED_COUNTRIES: ReadonlySet<string> = new Set([
  "AQ",
  "BV",
  "HM",
  "GS",
  "TF",
  "UM",
  "IO",
]);

/** The countries offered, ISO 3166-1 alpha-2, in code order. */
export const PREFERENCE_COUNTRIES: readonly string[] = ISO_COUNTRIES.split(" ").filter(
  (code) => !RESTRICTED_COUNTRIES.has(code) && !UNINHABITED_COUNTRIES.has(code),
);
const COUNTRY_SET: ReadonlySet<string> = new Set(PREFERENCE_COUNTRIES);

/** Where the euro, the pound or the franc is the legal tender; every other country shows USD. */
const COUNTRY_CURRENCY: Readonly<Record<string, PreferenceCurrency>> = Object.fromEntries([
  ...(
    "AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK " +
    // Euro by agreement or in practice, and the euro area's outermost regions.
    "AD MC SM VA ME AX BL GF GP MF MQ PM RE YT"
  )
    .split(" ")
    .map((code) => [code, "EUR"] as const),
  // The Crown Dependencies issue their own pounds, at par with sterling.
  ["GB", "GBP"],
  ["GG", "GBP"],
  ["IM", "GBP"],
  ["JE", "GBP"],
  ["CH", "CHF"],
  ["LI", "CHF"],
]);

export interface Preferences {
  /** ISO 3166-1 alpha-2, one of `PREFERENCE_COUNTRIES`. */
  readonly country: string;
  readonly locale: PreferenceLocale;
  readonly currency: PreferenceCurrency;
}

/** What detection reads: the browser's own settings, nothing else. */
export interface BrowserLocaleSettings {
  /** `navigator.languages`, most preferred first. */
  readonly languages: readonly string[];
  /** `Intl.DateTimeFormat().resolvedOptions().locale`. */
  readonly locale?: string;
  /** `Intl.DateTimeFormat().resolvedOptions().timeZone`. */
  readonly timeZone?: string;
}

/** The current browser's settings; empty where there is no browser. Never throws. */
export function browserLocaleSettings(): BrowserLocaleSettings {
  const nav: { languages?: readonly string[]; language?: string } | undefined =
    typeof navigator === "undefined" ? undefined : navigator;
  const languages = nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : [];
  try {
    const { locale, timeZone } = new Intl.DateTimeFormat().resolvedOptions();
    return { languages, locale, timeZone };
  } catch {
    return { languages };
  }
}

export function isPreferenceLocale(value: unknown): value is PreferenceLocale {
  return PREFERENCE_LOCALES.some((entry) => entry.tag === value);
}

export function isPreferenceCurrency(value: unknown): value is PreferenceCurrency {
  return PREFERENCE_CURRENCIES.some((code) => code === value);
}

export function isPreferenceCountry(value: unknown): value is string {
  return typeof value === "string" && COUNTRY_SET.has(value);
}

/** The display currency of `country`: EUR, GBP or CHF where it is legal tender, else USD. */
export function currencyForCountry(country: string): PreferenceCurrency {
  return Object.prototype.hasOwnProperty.call(COUNTRY_CURRENCY, country)
    ? COUNTRY_CURRENCY[country]
    : "USD";
}

/** `tag` parsed, or null for a malformed one. */
function parseTag(tag: string): Intl.Locale | null {
  try {
    return new Intl.Locale(tag);
  } catch {
    return null;
  }
}

/** English varieties that read UK spelling. */
const UK_ENGLISH = new Set(["GB", "IE", "AU", "NZ", "IN", "ZA", "SG", "HK", "MT"]);

/** The choice one browser language tag selects, or null when none fits it. */
function localeForTag(tag: string): PreferenceLocale | null {
  const parsed = parseTag(tag);
  if (parsed === null) return null;
  const { language, region } = parsed;
  if (language === "en") return region !== undefined && UK_ENGLISH.has(region) ? "en-GB" : "en-US";
  if (language === "es") {
    // Spain (and an unspecified Spanish) is `es`; the Americas and `es-419` read `es-419`.
    if (region === undefined || region === "ES" || region === "GQ") return "es";
    return "es-419";
  }
  if (language === "zh") return "zh";
  // Malay is also written `zsm`; Indonesian's legacy code is `in`.
  if (language === "zsm") return "ms";
  if (language === "in") return "id";
  return PREFERENCE_LOCALES.find((entry) => entry.tag === language)?.tag ?? null;
}

/** The first of `languages` a choice fits, or `en-US`. */
export function matchLocale(languages: readonly string[]): PreferenceLocale {
  for (const tag of languages) {
    const match = localeForTag(tag);
    if (match !== null) return match;
  }
  return "en-US";
}

/**
 * The tag to render `locale` in. Only Chinese changes: `zh` becomes `zh-Hans`
 * or `zh-Hant` from the first Chinese tag in `languages` that names a script
 * (`zh-Hant-CN` is Traditional, `zh-Hans-TW` Simplified) or a region (`zh-TW`,
 * `zh-HK`, `zh-MO` are Traditional by Unicode likely subtags). A bare `zh`
 * states no script; with no preference at all it is Simplified.
 */
export function resolveLocale(locale: PreferenceLocale, languages: readonly string[]): string {
  if (locale !== "zh") return locale;
  for (const tag of languages) {
    const parsed = parseTag(tag);
    if (parsed === null || parsed.language !== "zh") continue;
    const script = parsed.script ?? (parsed.region ? parsed.maximize().script : undefined);
    if (script === "Hant" || script === "Hans") return `zh-${script}`;
  }
  return "zh-Hans";
}

/** The region a tag names, when it names one we offer. */
function regionOf(tag: string | undefined): string | null {
  const region = tag === undefined ? undefined : parseTag(tag)?.region;
  return region !== undefined && COUNTRY_SET.has(region) ? region : null;
}

/**
 * Where the reader most likely is: the time zone's country first (it follows
 * the device, while `en-US` is many people's language everywhere), then the
 * region of a preferred language, then the `Intl` locale's. Null when none
 * names an offered country.
 */
export function detectCountry(settings: BrowserLocaleSettings): string | null {
  const zoned = settings.timeZone ? countryForTimeZone(settings.timeZone) : null;
  if (zoned !== null && COUNTRY_SET.has(zoned)) return zoned;
  for (const tag of settings.languages) {
    const region = regionOf(tag);
    if (region !== null) return region;
  }
  return regionOf(settings.locale);
}

/** The recommended preferences for these browser settings. Falls back to US / en-US / USD. */
export function detectPreferences(
  settings: BrowserLocaleSettings = browserLocaleSettings(),
): Preferences {
  const country = detectCountry(settings) ?? "US";
  const languages = settings.languages.length
    ? settings.languages
    : settings.locale
      ? [settings.locale]
      : [];
  return { country, locale: matchLocale(languages), currency: currencyForCountry(country) };
}

/**
 * The valid fields of `value` (a saved or posted object). Unknown keys and
 * invalid values are dropped, so a stale or tampered entry falls back to
 * detection field by field. Never throws.
 */
export function parsePreferences(value: unknown): Partial<Preferences> {
  if (value === null || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  return {
    ...(isPreferenceCountry(record.country) ? { country: record.country } : {}),
    ...(isPreferenceLocale(record.locale) ? { locale: record.locale } : {}),
    ...(isPreferenceCurrency(record.currency) ? { currency: record.currency } : {}),
  };
}

/** Explicit choices over detection, field by field. */
export function resolvePreferences(
  chosen: Partial<Preferences>,
  settings: BrowserLocaleSettings = browserLocaleSettings(),
): Preferences {
  const detected = detectPreferences(settings);
  const country = chosen.country ?? detected.country;
  return {
    country,
    locale: chosen.locale ?? detected.locale,
    // A chosen country without a chosen currency takes that country's.
    currency: chosen.currency ?? currencyForCountry(country),
  };
}

/**
 * Short pill text: the currency (`EUR`), shown beside the country's flag.
 * Language stays out of the pill until translations exist; it is detected
 * and used only for `<html lang>`.
 */
export function preferencesBadge(preferences: Preferences): string {
  return preferences.currency;
}

/**
 * The "likely" head of a picker list: `current`, then `suggested` in order,
 * without repeats, at most `limit` entries, only values in `offered`.
 */
export function likelyFirst<T>(
  current: T,
  suggested: readonly T[],
  offered: readonly T[],
  limit = 5,
): T[] {
  const head: T[] = [];
  for (const value of [current, ...suggested]) {
    if (head.length >= limit) break;
    if (offered.includes(value) && !head.includes(value)) head.push(value);
  }
  return head;
}

/** Likely countries: detected, regions of preferred languages, then the largest markets. */
export function suggestedCountries(settings: BrowserLocaleSettings): string[] {
  const detected = detectCountry(settings);
  const regions = settings.languages.map(regionOf).filter((r): r is string => r !== null);
  return [...(detected ? [detected] : []), ...regions, "US", "GB", "DE", "FR", "ES"];
}

/** Likely languages: each preferred browser language's choice, then English. */
export function suggestedLocales(settings: BrowserLocaleSettings): PreferenceLocale[] {
  const matched = settings.languages
    .map(localeForTag)
    .filter((l): l is PreferenceLocale => l !== null);
  return [...matched, "en-US"];
}

/** Likely currencies: the country's, then USD. */
export function suggestedCurrencies(country: string): PreferenceCurrency[] {
  return [currencyForCountry(country), "USD"];
}
