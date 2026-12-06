/**
 * Prometheus text metrics (`GET /metrics`): counts and gauges only, no
 * addresses, IPs or roots. Holder capacity is the one operators must watch:
 * `xochi_issuer_holders` against `xochi_issuer_max_holders`, and
 * `xochi_issuer_capacity_refusals_total` (new holders refused while full).
 */

type Labels = Record<string, string>;

function key(name: string, labels: Labels): string {
  const parts = Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, value]) => `${label}="${value}"`);
  return parts.length === 0 ? name : `${name}{${parts.join(",")}}`;
}

export class Metrics {
  private readonly counters = new Map<string, number>();
  private readonly gauges = new Map<string, number>();
  private readonly help = new Map<string, [string, "counter" | "gauge"]>();

  constructor() {
    this.describe(
      "xochi_issuer_requests_total",
      "counter",
      "POST /credentials and /compliance-signals answers by status",
    );
    this.describe("xochi_issuer_rate_limited_total", "counter", "429 answers by budget");
    this.describe(
      "xochi_issuer_capacity_refusals_total",
      "counter",
      "New holders refused at capacity",
    );
    this.describe(
      "xochi_issuer_holders_reclaimed_total",
      "counter",
      "Unproven or expired holders dropped",
    );
    this.describe("xochi_issuer_publications_total", "counter", "Roots published");
    this.describe(
      "xochi_issuer_signal_requests_total",
      "counter",
      "Compliance-signal requests past the budgets, by outcome (signed, provider_unavailable)",
    );
    this.describe("xochi_issuer_holders", "gauge", "Credentials in the current issuance");
    this.describe("xochi_issuer_max_holders", "gauge", "ISSUER_MAX_HOLDERS");
    this.describe("xochi_issuer_capacity_full", "gauge", "1 while new holders are refused");
  }

  private describe(name: string, type: "counter" | "gauge", help: string): void {
    this.help.set(name, [help, type]);
  }

  increment(name: string, labels: Labels = {}): void {
    const metric = key(name, labels);
    this.counters.set(metric, (this.counters.get(metric) ?? 0) + 1);
  }

  set(name: string, value: number): void {
    this.gauges.set(name, value);
  }

  get(name: string, labels: Labels = {}): number {
    const metric = key(name, labels);
    return this.counters.get(metric) ?? this.gauges.get(metric) ?? 0;
  }

  render(): string {
    const lines: string[] = [];
    for (const [name, [help, type]] of this.help) {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
      const source = type === "counter" ? this.counters : this.gauges;
      const samples = [...source].filter(
        ([metric]) => metric === name || metric.startsWith(`${name}{`),
      );
      if (samples.length === 0 && type === "gauge") lines.push(`${name} 0`);
      for (const [metric, value] of samples) lines.push(`${metric} ${String(value)}`);
    }
    return `${lines.join("\n")}\n`;
  }
}
