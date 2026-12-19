// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostConnection } from "@xochi/widget-lib";
import { setFrameExtent } from "./frameExtent.js";
import type { HostBridgeLease } from "./hostBridge.js";
import { useHostResize } from "./hostResize.js";

class NoResizeObserver {
  observe(): void {}
  disconnect(): void {}
}

function Probe({ lease }: { lease: HostBridgeLease }) {
  useHostResize(lease);
  return null;
}

function setup() {
  const sizes: number[] = [];
  let viewport: (insets: { top: number; bottom: number; room?: number }) => void = () => {};
  const bridge = {
    resize: (height: number) => sizes.push(height),
    onViewport: (listener: typeof viewport) => {
      viewport = listener;
      return () => {};
    },
  } as unknown as HostConnection;
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ height: 554 } as DOMRect);
  render(<Probe lease={{ bridge, active: true, stop: () => {} }} />);
  return { sizes, viewport: (room: number) => act(() => viewport({ top: 0, bottom: 0, room })) };
}

const frameHeight = (height: number): void => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
};

afterEach(() => {
  cleanup();
  document.getElementById("root")?.remove();
  vi.unstubAllGlobals();
});

describe("useHostResize", () => {
  it("grows an overlay only to the bottom the host measured, not past it (item 527)", () => {
    vi.stubGlobal("ResizeObserver", NoResizeObserver);
    const owner = {};
    frameHeight(554);
    const { sizes, viewport } = setup();
    viewport(52); // 52 px of room under a 554 px frame: the fold is at 606.
    act(() => setFrameExtent(owner, 700));
    expect(sizes.at(-1)).toBe(606);
    // The frame has grown to 606 and reports again before the host re-measures.
    frameHeight(606);
    act(() => setFrameExtent(owner, 701));
    expect(sizes.at(-1)).toBe(606);
    // The host re-measures at 606: no room left, the same bottom.
    viewport(0);
    expect(sizes.at(-1)).toBe(606);
    act(() => setFrameExtent(owner, null));
  });

  it("never grows an overlay past the frame's own height when the host offers no room", () => {
    vi.stubGlobal("ResizeObserver", NoResizeObserver);
    const owner = {};
    frameHeight(600);
    const { sizes, viewport } = setup();
    viewport(0); // Measured at 600, with no room below.
    frameHeight(554); // The frame has since shrunk to its content.
    act(() => setFrameExtent(owner, 700));
    expect(sizes.at(-1)).toBe(554);
    act(() => setFrameExtent(owner, null));
  });
});
