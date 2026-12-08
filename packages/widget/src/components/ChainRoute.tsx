/**
 * Candidate D's Activity route (`look: "candidate-d"`, staging only; classic
 * keeps its chain codes): the source and destination as the widget's chain
 * logos with an arrow between, in place of capital codes ("BASE → ARB").
 *
 * The full names are the words: hidden text in the row ("Base to Arbitrum")
 * makes them part of the row button's accessible name, and the shared tip
 * (`SharedTip.tsx`, the Trust row's) shows "Base → Arbitrum" on hover, on a
 * tap of the route, and when the row takes keyboard focus. The route is
 * inside the row's own toggle button, so it is not a control of its own: a
 * tap on it shows the names without opening the row, and its tap area is
 * 44 px tall (a strip past the line, candidate-d/other.css).
 *
 * `ActivityTips` is the tip's root: it wraps the feed (the tip sits beside
 * the feed's live region, never inside it).
 */

import { useRef, type ReactNode } from "react";

import { useSharedTip } from "../credential/SharedTip.js";

export interface RouteEnd {
  /** The full name: "Arbitrum", "zk.money", "@alice on zk.money". */
  name: string;
  /** The chain's logo; without one the name is shown instead. */
  icon?: string;
}

/** The route as words, for the tip and the accessible name. */
export const routeWords = (from: RouteEnd, to: RouteEnd, joiner: string): string =>
  `${from.name}${joiner}${to.name}`;

function Mark({ end }: { end: RouteEnd }) {
  return end.icon ? (
    <img src={end.icon} alt="" className="activity-chain-mark" draggable={false} />
  ) : (
    <span className="activity-chain-name" aria-hidden="true">
      {end.name}
    </span>
  );
}

export function ChainRoute({
  from,
  to,
  children,
}: {
  from: RouteEnd;
  to: RouteEnd;
  /** After the destination (the payout mode for zk.money). */
  children?: ReactNode;
}) {
  // A touch tap on the route shows its names; it must not also open the row.
  const touch = useRef(false);
  return (
    <span
      className="activity-chain-route activity-chain-route--marks"
      data-tip={routeWords(from, to, " → ")}
      data-tip-touch="on"
      data-tip-host-focus="on"
      onPointerDown={(event) => {
        touch.current = event.pointerType === "touch";
      }}
      onClick={(event) => {
        if (touch.current) event.stopPropagation();
        touch.current = false;
      }}
    >
      <Mark end={from} />
      <span className="chain-arrow" aria-hidden="true">
        →
      </span>
      <Mark end={to} />
      <span className="sr-only">{routeWords(from, to, " to ")}</span>
      {children}
    </span>
  );
}

/** The shared tip's root for the feed: hover, focus and tap tips for its routes. */
export function ActivityTips({ children }: { children: ReactNode }) {
  const tip = useSharedTip(true);
  return (
    <div ref={tip.rootRef} className="activity-tips">
      {children}
      {tip.element}
    </div>
  );
}
