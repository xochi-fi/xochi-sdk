import { describe, expect, it } from "vitest";
import {
  PREFERENCE_COUNTRIES,
  PREFERENCE_LOCALES,
  currencyForCountry,
  detectCountry,
  detectPreferences,
  likelyFirst,
  matchLocale,
  parsePreferences,
  preferencesBadge,
  resolveLocale,
  resolvePreferences,
  suggestedCountries,
  suggestedLocales,
} from "./preferences.js";
import { countryForTimeZone } from "./timezones.js";
import { encodeEmbedParams, parseEmbedParams } from "./params.js";

describe("lists", () => {
  it("offers Chinese exactly once and every tag parses", () => {
    expect(PREFERENCE_LOCALES.filter((l) => l.tag.startsWith("zh"))).toEqual([
      { tag: "zh", label: "中文" },
    ]);
    for (const { tag } of PREFERENCE_LOCALES) expect(() => new Intl.Locale(tag)).not.toThrow();
    expect(new Set(PREFERENCE_LOCALES.map((l) => l.tag)).size).toBe(PREFERENCE_LOCALES.length);
  });

  it("leaves out the Terms section 9 jurisdictions", () => {
    for (const code of ["CU", "IR", "KP", "SY"]) expect(PREFERENCE_COUNTRIES).not.toContain(code);
    expect(PREFERENCE_COUNTRIES).toContain("FR");
    expect(PREFERENCE_COUNTRIES).toHaveLength(238);
  });

  it("leaves out territories with no permanent population", () => {
    for (const code of ["AQ", "BV", "HM", "GS", "TF", "UM", "IO"]) {
      expect(PREFERENCE_COUNTRIES).not.toContain(code);
    }
    expect(PREFERENCE_COUNTRIES).toContain("PN");
  });

  it("maps a country to the currency it shows", () => {
    expect(currencyForCountry("FR")).toBe("EUR");
    expect(currencyForCountry("BG")).toBe("EUR");
    expect(currencyForCountry("CH")).toBe("CHF");
    for (const code of ["GB", "JE", "GG", "IM"]) expect(currencyForCountry(code)).toBe("GBP");
    // Every other country whose money is a pound shows USD, as before.
    for (const code of ["GI", "FK", "SH", "EG"]) expect(currencyForCountry(code)).toBe("USD");
    expect(currencyForCountry("constructor")).toBe("USD");
  });
});

describe("language", () => {
  it.each([
    [["fr-FR", "en"], "fr"],
    [["en-GB"], "en-GB"],
    [["en-AU"], "en-GB"],
    [["en"], "en-US"],
    [["es-MX"], "es-419"],
    [["es-419"], "es-419"],
    [["es-ES"], "es"],
    [["pt-BR"], "pt"],
    [["zh-TW"], "zh"],
    [["sv-SE", "de"], "de"],
    [["sv-SE"], "en-US"],
    [["not a tag", "nl"], "nl"],
    [[], "en-US"],
  ])("%j matches %s", (languages, expected) => {
    expect(matchLocale(languages)).toBe(expected);
  });

  it.each([
    [["en-US", "zh-HK"], "zh-Hant"],
    [["zh", "zh-Hans-TW"], "zh-Hans"],
    [["zh-Hant-CN"], "zh-Hant"],
    [["zh-TW"], "zh-Hant"],
    [["zh-MO"], "zh-Hant"],
    [["zh-CN"], "zh-Hans"],
    [["zh-SG"], "zh-Hans"],
    [["zh"], "zh-Hans"],
    [["en-US"], "zh-Hans"],
  ])("Chinese with %j renders as %s", (languages, expected) => {
    expect(resolveLocale("zh", languages)).toBe(expected);
  });

  it("leaves every other language as chosen", () => {
    expect(resolveLocale("fr", ["zh-TW"])).toBe("fr");
  });
});

describe("country", () => {
  it("reads the time zone first", () => {
    expect(countryForTimeZone("Europe/Paris")).toBe("FR");
    expect(countryForTimeZone("Asia/Calcutta")).toBe("IN");
    expect(countryForTimeZone("UTC")).toBeNull();
    expect(detectCountry({ languages: ["en-US"], timeZone: "Europe/Paris" })).toBe("FR");
  });

  it("falls back to a language region, then the Intl locale", () => {
    expect(detectCountry({ languages: ["en", "de-AT"], timeZone: "UTC" })).toBe("AT");
    expect(detectCountry({ languages: ["en"], locale: "pt-BR", timeZone: "UTC" })).toBe("BR");
    expect(detectCountry({ languages: ["en"] })).toBeNull();
  });

  it("never detects a restricted country", () => {
    expect(detectCountry({ languages: ["es-CU"], timeZone: "America/Havana" })).toBeNull();
  });
});

describe("detect and resolve", () => {
  it("recommends from the browser alone", () => {
    expect(detectPreferences({ languages: ["en-US", "en"], timeZone: "Europe/Paris" })).toEqual({
      country: "FR",
      locale: "en-US",
      currency: "EUR",
    });
    expect(detectPreferences({ languages: [] })).toEqual({
      country: "US",
      locale: "en-US",
      currency: "USD",
    });
  });

  it.each([
    ["GB", "Europe/London"],
    ["JE", "Europe/Jersey"],
    ["GG", "Europe/Guernsey"],
    ["IM", "Europe/Isle_of_Man"],
  ])("recommends GBP in %s, by time zone, then by the language's region", (country, timeZone) => {
    expect(detectPreferences({ languages: ["en-US"], timeZone })).toEqual({
      country,
      locale: "en-US",
      currency: "GBP",
    });
    const byRegion = { languages: ["en", `en-${country}`], timeZone: "UTC" };
    expect(detectPreferences(byRegion)).toMatchObject({ country, currency: "GBP" });
    // The time zone wins over the region.
    expect(detectPreferences({ ...byRegion, timeZone: "Europe/Paris" }).currency).toBe("EUR");
    expect(detectPreferences({ ...byRegion, timeZone: "America/New_York" }).currency).toBe("USD");
    // A choice wins over the default.
    expect(resolvePreferences({ currency: "USD" }, { languages: [], timeZone }).currency).toBe(
      "USD",
    );
  });

  it("keeps explicit choices over detection, field by field", () => {
    const settings = { languages: ["de-DE"], timeZone: "Europe/Berlin" };
    expect(resolvePreferences({}, settings)).toEqual({
      country: "DE",
      locale: "de",
      currency: "EUR",
    });
    expect(resolvePreferences({ currency: "USD" }, settings).currency).toBe("USD");
    expect(resolvePreferences({ country: "CH" }, settings)).toEqual({
      country: "CH",
      locale: "de",
      currency: "CHF",
    });
  });

  it("drops what it cannot read", () => {
    expect(parsePreferences(null)).toEqual({});
    expect(parsePreferences("FR")).toEqual({});
    expect(
      parsePreferences({ country: "IR", locale: "zh-Hant", currency: "BTC", extra: 1 }),
    ).toEqual({});
    expect(parsePreferences({ currency: "GBP" })).toEqual({ currency: "GBP" });
    expect(parsePreferences({ country: "FR", locale: "zh", currency: "EUR" })).toEqual({
      country: "FR",
      locale: "zh",
      currency: "EUR",
    });
  });

  it("badges the currency only", () => {
    expect(preferencesBadge({ country: "FR", locale: "en-GB", currency: "EUR" })).toBe("EUR");
    expect(preferencesBadge({ country: "MX", locale: "es-419", currency: "USD" })).toBe("USD");
  });
});

describe("likely choices", () => {
  it("puts the current one first, then suggestions, without repeats", () => {
    const settings = { languages: ["fr-FR", "en-US"], timeZone: "Europe/Paris" };
    expect(likelyFirst("DE", suggestedCountries(settings), PREFERENCE_COUNTRIES)).toEqual([
      "DE",
      "FR",
      "US",
      "GB",
      "ES",
    ]);
    expect(
      likelyFirst(
        "en-US",
        suggestedLocales(settings),
        PREFERENCE_LOCALES.map((l) => l.tag),
      ),
    ).toEqual(["en-US", "fr"]);
  });
});

describe("frame parameters", () => {
  it("round-trips locale and country and drops unlisted ones", () => {
    const search = encodeEmbedParams({ fiatCurrency: "EUR", locale: "zh", country: "FR" });
    expect(search).toBe("?fiatCurrency=EUR&locale=zh&country=FR");
    expect(parseEmbedParams(search)).toEqual({ fiatCurrency: "EUR", locale: "zh", country: "FR" });
    expect(parseEmbedParams("?locale=zh-Hant&country=KP")).toEqual({});
    expect(() => encodeEmbedParams({ locale: "xx" as never })).toThrow(/locale/);
    expect(() => encodeEmbedParams({ country: "IR" })).toThrow(/country/);
  });
});
