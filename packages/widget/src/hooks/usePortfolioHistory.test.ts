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

  // The staging endpoint's real shape: each symbol prints on its own clock,
  // seconds apart, and a thin market skips hours. Summing by exact timestamp
  // drew partial portfolios (USDG alone, then ETH alone) as a sawtooth to the
  // floor and turned a flat day into +12.30%.
  const jittered: PortfolioHistoryResponse = {
    range: "1d",
    points: {
      USDG: [
        [1_000, 1],
        [4_600, 1],
        [8_200, 1],
        [11_800, 1],
      ],
      ETH: [
        [1_011, 2_000],
        [4_605, 2_010],
        [8_211, 2_020],
        [11_790, 2_030],
      ],
      RAXOL: [
        [4_598, 0.001],
        [11_801, 0.002],
      ],
    },
  };

  it("values every held symbol at one instant when their prints are seconds apart", () => {
    const series = portfolioValueSeries(
      [
        { symbol: "USDG", amount: 1_000 },
        { symbol: "ETH", amount: 0.05 },
      ],
      jittered,
    );
    expect(series.map(({ timestamp }) => timestamp)).toEqual([1_011, 4_605, 8_211, 11_800]);
    expect(series.map(({ value }) => value)).toEqual([1_100, 1_100.5, 1_101, 1_101.5]);
  });

  it("carries a missed print forward and holds a late series at its first price", () => {
    const series = portfolioValueSeries([{ symbol: "RAXOL", amount: 1_000 }], jittered);
    expect(series).toEqual([
      { timestamp: 4_598, value: 1 },
      { timestamp: 11_801, value: 2 },
    ]);
    const mixed = portfolioValueSeries(
      [
        { symbol: "USDG", amount: 10 },
        { symbol: "RAXOL", amount: 1_000 },
      ],
      jittered,
    );
    expect(mixed.map(({ value }) => value)).toEqual([11, 11, 11, 12]);
  });

  it("keeps single prints apart when no series has a spacing to measure", () => {
    const series = portfolioValueSeries(
      [
        { symbol: "USDC", amount: 10 },
        { symbol: "ETH", amount: 0.01 },
      ],
      {
        range: "1d",
        points: {
          USDC: [[100, 1]],
          ETH: [[105, 2_000]],
        },
      },
    );
    expect(series).toEqual([
      { timestamp: 100, value: 30 },
      { timestamp: 105, value: 30 },
    ]);
  });

  it("skips zero prices rather than plotting them as a crash", () => {
    const series = portfolioValueSeries([{ symbol: "USDC", amount: 10 }], {
      range: "1d",
      points: {
        USDC: [
          [100, 1],
          [200, 0],
          [300, 1],
        ],
      },
    });
    expect(series.map(({ value }) => value)).toEqual([10, 10]);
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
