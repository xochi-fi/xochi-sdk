import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getPublicClient } from "@wagmi/core";
import { useAccount, useConfig } from "wagmi";
import { getTokenInfoForChain } from "@xochi/client";
import { ERC5564_NATIVE_TOKEN } from "@xochi/signer";
import type { UseStealthClaimReturn } from "../../hooks/useStealthClaim.js";
import type { HeldPost } from "../../lib/heldMove/client.js";
import { heldDeps } from "../../lib/heldMove/deps.js";
import { markStealthClaim } from "../../lib/stealthClaimMarks.js";
import { clearSent, isSent, markSent } from "../../lib/stealthSent.js";
import type { QuoteRefusal } from "./stealth/copy.js";
import { sendQuote, type ReadyQuote, type StealthSendDeps } from "./stealth/quote.js";
import { formatAmount, stealthRows, type SendableRow, type TokenInfo } from "./stealth/rows.js";
import { StealthList } from "./stealth/StealthList.js";
import { StealthSendForm } from "./stealth/StealthSendForm.js";
import { StealthSendStatus, type SendScreen } from "./stealth/StealthSendStatus.js";
import { useRecipientDeps } from "./useSendRecipient.js";

export interface StealthFundsSendProps {
  claim: Pick<
    UseStealthClaimReturn,
    | "payments"
    | "settledPayments"
    | "held"
    | "arriving"
    | "getHeldKeys"
    | "authority"
    | "keysReady"
    | "hasScanned"
    | "scanError"
    | "preparePayout"
    | "confirmPayout"
    | "discardPayout"
  >;
  scan: () => void;
  scanning: boolean;
  onConnect?: () => void;
  onShare?: () => void;
  /** Test seam: the held-move transport (defaults to the Worker). */
  heldPost?: HeldPost;
}

type Screen =
  | { kind: "list" }
  | { kind: "form"; row: SendableRow }
  | (SendScreen & { row: SendableRow });

export function StealthFundsSend({
  claim,
  scan,
  scanning,
  onConnect,
  onShare,
  heldPost,
}: StealthFundsSendProps) {
  const config = useConfig();
  const { isConnected, address } = useAccount();
  const recipients = useRecipientDeps();
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [refusals, setRefusals] = useState<ReadonlyMap<string, QuoteRefusal>>(new Map());
  const [, setSentTick] = useState(0);
  const busy = useRef(false);
  const { getHeldKeys, preparePayout, confirmPayout, discardPayout, authority } = claim;

  const deps = useMemo<StealthSendDeps>(() => {
    const clientFor = (chainId: number) =>
      config.chains.some((chain) => chain.id === chainId)
        ? getPublicClient(config, { chainId })
        : undefined;
    return {
      held: heldDeps(clientFor, heldPost),
      heldKeys: getHeldKeys,
      payout: { preparePayout, confirmPayout, discardPayout },
    };
  }, [config, heldPost, getHeldKeys, preparePayout, confirmPayout, discardPayout]);

  const tokenInfo = useCallback(
    (token: string, chainId: number): TokenInfo | undefined => {
      if (token.toLowerCase() !== ERC5564_NATIVE_TOKEN) return getTokenInfoForChain(token, chainId);
      const chain = config.chains.find((chain) => chain.id === chainId);
      return (
        chain && { symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals }
      );
    },
    [config],
  );
  const rows = stealthRows({
    held: claim.held,
    payments: claim.payments,
    settled: claim.settledPayments,
    arriving: claim.arriving,
    tokenInfo,
  }).filter((row) => config.chains.some((chain) => chain.id === row.chainId));

  useLayoutEffect(() => {
    setScreen({ kind: "list" });
  }, [authority, address]);

  if (!isConnected || !address)
    return (
      <button type="button" className="submit-btn send-cta" onClick={onConnect}>
        Connect wallet
      </button>
    );

  const send = async (row: SendableRow, quote: ReadyQuote, label: string) => {
    if (busy.current || isSent(row.id)) return;
    busy.current = true;
    const amount = formatAmount(row.amount, row.info);
    markSent(row.id);
    setSentTick((n) => n + 1);
    setScreen({ kind: "sending", row, amount, offline: false });
    const outcome = await sendQuote(row, quote, deps).catch(() => ({ status: "offline" as const }));
    busy.current = false;
    if (outcome.status === "landed") {
      if (quote.route.kind === "plain" && !quote.route.target.own)
        markStealthClaim(quote.route.target.address);
      setScreen({
        kind: "sent",
        row,
        amount: formatAmount(quote.arrives, row.info),
        to: label,
        chainId: row.chainId,
        ...(outcome.txHash && { txHash: outcome.txHash }),
      });
    } else if (outcome.status === "reverted" || outcome.status === "failed") {
      clearSent(row.id);
      const fee = outcome.status === "reverted" ? outcome.feeCharged : 0n;
      setScreen({
        kind: "not_sent",
        row,
        ...(fee > 0n && { feeTaken: formatAmount(fee, row.info) }),
      });
    } else {
      setScreen({ kind: "sending", row, amount, offline: outcome.status === "offline" });
    }
  };

  if (screen.kind === "form")
    return (
      <StealthSendForm
        key={screen.row.id}
        row={screen.row}
        wallet={address}
        recipients={recipients}
        deps={deps}
        onBack={() => setScreen({ kind: "list" })}
        onRefusal={(refusal) => setRefusals((map) => new Map(map).set(screen.row.id, refusal))}
        onSend={(quote, label) => void send(screen.row, quote, label)}
      />
    );
  if (screen.kind !== "list")
    return (
      <StealthSendStatus
        screen={screen}
        onBack={() => setScreen({ kind: "list" })}
        onRetry={() => setScreen({ kind: "form", row: screen.row })}
      />
    );
  return (
    <StealthList
      rows={rows}
      locked={!claim.keysReady || !claim.hasScanned}
      scanning={scanning}
      sent={(row) => isSent(row.id)}
      refusals={refusals}
      error={claim.scanError}
      onUnlock={scan}
      onShare={onShare}
      onSend={(row) => setScreen({ kind: "form", row })}
    />
  );
}
