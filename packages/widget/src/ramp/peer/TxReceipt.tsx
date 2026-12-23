/**
 * TxReceipt
 *
 * The public Base transaction behind a ramp step, as a link the user can open
 * and share: the proof that something happened on-chain. Only a transaction
 * hash is ever shown here (never an intent hash or a provider handle).
 */

import { checkedAddress } from "../../utils/format.js";
import { getExplorerTxUrl } from "@xochi/client";

const BASE_CHAIN_ID = 8453;

/** The transaction's Basescan page; undefined for anything but a hash. */
export function baseTxUrl(hash: string): string | undefined {
  return /^0x[0-9a-fA-F]{64}$/.test(hash) ? getExplorerTxUrl(BASE_CHAIN_ID, hash) : undefined;
}

export function TxReceipt({ hash, label }: { hash: string; label: string }) {
  const href = baseTxUrl(hash);
  if (!href) return null;
  return (
    <p className="send-note ramp-receipt__tx">
      {`${label}: `}
      <a href={href} target="_blank" rel="noopener noreferrer" title={hash}>
        <span aria-hidden="true">{checkedAddress(hash)}</span>
        <span className="sr-only">{`${hash}, view on Basescan`}</span>
      </a>
    </p>
  );
}
