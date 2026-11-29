import { useId, useState } from "react";
import type { RampDirection } from "@xochi/client";
import { InfoButton } from "../../components/InfoButton.js";
import { rampFacts } from "./model.js";

const summaries = {
  onramp: "Public onchain. Seller sees your name and payment info.",
  offramp: "Your own account only. Deposit is public.",
} satisfies Record<RampDirection, string>;

export function RampFacts({
  direction,
  id,
  hidden,
}: {
  direction: RampDirection;
  id?: string;
  hidden?: boolean;
}) {
  return (
    <ul id={id} hidden={hidden} className="ramp-facts__list">
      {rampFacts(direction).map((fact) => (
        <li key={fact}>{fact}</li>
      ))}
    </ul>
  );
}

export function RampDisclosure({ direction }: { direction: RampDirection }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="ramp-facts" aria-label="Disclosures">
      <div className="ramp-facts__summary">
        <span>{summaries[direction]}</span>
        <InfoButton
          label={direction === "onramp" ? "Buy disclosures" : "Cash out disclosures"}
          controls={id}
          expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        />
      </div>
      <RampFacts id={id} direction={direction} hidden={!expanded} />
    </section>
  );
}

/**
 * Consent on one line: the checkbox, and a "Terms" toggle that expands the full
 * disclosures (plus any flow-specific `extra` item) right below it. The list is
 * always in the DOM and named by the checkbox's aria-describedby, so assistive
 * tech hears every fact before consenting even while it is collapsed.
 */
export function RampConsent({
  direction,
  label,
  checked,
  disabled,
  onChange,
  extra,
}: {
  direction: RampDirection;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  extra?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="ramp-consent">
      <div className="ramp-consent__row">
        <label className="send-check">
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-describedby={id}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{label}</span>
        </label>
        <button
          type="button"
          className="ramp-consent__terms"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
        >
          Terms
        </button>
      </div>
      <ul id={id} hidden={!open} className="ramp-facts__list">
        {extra && <li>{extra}</li>}
        {rampFacts(direction).map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
    </div>
  );
}
