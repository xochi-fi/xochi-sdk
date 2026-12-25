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
import type { HeldPayment } from "../../lib/restealth.js";
import { markStealthClaim } from "../../lib/stealthClaimMarks.js";
import {
  clearSent,
  isDust,
  isSent,
  markDust,
  markSent,
  sentRecord,
} from "../../lib/stealthSent.js";
import { markRefusal, rowStatus, type RefusalMark } from "./stealth/copy.js";
import { sendQuote, type ReadyQuote, type StealthSendDeps } from "./stealth/quote.js";
import {
  heldId,
  stealthRows,
  type SendableRow,
  type StealthRow,
  type TokenInfo,
} from "./stealth/rows.js";
import { StealthList } from "./stealth/StealthList.js";
import { StealthSendForm, type Typed } from "./stealth/StealthSendForm.js";
import { StealthSendStatus, type SendScreen } from "./stealth/StealthSendStatus.js";
import type { SentTo } from "./stealth/useStealthQuote.js";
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
  /** A held payment picked elsewhere: opens on its Send screen, or on the list if it can't be sent. */
  selected?: HeldPayment;
  onSelectedShown?: () => void;
  /** Riddler's held-move flags from `/capabilities` (all off until set). */
  flags?: HeldMoveFlags;
  /** Test seam: the held-move transport (defaults to the Worker). */
  heldPost?: HeldPost;
}

const SETTLE_MS = 30_000;

type Screen =
  | { kind: "list" }
  | { kind: "form"; row: SendableRow; typed?: Typed }
  | (SendScreen & { row: SendableRow; typed?: Typed });

export function StealthFundsSend({
  claim,
  scan,
  scanning,
  onConnect,
  onShare,
  selected,
  onSelectedShown,
  flags = HELD_MOVE_OFF,
  heldPost,
}: StealthFundsSendProps) {
  const config = useConfig();
  const { isConnected, address } = useAccount();
  const recipients = useRecipientDeps();
  const [screen, setScreenState] = useState<Screen>({ kind: "list" });
  // Set once the user has moved between screens: each new screen then takes focus.
  const navigated = useRef(false);
  const setScreen = useCallback((next: Screen) => {
    navigated.current = true;
    setScreenState(next);
  }, []);
  const [refusals, setRefusals] = useState<ReadonlyMap<string, RefusalMark>>(new Map());
  const [now, setNow] = useState(() => Date.now());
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

  const locked = !claim.keysReady || !claim.hasScanned;
  const blocked = (row: StealthRow) => row.kind === "held" && !flags.heldMove;

  useLayoutEffect(() => {
    setScreenState({ kind: "list" });
  }, [authority, address]);

  useLayoutEffect(() => {
    if (!selected) return;
    const row = rows.find((row) => row.id === heldId(selected));
    const open =
      row?.kind === "held" &&
      !locked &&
      !isSent(row.id) &&
      !tooSmall(row) &&
      !blocked(row) &&
      !rowStatus(refusals.get(row.id), Date.now());
    setScreen(open ? { kind: "form", row } : { kind: "list" });
    onSelectedShown?.();
  }, [selected]);

  // Refusals expire (a daily limit at 00:00 UTC): re-read them when the first one does.
  const nextExpiry = Math.min(...[...refusals.values()].map((mark) => mark.until));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(0, nextExpiry - Date.now()), 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [nextExpiry, now]);

  if (!isConnected || !address)
    return (
      <button type="button" className="submit-btn send-cta" onClick={onConnect}>
        Connect wallet
      </button>
    );

  const send = async (row: SendableRow, quote: ReadyQuote, to: SentTo, typed: Typed) => {
    if (busy.current || isSent(row.id)) return;
    busy.current = true;
    const money = { amount: row.amount, info: row.info, chainId: row.chainId };
    markSent(
      row.id,
      quote.kind === "held"
        ? sentRecordFor(quote.held.prepared, quote.held.expectation.balance)
        : {},
    );
    setSentTick((n) => n + 1);
    setScreen({ kind: "sending", row, ...money, offline: false });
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
        ...money,
        amount: quote.arrives,
        to,
        ...(outcome.txHash && { txHash: outcome.txHash }),
      });
    } else if (outcome.status === "reverted" || outcome.status === "failed") {
      clearSent(row.id);
      const fee = outcome.status === "reverted" ? outcome.feeCharged : 0n;
      setScreen({
        kind: "not_sent",
        row,
        typed,
        info: row.info,
        ...(fee > 0n && { feeTaken: fee }),
      });
    } else {
      setScreen({ kind: "sending", row, ...money, offline: outcome.status === "offline" });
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
        focus={navigated.current}
        {...(screen.typed && { typed: screen.typed })}
        onBack={() => setScreen({ kind: "list" })}
        onRefusal={(refusal) =>
          setRefusals((map) => new Map(map).set(screen.row.id, markRefusal(refusal)))
        }
        onQuote={(quote) => {
          if (quote.kind !== "held" || quote.fee === 0n) return;
          const key = `${screen.row.chainId}:${screen.row.token.toLowerCase()}`;
          setFeeHints((map) =>
            map.get(key) === quote.fee ? map : new Map(map).set(key, quote.fee),
          );
        }}
        onSend={(quote, to, typed) => void send(screen.row, quote, to, typed)}
      />
    );
  if (screen.kind !== "list")
    return (
      <StealthSendStatus
        key={screen.kind}
        screen={screen}
        focus={navigated.current}
        onBack={() => setScreen({ kind: "list" })}
        onRetry={() =>
          setScreen({
            kind: "form",
            row: screen.row,
            ...(screen.typed && { typed: screen.typed }),
          })
        }
      />
    );
  return (
    <StealthList
      rows={rows}
      locked={locked}
      scanning={scanning}
      sent={(row) => isSent(row.id)}
      tooSmall={tooSmall}
      blocked={blocked}
      refusals={refusals}
      now={now}
      focus={navigated.current}
      error={claim.scanError}
      onUnlock={scan}
      onShare={onShare}
      onSend={(row) => setScreen({ kind: "form", row })}
    />
  );
}
