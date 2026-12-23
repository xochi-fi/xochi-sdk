import type { CSSProperties } from "react";
import { railLogo, selectedRailIcon } from "../assets/rails/index.js";

/** A payment app's logo as a mask, inked per theme. Decorative: name it beside. */
export function RailLogo({ id }: { id: string }) {
  const logo = railLogo(id);
  if (!logo) return <span className="ramp-tile__icon-slot" aria-hidden="true" />;
  return (
    <span
      className="ramp-tile__icon-slot ramp-tile__logo"
      style={
        {
          "--rail-logo": `url("${logo.light}")`,
          "--rail-icon-dim": selectedRailIcon(logo.brandColor, "#12121a"),
          "--rail-icon-dark": selectedRailIcon(logo.brandColor, "#080808"),
          "--rail-icon-light": selectedRailIcon(logo.brandColor, "#f5f3ef"),
        } as CSSProperties
      }
      aria-hidden="true"
    />
  );
}
