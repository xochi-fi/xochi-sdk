import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getPublicClient } from "@wagmi/core";
import { useAccount, useConfig } from "wagmi";
import { getTokenInfoForChain } from "@xochi/client";
import { ERC5564_NATIVE_TOKEN } from "@xochi/signer";
import type { UseStealthClaimReturn } from "../../hooks/useStealthClaim.js";
import type { HeldPost } from "../../lib/heldMove/client.js";
import { HELD_MOVE_OFF, type HeldMoveFlags } from "../../lib/heldMove/capabilities.js";
import { heldDeps, pendingReads } from "../../lib/heldMove/deps.js";
import { sentRecordFor, sentSettled } from "../../lib/heldMove/pending.js";
import { markStealthClaim } from "../../lib/stealthClaimMarks.js";
import {
  clearSent,
  isDust,
  isSent,
  markDust,
  markSent,
  sentRecord,
} from "../../lib/stealthSent.js";
import type { QuoteRefusal } from "./stealth/copy.js";
import { sendQuote, type ReadyQuote, type StealthSendDeps } from "./stealth/quote.js";
import {
  formatAmount,
  stealthRows,
  type SendableRow,
  type StealthRow,
  type TokenInfo,
} from "./stealth/rows.js";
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
  /** Riddler's held-move flags from `/capabilities` (all off until set). */
  flags?: HeldMoveFlags;
  /** Test seam: the held-move transport (defaults to the Worker). */
  heldPost?: HeldPost;
}

const SETTLE_MS = 30_000;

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
  flags = HELD_MOVE_OFF,
  heldPost,
}: StealthFundsSendProps) {
  const config = useConfig();
  const { isConnected, address } = useAccount();
  const recipients = useRecipientDeps();
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [refusals, setRefusals] = useState<ReadonlyMap<string, QuoteRefusal>>(new Map());
  const [sentTick, setSentTick] = useState(0);
  const [feeHints, setFeeHints] = useState<ReadonlyMap<string, bigint>>(new Map());
  const [balances, setBalances] = useState<ReadonlyMap<string, bigint>>(new Map());
  const busy = useRef(false);
  const { getHeldKeys, preparePayout, confirmPayout, discardPayout, authority } = claim;

  const clientFor = useCallback(
    (chainId: number) =>
      config.chains.some((chain) => chain.id === chainId)
        ? getPublicClient(config, { chainId })
        : undefined,
    [config],
  );
  const reads = useMemo(() => pendingReads(clientFor), [clientFor]);
  const deps = useMemo<StealthSendDeps>(
    () => ({
      held: heldDeps(clientFor, heldPost),
      heldKeys: getHeldKeys,
      payout: { preparePayout, confirmPayout, discardPayout },
      flags,
    }),
    [clientFor, heldPost, getHeldKeys, preparePayout, confirmPayout, discardPayout, flags],
  );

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
  }).flatMap((row) => {
    if (!config.chains.some((chain) => chain.id === row.chainId)) return [];
    const balance = row.kind === "held" ? balances.get(row.id) : undefined;
    if (balance === undefined) return [row];
    return balance > 0n ? [{ ...row, amount: balance }] : [];
  });

  const settle = useCallback(
    async (row: SendableRow) => {
      if (row.kind !== "held") return;
      const record = sentRecord(row.id);
      if (!record) return;
      const result = await sentSettled(record, row.held, reads).catch(() => null);
      if (!result?.settled) return;
      clearSent(row.id);
      if (result.balance > 0n && result.balance < row.held.amount) markDust(row.id);
      setBalances((map) => new Map(map).set(row.id, result.balance));
      setSentTick((n) => n + 1);
    },
    [reads],
  );
  const watched = rows.filter((row) => row.kind === "held" && isSent(row.id));
  const watchKey = watched.map((row) => row.id).join(",");
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  useEffect(() => {
    if (!watchKey || screen.kind !== "list") return;
    const check = () => {
      for (const row of watchedRef.current) if (row.kind !== "arriving") void settle(row);
    };
    check();
    const timer = setInterval(check, SETTLE_MS);
    return () => clearInterval(timer);
  }, [watchKey, screen.kind, settle, sentTick]);

  const tooSmall = (row: StealthRow) => {
    if (row.kind !== "held") return false;
    const hint = feeHints.get(`${row.chainId}:${row.token.toLowerCase()}`);
    return isDust(row.id) || (hint !== undefined && hint * 20n > row.amount);
  };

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
    markSent(
      row.id,
      quote.kind === "held"
        ? sentRecordFor(quote.held.prepared, quote.held.expectation.balance)
        : {},
    );
    setSentTick((n) => n + 1);
    setScreen({ kind: "sending", row, amount, offline: false });
    const outcome = await sendQuote(row, quote, deps).catch(() => ({ status: "offline" as const }));
    busy.current = false;
    if (outcome.status === "landed") {
      if (quote.route.kind === "plain" && !quote.route.target.own)
        markStealthClaim(quote.route.target.address);
      if (quote.kind === "held" && row.kind === "held") {
        if (quote.held.prepared.mode === "self_pay") markDust(row.id);
        else clearSent(row.id);
        void reads
          .balance(row.held)
          .then((balance) => setBalances((map) => new Map(map).set(row.id, balance)))
          .catch(() => undefined);
      }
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
        onQuote={(quote) => {
          if (quote.kind !== "held" || quote.fee === 0n) return;
          const key = `${screen.row.chainId}:${screen.row.token.toLowerCase()}`;
          setFeeHints((map) =>
            map.get(key) === quote.fee ? map : new Map(map).set(key, quote.fee),
          );
        }}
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
      tooSmall={tooSmall}
      blocked={(row) => row.kind === "held" && !flags.heldMove}
      refusals={refusals}
      error={claim.scanError}
      onUnlock={scan}
      onShare={onShare}
      onSend={(row) => setScreen({ kind: "form", row })}
    />
  );
}
