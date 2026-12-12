// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import * as entry from "./index.js";
import { applyInitialWidgetTheme } from "./frameStart.js";

afterEach(() => {
  delete document.documentElement.dataset.embedded;
  delete document.documentElement.dataset.theme;
});

describe("applyInitialWidgetTheme", () => {
  it("is the function the package entry exports, which embedFrame.browser.test.tsx drives", () => {
    expect(entry.applyInitialWidgetTheme).toBe(applyInitialWidgetTheme);
  });

  it("never marks a document opened on its own, even when it asks for the host's ground", () => {
    applyInitialWidgetTheme("?theme=light&ground=host");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.hasAttribute("data-embedded")).toBe(false);
  });
});
