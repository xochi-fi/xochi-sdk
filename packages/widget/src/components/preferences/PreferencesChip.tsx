import { useEffect, useRef, useState } from "react";
import { useAccount, useConfig } from "wagmi";
import { getAccount } from "wagmi/actions";
import { useWalletSession } from "../../hooks/useWalletSession.js";
import { hasWalletSession } from "../../lib/walletSession.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { preferencesBadge } from "@xochi/widget-lib";
import { flagFor } from "../../assets/countries/index.js";
import { usePreferences } from "../../hooks/usePreferences.js";
import { CountryMark } from "./CountryMark.js";
import { PreferencesSheet } from "./PreferencesSheet.js";
import { countryName } from "./labels.js";

/**
 * The frame's own picker ([flag] EUR), shown only when no host owns the
 * preferences (the frame opened directly).
 */
export function PreferencesChip({
  enableHighFeeAcknowledgement = false,
}: { enableHighFeeAcknowledgement?: boolean } = {}) {
  const { address } = useAccount();
  const { preferences, save } = usePreferences();
  const [open, setOpen] = useState(false);
  const showWalletSettings = enableHighFeeAcknowledgement && !!address;
  if (!save && !showWalletSettings) return null;
  const badge = preferencesBadge(preferences);
  return (
    <>
      <button
        type="button"
        className="prefs-pill prefs-pill--compact"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={
          save ? `Preferences: ${countryName(preferences.country)}, ${badge}` : "Wallet preferences"
        }
      >
        {save && <CountryMark country={preferences.country} flag={flagFor(preferences.country)} />}
        <span className={save ? "prefs-pill-text" : undefined}>
          {save ? badge : "Wallet preferences"}
        </span>
      </button>
      {open && (
        <PreferencesSheet
          value={preferences}
          onSave={save}
          walletSettings={
            showWalletSettings && address ? (
              <ResetHighFee key={address} address={address} />
            ) : undefined
          }
          onClose={() => setOpen(false)}
          flagFor={flagFor}
        />
      )}
    </>
  );
}

function ResetHighFee({ address }: { address: string }) {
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
          onClick={() => void run()}
          disabled={state === "pending"}
        >
          {state === "pending"
            ? "Resetting…"
            : isActive
              ? "Reset high-fee preference"
              : "Sign in and reset high-fee preference"}
        </button>
        {state === "reset" && <p role="status">High-fee preference cleared for this wallet.</p>}
        {state === "failed" && (
          <p role="status">Could not reset the high-fee preference. Try again.</p>
        )}
      </div>
    </div>
  );
}
