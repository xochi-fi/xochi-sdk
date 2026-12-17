import { describe, expect, it } from "vitest";

import { balanceGraphPath } from "./BalanceGraph.js";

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
