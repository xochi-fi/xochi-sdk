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
 * What holding accepts, on one line, with the full disclosures behind its (i)
 * ("Terms"), so the review never grows or scrolls on a phone. The list stays
 * in the DOM under `id`, so the hold button's aria-describedby reads every
 * fact before the action.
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
  return (
    <div className="ramp-consent">
      <div className="ramp-consent__row">
        <p id={acceptsId} className="send-note ramp-consent__accepts">
          {accepts}
        </p>
        <InfoPopover label="Terms" className="ramp-consent__terms">
          {/* A phone shows the accepts line only here, beside the hold (phone.css). */}
          <p className="ramp-consent__accepts-copy" aria-hidden="true">
            {accepts}
          </p>
          <p>{summaries[direction]}</p>
          <RampFacts direction={direction} id={id} />
        </InfoPopover>
      </div>
    </div>
  );
}
