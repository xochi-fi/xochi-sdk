/** English display names for the Preferences rows and lists (`Intl.DisplayNames`). */

function displayNames(type: "region" | "currency"): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames(["en"], { type });
  } catch {
    return null;
  }
}

const REGIONS = displayNames("region");
const CURRENCIES = displayNames("currency");

export function countryName(code: string): string {
  return REGIONS?.of(code) ?? code;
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
