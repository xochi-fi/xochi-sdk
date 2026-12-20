/**
 * TxReceipt
 *
 * The public Base transaction behind a ramp step, as a link the user can open
 * and share: the proof that something happened on-chain. Only a transaction
 * hash is ever shown here (never an intent hash or a provider handle).
 */

import { getExplorerTxUrl } from "@xochi/client";

const BASE_CHAIN_ID = 8453;
const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

export function TxReceipt({ hash, label }: { hash: string; label: string }) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return null;
  const href = getExplorerTxUrl(BASE_CHAIN_ID, hash);
  return (
    <p className="send-note ramp-receipt__tx">
      {`${label}: `}
      <a href={href} target="_blank" rel="noopener noreferrer" title={hash}>
        <span aria-hidden="true">{short(hash)}</span>
        <span className="sr-only">{`${hash}, view on Basescan`}</span>
      </a>
    </p>
  );
}
