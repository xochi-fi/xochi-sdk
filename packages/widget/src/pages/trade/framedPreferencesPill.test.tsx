// @vitest-environment jsdom

/**
 * Item 527, owner decision: a host that owns the preferences (xochi.fi/trade's
 * currency pill or its menu's Country and currency row) gets one control,
 * not two. With the high-fee review on and a wallet connected, the framed
 * Candidate D widget shows no "Wallet preferences" pill above the card; the
 * high-fee reset is in the From chip's wallet sheet instead.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { configureWidget } from "../../config.js";
import { PreferencesContext } from "../../hooks/usePreferences.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderTrade } from "./harness.js";

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("fetch", apiStub({}));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A host-owned value has no `save`: the host's own control changes it.
const hostOwned = {
  preferences: { country: "ES", locale: "es-ES", currency: "EUR" },
  lang: "es-ES",
} as const;

describe("preferences control in a host frame", () => {
  it("shows no second pill when the host owns preferences and the high-fee review is on", async () => {
    await renderTrade(
      <PreferencesContext value={hostOwned}>
        <Trade look={FULL_LOOK} enableHighFeeAcknowledgement />
      </PreferencesContext>,
      { connected: true },
    );
    expect(screen.queryByRole("button", { name: "Wallet preferences" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Preferences:/ })).toBeNull();
    expect(document.querySelector(".prefs-pill")).toBeNull();
  });
});
