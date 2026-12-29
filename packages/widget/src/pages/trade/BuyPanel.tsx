/**
 * BuyPanel
 *
 * Trade's Buy mode (API `onramp`): buying Base USDC with fiat through Peer.
 * Shows live Peer rail availability (ramp/availability); only a fresh
 * `available` offer can be chosen, and choosing one starts nothing yet.
 *
 * A purchase that no live runtime owns (after a reload, or a return from Peer
 * into a fresh view) is resumed first, from its sanitized local summary. While
 * this wallet has a submitted purchase that has not settled, no rail can be
 * chosen: another transfer must not start beside it. A purchase that was never
 * submitted is not stored (ramp/recovery/summaries) and blocks nothing, so it
 * cannot leave Buy with no way forward. Inside an iframe, no rail
 * is offered until a current host has pinned the origin (lib/rampHostGate);
 * the resume view above stays regardless.
 */

import { useEffect, useState } from "react";
import { useAccount, useWalletClient, usePublicClient, useSwitchChain } from "wagmi";
import { BuyOnramp } from "../../ramp/peer/BuyOnramp.js";
import { readPeerBuyHandoff } from "../../ramp/peer/buyHandoff.js";
import { RampRails } from "../../ramp/availability/RampRails.js";
import { ResumeOnramp } from "../../ramp/recovery/ResumeOnramp.js";
import {
  rampOperationLive,
  summaryBlocksNewPurchase,
  summaryResolved,
} from "../../ramp/recovery/summaries.js";
import { useRampSummaries } from "../../hooks/useRampSummaries.js";
import { RAMP_HOST_GATE_COPY, useRampHostGate } from "../../lib/rampHostGate.js";
import { useDiagOnce } from "../../lib/diagnostics.js";
import { isUserRejection } from "../../lib/eip712.js";

interface BuyPanelProps {
  /** Whether Buy is the visible mode; a hidden panel reads nothing from Peer. */
  active: boolean;
  fiatCurrency?: string;
  onConnectRequest?: () => void;
}

export function BuyPanel({ active, fiatCurrency, onConnectRequest }: BuyPanelProps) {
  const { address, chainId } = useAccount();
  const { switchChain, isPending, error: switchError } = useSwitchChain();
  const { data: wallet } = useWalletClient();
  const publicClient = usePublicClient({ chainId: 8453 });
  const summaries = useRampSummaries();
  const me = address?.toLowerCase();
  const [pinned, setPinned] = useState<string>();
  const [draft] = useState(readPeerBuyHandoff);
  const gate = useRampHostGate();
  // One reopened from Activity waits for the purchase under way below: resuming
  // it now would unmount that one mid-payment.
  const underWay = summaries.some((row) => rampOperationLive(row.operation_id));
  const waiting = underWay ? [] : summaries.filter((row) => !summaryResolved(row));
  const candidate = waiting.find((row) => row.wallet === me) ?? waiting[0];
  const kept = summaries.find((row) => row.operation_id === pinned && !row.abandoned);
  const resume = kept ?? candidate;
  useEffect(() => {
    // Keep a resumed purchase on screen through its terminal state until dismissed.
    if (!kept && candidate?.operation_id !== pinned) setPinned(candidate?.operation_id);
  }, [kept, candidate, pinned]);
  // Only this wallet's submitted, unresolved purchase holds new ones back.
  // It may wait behind a finished one still on screen.
  const blocked = [resume, candidate].some(
    (row) => row !== undefined && row.wallet === me && summaryBlocksNewPurchase(row),
  );

  useDiagOnce(
    active && switchError
      ? {
          flow: "wallet",
          stage: "switch_chain",
          code: isUserRejection(switchError) ? "wallet_rejected" : "wrong_chain",
          chainId: 8453,
        }
      : null,
  );
  useDiagOnce(
    !active
      ? null
      : blocked
        ? { kind: "stuck", flow: "buy", stage: "resume", code: "blocked_by_pending" }
        : gate !== "ready"
          ? { kind: "stuck", flow: "buy", stage: "rails", code: `host_${gate}` }
          : null,
  );

  return (
    <div className="send-card">
      <h2 className="sr-only">Buy</h2>
      {address && chainId !== 8453 && (
        <button type="button" disabled={isPending} onClick={() => switchChain({ chainId: 8453 })}>
          Switch to Base
        </button>
      )}
      {resume && (
        <ResumeOnramp
          key={`${resume.operation_id}:${me ?? ""}`}
          summary={resume}
          connected={address}
          wallet={chainId === 8453 ? wallet : undefined}
          publicClient={publicClient}
          onDone={() => setPinned(undefined)}
          visible={active}
        />
      )}
      {blocked ? (
        <p className="ramp-resume__blocked">Finish the purchase above first</p>
      ) : gate !== "ready" ? (
        <p className="ramp-resume__blocked" role="status">
          {RAMP_HOST_GATE_COPY[gate]}
        </p>
      ) : (
        <RampRails
          direction="onramp"
          account={address}
          fiatCurrency={fiatCurrency}
          draft={draft}
          active={active}
          onConnectRequest={onConnectRequest}
          renderSelected={(intent, offer, lock, renew) => (
            <BuyOnramp
              key={offer.capability_revision}
              intent={intent}
              offer={offer}
              wallet={chainId === 8453 ? wallet : undefined}
              publicClient={publicClient}
              connected={address}
              onSubmit={() => lock()}
              onReset={() => lock(false)}
              onStale={renew}
            />
          )}
        />
      )}
    </div>
  );
}
