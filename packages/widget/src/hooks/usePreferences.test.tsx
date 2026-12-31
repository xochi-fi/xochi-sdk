// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostConnection, Preferences } from "@xochi/widget-lib";
import { PREFERENCES_STORAGE_KEY, usePreferencesSource } from "./usePreferences.js";

function setLanguages(languages: string[]) {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
}

function fakeHost(initial: Preferences | null) {
  let current = initial;
  const listeners = new Set<(p: Preferences) => void>();
  const bridge = {
    preferences: () => current,
    onPreferences(listener: (p: Preferences) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as HostConnection;
  return {
    bridge,
    send(next: Preferences) {
      current = next;
      for (const l of listeners) l(next);
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/embed");
  setLanguages(["fr-FR", "en"]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("usePreferencesSource", () => {
  it("standalone: detects, lets the reader save, and keeps the saved choice", () => {
    const { result } = renderHook(() => usePreferencesSource(null));
    expect(result.current.preferences.locale).toBe("fr");
    expect(result.current.save).toBeTypeOf("function");
    act(() => result.current.save?.({ country: "CH", locale: "zh", currency: "USD" }));
    // Language has no picker: it is never saved and keeps following the browser.
    expect(result.current.preferences).toEqual({ country: "CH", locale: "fr", currency: "USD" });
    expect(JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY) ?? "null")).toEqual({
      country: "CH",
      currency: "USD",
    });
    expect(result.current.lang).toBe("fr");
  });

  it("resolves Chinese to the reader's script", () => {
    setLanguages(["en-US", "zh-HK"]);
    window.history.replaceState(null, "", "/embed?locale=zh");
    const { result } = renderHook(() => usePreferencesSource(null));
    expect(result.current.lang).toBe("zh-Hant");
  });

  it("ignores a tampered saved entry field by field", () => {
    localStorage.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({ country: "KP", locale: "nope", currency: "SEK" }),
    );
    const { result } = renderHook(() => usePreferencesSource(null));
    expect(result.current.preferences.locale).toBe("fr");
    expect(result.current.preferences.country).not.toBe("KP");
    expect(result.current.preferences.currency).not.toBe("SEK");
  });

  it("standalone in the UK: GBP by default; the reader's saved choice and the URL win", () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...real.call(this), timeZone: "Europe/London" };
    });
    const currency = (bridge: HostConnection | null = null) => {
      const { result, unmount } = renderHook(() => usePreferencesSource(bridge));
      const { preferences } = result.current;
      unmount();
      return preferences.currency;
    };
    expect(currency()).toBe("GBP");
    window.history.replaceState(null, "", "/embed?fiatCurrency=EUR");
    expect(currency()).toBe("EUR");
    // Framed by a host that sets none, the default holds; one it sets wins.
    expect(currency(fakeHost(null).bridge)).toBe("EUR");
    window.history.replaceState(null, "", "/embed");
    expect(currency(fakeHost(null).bridge)).toBe("GBP");
    const host = fakeHost({ country: "GB", locale: "en-GB", currency: "USD" });
    expect(currency(host.bridge)).toBe("USD");
    localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify({ currency: "CHF" }));
    expect(currency()).toBe("CHF");
  });

  it("framed: follows the host's URL, then its live message, and offers no picker", () => {
    window.history.replaceState(null, "", "/embed?locale=de&country=AT&fiatCurrency=EUR");
    localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify({ locale: "ja" }));
    const host = fakeHost(null);
    const { result } = renderHook(() => usePreferencesSource(host.bridge));
    expect(result.current.save).toBeUndefined();
    expect(result.current.preferences).toEqual({ country: "AT", locale: "de", currency: "EUR" });
    act(() => host.send({ country: "US", locale: "en-US", currency: "USD" }));
    expect(result.current.preferences).toEqual({
      country: "US",
      locale: "en-US",
      currency: "USD",
    });
  });
});
