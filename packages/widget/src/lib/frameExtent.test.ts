// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { overlayContentHeight } from "./frameExtent.js";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function rect(top: number, height: number): DOMRect {
  return new DOMRect(0, top, 440, height);
}

function productionRouteSheet(overflowY: "auto" | "scroll" | "hidden") {
  const overlay = document.createElement("div");
  overlay.style.paddingBottom = "16px";
  const panel = document.createElement("div");
  panel.style.padding = "20px";
  panel.style.border = "1px solid transparent";
  panel.style.rowGap = "16px";
  const header = document.createElement("div");
  const list = document.createElement("div");
  list.style.overflowY = overflowY;
  overlay.append(panel);
  panel.append(header, list);
  document.body.append(overlay);

  vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(rect(0, 344));
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(rect(16, 312));
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(rect(37, 44));
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(rect(97, 210));
  Object.defineProperty(list, "scrollHeight", { configurable: true, value: 357 });

  return { overlay, panel };
}

describe("overlayContentHeight", () => {
  it.each(["auto", "scroll"] as const)(
    "uses an intrinsic %s vertical scroller height instead of its flex-shrunk box",
    (overflowY) => {
      const { overlay, panel } = productionRouteSheet(overflowY);

      expect(overlayContentHeight(overlay, panel)).toBe(491);
    },
  );

  it("keeps the used border-box height for an ordinary clipped child", () => {
    const { overlay, panel } = productionRouteSheet("hidden");

    expect(overlayContentHeight(overlay, panel)).toBe(344);
  });
});
