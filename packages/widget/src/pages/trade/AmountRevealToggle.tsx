import type { AmountFit } from "./useAmountFit.js";

/**
 * The reveal toggle for an amount truncated at the floor size. Rendered beside
 * the field label only while there is something to reveal (or to hide again),
 * so a short amount carries no extra control.
 */
export function AmountRevealToggle({
  fit,
  controls,
}: {
  fit: Pick<AmountFit, "truncated" | "expanded" | "toggle">;
  controls: string;
}) {
  if (!fit.truncated && !fit.expanded) return null;
  return (
    <button
      type="button"
      className="amount-reveal"
      aria-expanded={fit.expanded}
      aria-controls={controls}
      onClick={fit.toggle}
    >
      {fit.expanded ? "Show less" : "Show all"}
    </button>
  );
}
