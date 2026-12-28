import type { ReactNode } from "react";
import ENS_MARK from "../../assets/names/ens.svg";
import GNS_MARK from "../../assets/names/gns.svg";
import WNS_MARK from "../../assets/names/wns.svg";
import { AZTEC_ICON } from "../../assets/chains/index.js";
import { modeIcon } from "../../components/SettlementIcons.js";

/** What To may take, by the kinds `classifyRecipientInput` reads, as a user would name them. */
const NAMES = {
  ens: ["ENS", <img src={ENS_MARK} alt="" />],
  wns: [".wei", <img src={WNS_MARK} alt="" />],
  gns: [".gwei", <img src={GNS_MARK} alt="" />],
  zkmoney: ["zk.money", <img src={AZTEC_ICON} alt="" />],
  stealth_meta: ["Stealth address", modeIcon("Stealth")],
} satisfies Record<string, [string, ReactNode]>;
export type NameKind = keyof typeof NAMES;

/**
 * The marks alone, no tab stop. Their names describe the field, once, and open
 * above the line while the empty field has focus or a mouse is on the marks.
 */
export function NameMarks({ kinds, id }: { kinds: readonly NameKind[]; id: string }) {
  const mark = (kind: NameKind) => (
    <span key={kind} className="send-name" data-kind={kind} aria-hidden="true">
      {NAMES[kind][1]}
    </span>
  );
  return (
    <span className="send-names">
      {kinds.map(mark)}
      <span className="send-names__note" id={id} aria-hidden="true">
        {kinds.map((kind) => (
          <span key={kind}>
            {mark(kind)} {NAMES[kind][0]}{" "}
          </span>
        ))}
      </span>
    </span>
  );
}
