// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setHostCeiling } from "../lib/frameCeiling.js";
import { useOverviewListFit } from "./useOverviewListFit.js";

class NoResizeObserver {
  observe(): void {}
  disconnect(): void {}
}

const fits: (number | null)[] = [];

function Overview({ panel }: { panel: number }) {
  const ref = useRef<HTMLElement>(null);
  fits.push(useOverviewListFit(ref));
  return (
    <section ref={ref}>
      <div
        className="wallet-overview__panel"
        ref={(element) => {
          if (element)
            vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
              height: panel,
            } as DOMRect);
        }}
      />
    </section>
  );
}

function mount(rootHeight: number, panel: number): void {
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ height: rootHeight } as DOMRect);
  render(<Overview panel={panel} />, { container: root });
}

afterEach(() => {
  cleanup();
  act(() => setHostCeiling(null));
  document.getElementById("root")?.remove();
  fits.length = 0;
  vi.unstubAllGlobals();
});

describe("useOverviewListFit", () => {
  it("shortens the list by what the widget overshoots the fold (item 527)", () => {
    vi.stubGlobal("ResizeObserver", NoResizeObserver);
    act(() => setHostCeiling(606));
    mount(670, 236);
    expect(fits.at(-1)).toBe(172);
  });

  it("keeps the stylesheet's 236 px when there is room, and never goes under 120", () => {
    vi.stubGlobal("ResizeObserver", NoResizeObserver);
    act(() => setHostCeiling(900));
    mount(670, 236);
    expect(fits.at(-1)).toBe(236);
    cleanup();
    document.getElementById("root")?.remove();
    act(() => setHostCeiling(400));
    mount(670, 236);
    expect(fits.at(-1)).toBe(120);
  });
});
