import { useState } from "react";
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
export function PreferencesChip() {
  const { preferences, save } = usePreferences();
  const [open, setOpen] = useState(false);
  if (!save) return null;
  const badge = preferencesBadge(preferences);
  return (
    <>
      <button
        type="button"
        className="prefs-pill prefs-pill--compact"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`Preferences: ${countryName(preferences.country)}, ${badge}`}
      >
        <CountryMark country={preferences.country} flag={flagFor(preferences.country)} />
        <span className="prefs-pill-text">{badge}</span>
      </button>
      {open && (
        <PreferencesSheet
          value={preferences}
          onSave={save}
          onClose={() => setOpen(false)}
          flagFor={flagFor}
        />
      )}
    </>
  );
}
