import { useEffect, useState } from "react";
import { CHAIN_NAMES } from "@xochi/client";
import { ERC5564_NATIVE_TOKEN } from "@xochi/signer";
import type { ArrivingPayment } from "../hooks/useStealthScanner.js";
import { listedTokenInfo } from "../lib/tokenInfo.js";
import { AssetMark } from "../pages/send/stealth/Logos.js";
import { formatFull, type TokenInfo } from "../pages/send/stealth/rows.js";
import type { ChainId } from "../types/intent.js";
import { ClockIcon, DoneIcon, RefreshIcon, WarningIcon } from "./Icons.js";

// Age of the local observation, never an estimate of network finality.
const FRESH_MS = 3 * 60_000;

function useStale(checkedAt?: number) {
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (checkedAt === undefined) return;
    const remaining = checkedAt + FRESH_MS - Date.now();
    if (remaining <= 0 || remaining > FRESH_MS) return;
    const update = () => refresh((n) => n + 1);
    const timer = setTimeout(update, remaining);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [checkedAt, revision]);
  return checkedAt === undefined || Date.now() - checkedAt >= FRESH_MS || Date.now() < checkedAt;
}

function copy(
  status: ArrivingPayment["status"] | "checking" | "wallet" | "incomplete",
  arbitrum: boolean,
  action: string,
): [string, string, string?, string?] {
  switch (status) {
    case "checking":
      return ["Checking payment…", "Checking the announcement and balance."];
    case "failed":
      return [
        "Couldn’t check status",
        "The scan was incomplete. Try again.",
        "What happened?",
        "The current status is unknown. A failed scan doesn’t update the last successful check.",
      ];
    case "stale":
      return [
        "Status out of date",
        "Check again for the latest status.",
        "Why check?",
        "The previous scan is old or the latest scan didn’t find this announcement.",
      ];
    case "confirmed":
      return [
        "Payment not yet verified",
        "The announcement is confirmed. We couldn’t verify that you can use this payment.",
        "What’s missing?",
        "A scan must also find an available balance and check whether this payment can be used.",
      ];
    case "wallet":
      return ["Balance verified", "Reconnect your wallet to claim this payment."];
    case "incomplete":
      return [
        "Balance verified",
        "Send needs a complete scan. Check again to finish scanning all networks.",
      ];
    case "ready":
      return [
        `Ready to ${action}`,
        "The scan verified your balance.",
        "What changed?",
        `The announcement is confirmed. The latest scan checked that you can ${action} this payment. Final checks still apply.`,
      ];
    case "waiting":
      return arbitrum
        ? [
            "Waiting for Ethereum",
            "Arbitrum uses Ethereum to confirm this payment’s announcement.",
            "Why Ethereum?",
            "We found the Stealth announcement on Arbitrum. It’s separate from the transfer. Arbitrum relies on Ethereum to make that record final. A scan then checks the balance and whether you can use it.",
          ]
        : [
            "Waiting for confirmation",
            "The network hasn’t finalized this announcement yet.",
            "Why wait?",
            "The Stealth announcement is separate from the transfer. A scan checks the balance after confirmation.",
          ];
  }
}

interface Props {
  row: ArrivingPayment;
  scanning: boolean;
  disabled?: boolean;
  onScan: () => void;
  action?: "claim" | "send";
  onReady?: () => void;
  blockedBy?: "wallet" | "incomplete";
  info?: TokenInfo;
}

export function StealthArrival({
  row,
  scanning,
  disabled,
  onScan,
  action,
  onReady,
  blockedBy,
  info,
}: Props) {
  const stale = useStale(row.checkedAt);
  const token =
    info ??
    (row.token === ERC5564_NATIVE_TOKEN
      ? { symbol: "ETH", decimals: 18 }
      : row.token
        ? listedTokenInfo(row.token, row.chainId)
        : undefined);
  const amount =
    token && row.amount && /^\d{1,78}$/u.test(row.amount)
      ? formatFull(BigInt(row.amount), token)
      : undefined;
  const status = scanning
    ? "checking"
    : row.status === "failed"
      ? "failed"
      : stale
        ? "stale"
        : row.status === "ready" && (!amount || !action || !onReady)
          ? (blockedBy ?? "confirmed")
          : row.status;
  const [title, description, label, detail] = copy(
    status,
    row.chainId === 42161,
    action ?? "claim",
  );
  const ready = status === "ready";
  const failed = status === "failed";
  const time = row.checkedAt === undefined ? null : new Date(row.checkedAt);
  return (
    <div className="stealth-arrival" data-state={status}>
      <div className="stealth-arrival__head">
        {token && <AssetMark symbol={token.symbol} chainId={row.chainId} />}
        <div>
          <strong>{amount ?? token?.symbol ?? "Stealth payment"}</strong>
          <span>{CHAIN_NAMES[row.chainId as ChainId] ?? `Network ${row.chainId}`}</span>
        </div>
        <button
          type="button"
          disabled={disabled || scanning || status === "wallet"}
          onClick={ready ? onReady : onScan}
        >
          {ready ? (
            action === "send" ? (
              "Send"
            ) : (
              "Claim"
            )
          ) : scanning ? (
            "Checking…"
          ) : (
            <>
              <RefreshIcon />
              {failed ? "Retry" : "Check again"}
            </>
          )}
        </button>
      </div>
      <div role="status" aria-atomic="true">
        <strong>
          {ready ? (
            <DoneIcon />
          ) : failed || status === "confirmed" ? (
            <WarningIcon />
          ) : (
            <ClockIcon />
          )}
          {title}
        </strong>
        <p>{description} No need to resend.</p>
      </div>
      <div className="stealth-arrival__foot">
        {detail && (
          <details>
            <summary>{label}</summary>
            <p>{detail}</p>
          </details>
        )}
        {time && (
          <time dateTime={time.toISOString()} title={time.toLocaleString()}>
            Last checked{" "}
            {time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
          </time>
        )}
      </div>
    </div>
  );
}
