import { useId, useState } from "react";
import type { RampDirection } from "@xochi/client";
import { InfoPopover } from "../../components/InfoPopover.js";
import { rampFacts } from "./model.js";

const summaries = {
  onramp: "Your name is tied to this wallet",
  offramp: "Your name is tied to this wallet",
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

export const RAMP_PRIVACY_SUMMARY = summaries;

/** The facts before any choice, behind one (i): the summary line, then the list. */
export function RampDisclosure({ direction }: { direction: RampDirection }) {
  return (
    <section className="ramp-facts" aria-label="Disclosures">
      <InfoPopover label={direction === "onramp" ? "Buy disclosures" : "Cash out disclosures"}>
        <p>{summaries[direction]}</p>
        <RampFacts direction={direction} />
      </InfoPopover>
    </section>
  );
}

/**
 * Consent on one line: the checkbox, and a "Terms" toggle that expands the full
 * disclosures right below it. The list is always in the DOM and named by the
 * checkbox's aria-describedby, so assistive tech hears every fact before
 * consenting even while it is collapsed.
 */
export function RampConsent({
  direction,
  label,
  checked,
  disabled,
  onChange,
}: {
  direction: RampDirection;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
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
        {rampFacts(direction).map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * What holding accepts, on one line, with the same "Terms" toggle as consent
 * had: the full disclosures, always in the DOM under `id`, so the hold
 * button's aria-describedby reads every fact before the action.
 */
export function RampTerms({
  direction,
  id,
  acceptsId,
  accepts,
}: {
  direction: RampDirection;
  /** The list's id, named by the hold button's aria-describedby. */
  id: string;
  /** The `accepts` line's id, named by the hold button's aria-describedby too. */
  acceptsId?: string;
  /** What holding accepts, e.g. "Holding accepts the quote and terms." */
  accepts: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ramp-consent">
      <div className="ramp-consent__row">
        <p id={acceptsId} className="send-note ramp-consent__accepts">
          {accepts}
        </p>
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
        {rampFacts(direction).map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
    </div>
  );
}
