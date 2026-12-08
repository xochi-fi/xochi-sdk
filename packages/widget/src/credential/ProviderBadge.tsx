import { PROVIDER_LOGOS } from "../assets/providers/index.js";
import type { ProviderDisplay } from "./providerCatalog.js";

/** A provider's badge: its official mark in a circle, else its initials. */
export function ProviderBadge({
  provider,
  size = "row",
}: {
  provider: ProviderDisplay;
  size?: "row" | "list";
}) {
  const { logo } = provider;
  return (
    <span
      className={`trust-badge trust-badge--${size}`}
      data-back={logo?.back ?? "initials"}
      aria-hidden="true"
    >
      {logo === null ? (
        provider.initials
      ) : (
        <img src={PROVIDER_LOGOS[logo.key]} alt="" data-fit={logo.fit} draggable={false} />
      )}
    </span>
  );
}
