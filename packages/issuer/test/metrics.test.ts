import { describe, expect, it } from "vitest";

import { Metrics } from "../src/metrics.ts";
import { isNonceRace } from "../src/publisher.ts";

describe("metrics", () => {
  it("renders counters with labels and gauges in Prometheus text", () => {
    const metrics = new Metrics();
    metrics.set("xochi_issuer_max_holders", 5);
    metrics.set("xochi_issuer_holders", 5);
    metrics.increment("xochi_issuer_capacity_refusals_total");
    metrics.increment("xochi_issuer_rate_limited_total", { scope: "rejects" });
    metrics.increment("xochi_issuer_rate_limited_total", { scope: "rejects" });
    const text = metrics.render();
    expect(text).toContain("# TYPE xochi_issuer_holders gauge\nxochi_issuer_holders 5\n");
    expect(text).toContain("xochi_issuer_capacity_refusals_total 1\n");
    expect(text).toContain('xochi_issuer_rate_limited_total{scope="rejects"} 2\n');
    expect(text).toContain("xochi_issuer_capacity_full 0\n");
  });
});

describe("publish race classification", () => {
  it("treats node answers that mean the nonce is taken as races", () => {
    for (const message of [
      "nonce too low: next nonce 5, tx nonce 4",
      "already known",
      "transaction already imported",
      "replacement transaction underpriced",
    ]) {
      expect(isNonceRace(new Error("send failed", { cause: new Error(message) }))).toBe(true);
    }
    expect(isNonceRace(new Error("execution reverted: CredentialRootAlreadyPublished"))).toBe(
      false,
    );
  });
});
