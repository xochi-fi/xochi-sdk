import { describe, expect, it } from "vitest";

import {
  portfolioHistoryUrl,
  portfolioValueSeries,
  type PortfolioHistoryResponse,
} from "./usePortfolioHistory.js";

describe("portfolioValueSeries", () => {
  const history: PortfolioHistoryResponse = {
    range: "1d",
    points: {
      USDC: [
        [100, 1],
        [200, 1.01],
      ],
      ETH: [
        [100, 2_000],
        [200, 2_100],
      ],
    },
  };

  it("prices current holdings at each historical print, including WETH as ETH", () => {
    expect(
      portfolioValueSeries(
        [
          { symbol: "USDC", amount: 10 },
          { symbol: "WETH", amount: 0.5 },
        ],
        history,
      ),
    ).toEqual([
      { timestamp: 100, value: 1_010 },
      { timestamp: 200, value: 1_060.1 },
    ]);
  });

  it("leaves unpriced holdings out instead of assuming a peg", () => {
    expect(portfolioValueSeries([{ symbol: "UNKNOWN", amount: 500 }], history)).toEqual([]);
  });

  it("never puts an address or holdings in the shared history URL", () => {
    const url = portfolioHistoryUrl("https://api.xochi.test", "1w");
    expect(url).toBe("https://api.xochi.test/api/prices/history?range=1w");
    expect(url).not.toContain("0x");
    expect(url).not.toContain("symbol");
  });
});
