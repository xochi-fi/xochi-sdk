import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BalanceGraph, balanceGraphPath } from "./BalanceGraph.js";

describe("balanceGraphPath", () => {
  it("draws a flat honest placeholder without history", () => {
    expect(balanceGraphPath([])).toBe("M0 28 H400");
  });

  it("spans the chart and maps higher values upward", () => {
    expect(
      balanceGraphPath([
        { timestamp: 100, value: 10 },
        { timestamp: 200, value: 20 },
      ]),
    ).toBe("M0.00 53.00 L400.00 3.00");
  });
});

describe("BalanceGraph", () => {
  const points = [
    { timestamp: 100, value: 10 },
    { timestamp: 200, value: 20 },
  ];
  const render = (change: number | null, series = points) =>
    renderToStaticMarkup(
      createElement(BalanceGraph, {
        points: series,
        range: "1d",
        change,
        loading: false,
        error: false,
      }),
    );

  it.each([
    [1.5, "overview-graph overview-graph--up"],
    [0, "overview-graph overview-graph--up"],
    [-0.4, "overview-graph overview-graph--down"],
    [null, "overview-graph"],
  ])("colours the line by the trend (change %s)", (change, className) => {
    expect(render(change)).toContain(`class="${className}"`);
  });

  it("fills the area with a gradient fading from the line's colour", () => {
    const html = render(1.5);
    const id = /<linearGradient id="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeDefined();
    expect(html).toContain('stop-color="currentColor" stop-opacity="0.22"');
    expect(html).toContain('stop-color="currentColor" stop-opacity="0"');
    expect(html).toContain(`fill="url(#${id})"`);
  });

  it("draws no fill or gradient for fewer than two points", () => {
    const html = render(null, points.slice(0, 1));
    expect(html).not.toContain("linearGradient");
    expect(html).not.toContain("overview-graph__fill");
  });
});
