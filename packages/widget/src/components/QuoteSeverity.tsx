import { SEVERITY_GLYPH } from "../lib/glyphs.js";
import { formatCostPct, type CostSeverity } from "../lib/priceImpact.js";

/**
 * The non-colour cue for a graded figure. Warning: a visible "!" plus a spoken
 * word. Severe: a visible "!!" plus the visible word "High". Colour alone never
 * carries severity.
 */
export function SeverityMark({
  severity,
  showWarning = false,
}: {
  severity: CostSeverity;
  showWarning?: boolean;
}) {
  if (severity === "normal") return null;
  return (
    <span className="quote-severity">
      <span aria-hidden="true">{SEVERITY_GLYPH[severity]} </span>
      {severity === "severe" ? (
        "High: "
      ) : (
        <span className={showWarning ? undefined : "sr-only"}>Warning: </span>
      )}
    </span>
  );
}

export function MarketImpact({ bps }: { bps?: number }) {
  if (bps === undefined || !Number.isSafeInteger(bps)) return null;
  const severity = bps >= 300 ? "severe" : bps >= 100 ? "warning" : "normal";
  return (
    <p className={severity === "normal" ? "quote-meta" : `quote-gap ${severity}`}>
      <SeverityMark severity={severity} showWarning />
      Market impact {formatCostPct(bps)}
    </p>
  );
}
