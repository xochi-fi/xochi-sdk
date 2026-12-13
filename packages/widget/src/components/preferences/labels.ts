/** English display names for the Preferences rows and lists (`Intl.DisplayNames`). */

import { PREFERENCE_LOCALES, type PreferenceLocale } from "@xochi/widget-lib";

function displayNames(type: "region" | "language" | "currency"): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames(["en"], { type });
  } catch {
    return null;
  }
}

const REGIONS = displayNames("region");
const LANGUAGES = displayNames("language");
const CURRENCIES = displayNames("currency");

export function countryName(code: string): string {
  return REGIONS?.of(code) ?? code;
}

export function localeLabel(tag: PreferenceLocale): string {
  return PREFERENCE_LOCALES.find((entry) => entry.tag === tag)?.label ?? tag;
}

/** `Français (French)`; English choices carry their variety already. */
export function localeRowLabel(tag: PreferenceLocale): string {
  const label = localeLabel(tag);
  // English choices, and labels that already name their variety, stand alone.
  if (tag.startsWith("en") || label.includes("(")) return label;
  const english = tag === "zh" ? "Chinese" : (LANGUAGES?.of(tag) ?? tag);
  return english === label ? label : `${label} (${english})`;
}

export function currencyName(code: string): string {
  return CURRENCIES?.of(code) ?? code;
}

export function currencySymbol(code: string): string {
  try {
    const part = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      currencyDisplay: "symbol",
    })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return part?.value ?? code;
  } catch {
    return code;
  }
}
