import { useState } from "react";
import { useAccount } from "wagmi";
import { preferencesBadge } from "@xochi/widget-lib";
import { flagFor } from "../../assets/countries/index.js";
import { usePreferences } from "../../hooks/usePreferences.js";
import { WalletIcon } from "../Icons.js";
import { CountryMark } from "./CountryMark.js";
import { PreferencesSheet } from "./PreferencesSheet.js";
import { countryName } from "./labels.js";
import { ResetHighFee } from "./ResetHighFee.js";

/**
 * The frame's own picker ([flag] EUR), shown only when no host owns the
 * preferences (the frame opened directly). `walletSettings` adds the high-fee
 * reset; Candidate D keeps that in the wallet sheet instead, so a host-owned
 * frame shows no pill at all.
 */
export function PreferencesChip({
  walletSettings = false,
  compact = false,
}: { walletSettings?: boolean; compact?: boolean } = {}) {
  const { address } = useAccount();
  const { preferences, save } = usePreferences();
  const [open, setOpen] = useState(false);
  const showWalletSettings = walletSettings && !!address;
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
        {compact && !save ? (
          <WalletIcon />
        ) : (
          <span className={save ? "prefs-pill-text" : undefined}>
            {save ? badge : "Wallet preferences"}
          </span>
        )}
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
