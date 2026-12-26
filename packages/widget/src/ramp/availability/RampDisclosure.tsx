import type { ReactNode } from "react";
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
 * ("Terms"), then the hold itself (`children`). The list stays in the DOM under
 * `id`, so the hold button's aria-describedby reads every fact before the
 * action. On a phone (Candidate D, phone.css) the accepts line is read, not
 * shown: `short` (where the USDC goes) is shown instead, and the (i) sits
 * beside the hold, its popover opening upward with the accepts line on top.
 */
export function RampTerms({
  direction,
  id,
  acceptsId,
  accepts,
  short,
  details,
  children,
}: {
  direction: RampDirection;
  /** The list's id, named by the hold button's aria-describedby. */
  id?: string;
  /** The `accepts` line's id, named by the hold button's aria-describedby too. */
  acceptsId?: string;
  /** What holding accepts, e.g. "Holding accepts the quote and terms."; absent before a hold. */
  accepts?: string;
  /** The part a phone keeps on screen, e.g. "To 0x1234…5678". */
  short?: string;
  /** What only this flow discloses, after the shared list. */
  details?: ReactNode;
  /** The hold and any action beside it. */
  children?: ReactNode;
}) {
  return (
    <div className={`ramp-consent${accepts ? "" : " ramp-consent--beside"}`}>
      <div className="ramp-consent__row">
        {accepts && (
          <p id={acceptsId} className="send-note ramp-consent__accepts">
            {accepts}
          </p>
        )}
        {short !== undefined && (
          <p className="send-note ramp-consent__short" aria-hidden="true">
            {short}
          </p>
        )}
        <InfoPopover
          label="Terms"
          className="ramp-consent__terms"
          align="end"
          extendsFrame={details !== undefined}
        >
          {/* Shown only where the accepts line is not (phone.css). */}
          {accepts && (
            <p className="ramp-consent__accepts-copy" aria-hidden="true">
              {accepts}
            </p>
          )}
          <p>{summaries[direction]}</p>
          <RampFacts direction={direction} id={id} />
          {details}
        </InfoPopover>
      </div>
      {children}
    </div>
  );
}
