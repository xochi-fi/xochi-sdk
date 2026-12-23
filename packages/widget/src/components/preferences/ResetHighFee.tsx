import { useEffect, useRef, useState } from "react";
import { useConfig } from "wagmi";
import { getAccount } from "wagmi/actions";
import { useWalletSession } from "../../hooks/useWalletSession.js";
import { hasWalletSession } from "../../lib/walletSession.js";
import { intentAPI } from "../../lib/intentAPI.js";

/**
 * Clears the connected wallet's high-fee acknowledgement. Candidate D shows it
 * in the wallet sheet; classic in the frame's Preferences.
 */
export function ResetHighFee({ address }: { address: string }) {
  const { ensureSession, isActive } = useWalletSession();
  const config = useConfig();
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "pending" | "reset" | "failed">("idle");

  useEffect(() => () => request.current?.abort(), []);

  const run = async (): Promise<void> => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState("pending");
    try {
      const session = await ensureSession();
      if (
        controller.signal.aborted ||
        getAccount(config).address?.toLowerCase() !== address.toLowerCase()
      )
        return;
      if (!session || !hasWalletSession(address)) {
        setState("failed");
        return;
      }
      await intentAPI.resetHighFeeAcknowledgement({ signal: controller.signal });
      if (!controller.signal.aborted) setState("reset");
    } catch {
      if (!controller.signal.aborted) setState("failed");
    } finally {
      request.current = null;
    }
  };

  return (
    <div className="prefs-rows">
      <div className="prefs-field">
        <p className="prefs-field-label">High-fee preference</p>
        <button
          type="button"
          className="prefs-row"
          aria-label={
            state === "pending"
              ? undefined
              : isActive
                ? "Reset high-fee preference"
                : "Sign in and reset high-fee preference"
          }
          onClick={() => void run()}
          disabled={state === "pending"}
        >
          {state === "pending" ? "Resetting…" : isActive ? "Reset" : "Sign in and reset"}
        </button>
        {state === "reset" && <p role="status">Cleared for this wallet.</p>}
        {state === "failed" && <p role="status">Could not reset. Try again.</p>}
      </div>
    </div>
  );
}
