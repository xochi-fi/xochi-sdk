// @vitest-environment jsdom

/**
 * The look gate on the real Trade page: a build that is not staging renders
 * classic even when its settings ask for `look: "candidate-d"`. No
 * `data-look` on <html> (so no rule in styles/candidate-d/ applies), and the
 * classic tree: Trade / Send / Activity over Trade's own Swap | Buy | Cash
 * out tablist, and the swap card without any of Candidate D's pieces. The staging side: candidateDLook.test.tsx.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { renderTrade, apiStub } from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget, WIDGET_LOOK } from "../../config.js";
import { testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 0 }) });

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "production",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("classic look outside staging", () => {
  it("renders no data-look and the classic tabs and modes", async () => {
    expect(WIDGET_LOOK).toBe("classic");
    const body = QuoteResponseSchema.parse(quoteWire({ to_amount: "998000000", preview: true }));
    vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body } }));
    await renderTrade(<Trade look={FULL_LOOK} />);
    expect(document.documentElement.hasAttribute("data-look")).toBe(false);
    const top = within(screen.getByRole("tablist", { name: "Widget sections" }));
    expect(top.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Trade",
      "Send",
      "Activity",
    ]);
    const modes = within(screen.getByRole("tablist", { name: "Trade mode" }));
    expect(modes.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Swap",
      "Buy",
      "Cash out",
    ]);
    // The swap card keeps classic's markup: settlement as toggle buttons, no
    // Candidate D order row, wallet chip or card foot.
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("group", { name: "Order" })).toBeNull();
    expect(document.querySelector(".cd-wallet, .cd-card-foot, .cd-note")).toBeNull();
    // Each tab still controls its own panel: no shared Trade panel.
    for (const tab of top.getAllByRole("tab"))
      expect(tab.getAttribute("aria-controls")).toBe(tab.id.replace("-tab-", "-panel-"));
  });
});
