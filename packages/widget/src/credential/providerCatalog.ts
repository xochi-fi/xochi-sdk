/**
 * Screening providers the Trust row and picker can name: the providers marked
 * "In app" in Xochi's provider list. A deploy maps each ERC-8262 provider id
 * to one of these (`credentialProof.providerNames`, per chain); an id it does
 * not map shows as `Provider <id>`.
 *
 * `testSigner` marks a provider id whose key is our own test signer standing
 * in for the named company (staging's providers 1 to 3), so the picker and
 * receipt say "test signer" and never imply that company signed.
 *
 * Badges are each provider's official mark (`assets/providers/`, vendored
 * unchanged under the owner's exception recorded in `licenses/assets.json`,
 * never hotlinked) on a backdrop that keeps it visible; initials in a
 * circle only for an id the catalog does not name.
 */

import type { ProviderLogoKey } from "../assets/providers/keys.js";

export const PROVIDER_CATALOG_KEYS = [
  "human-passport",
  "zkpassport",
  "chainalysis",
  "coinbase-verifications",
  "world-id",
  "privado-id",
  "civic",
  "xochi-history",
] as const;

export type ProviderCatalogKey = (typeof PROVIDER_CATALOG_KEYS)[number];

/** How a mark sits in the round badge. */
export interface ProviderLogo {
  /** The mark in `assets/providers/` (resolved to a URL only where it is drawn, `TrustRow.tsx`). */
  readonly key: ProviderLogoKey;
  /** The badge behind it: `light` for a dark mark, `dark` for a white one, `none` for a mark with its own ground. */
  readonly back: "light" | "dark" | "none";
  /** `start`: a lockup shown cropped to the symbol at its start (the file stays unchanged). */
  readonly fit: "contain" | "start";
}

export interface ProviderCatalogEntry {
  readonly name: string;
  /** What it supplies, in one short line. */
  readonly caption: string;
  /** One or two letters, read when the mark cannot load. */
  readonly initials: string;
  readonly logo: ProviderLogo;
}

export const PROVIDER_CATALOG: Readonly<Record<ProviderCatalogKey, ProviderCatalogEntry>> = {
  "human-passport": {
    name: "Human Passport",
    caption: "KYC, humanity score, clean hands",
    initials: "H",
    logo: { key: "humanPassport", back: "dark", fit: "contain" },
  },
  zkpassport: {
    name: "ZKPassport",
    caption: "Passport chip: age, nationality, sanctions",
    initials: "Z",
    logo: { key: "zkpassport", back: "none", fit: "contain" },
  },
  chainalysis: {
    name: "Chainalysis",
    caption: "Sanctions list",
    initials: "C",
    logo: { key: "chainalysis", back: "light", fit: "contain" },
  },
  "coinbase-verifications": {
    name: "Coinbase Verifications",
    caption: "Verified account and country",
    initials: "CB",
    logo: { key: "coinbase", back: "light", fit: "contain" },
  },
  "world-id": {
    name: "World ID",
    caption: "Proof of personhood",
    initials: "W",
    logo: { key: "world", back: "light", fit: "start" },
  },
  "privado-id": {
    name: "Privado ID",
    caption: "Reusable identity credentials",
    initials: "P",
    logo: { key: "privadoId", back: "none", fit: "start" },
  },
  civic: {
    name: "Civic",
    caption: "ID verification, uniqueness",
    initials: "CV",
    logo: { key: "civic", back: "light", fit: "contain" },
  },
  "xochi-history": {
    name: "Xochi History",
    caption: "Your Xochi trade history",
    initials: "X",
    logo: { key: "xochi", back: "none", fit: "contain" },
  },
};

/** One provider id as the Trust row and picker show it. */
export interface ProviderDisplay {
  readonly id: string;
  readonly name: string;
  readonly caption: string | null;
  readonly initials: string;
  /** The official mark, or null for an id the catalog does not name. */
  readonly logo: ProviderLogo | null;
  readonly testSigner: boolean;
}

/** A deploy's entry for one provider id: a plain display name, or a catalog provider. */
export type ProviderNameSetting = string | { catalog: ProviderCatalogKey; testSigner: true };

/** A name that is a catalog provider's, ignoring case and spacing. */
export function isCatalogName(name: string): boolean {
  const key = name.toLowerCase().replace(/\s+/g, "");
  return Object.values(PROVIDER_CATALOG).some(
    (entry) => entry.name.toLowerCase().replace(/\s+/g, "") === key,
  );
}

export function providerDisplay(
  id: string,
  setting: ProviderNameSetting | undefined,
): ProviderDisplay {
  if (setting === undefined) {
    return {
      id,
      name: `Provider ${id}`,
      caption: null,
      initials: id.slice(0, 2),
      logo: null,
      testSigner: false,
    };
  }
  if (typeof setting === "string") {
    return {
      id,
      name: setting,
      caption: null,
      initials: initialsOf(setting),
      logo: null,
      testSigner: false,
    };
  }
  const entry = PROVIDER_CATALOG[setting.catalog];
  return { id, ...entry, testSigner: setting.testSigner === true };
}

/** The name as receipts write it: "Human Passport (test signer)" for a stand-in key. */
export function providerLabel(provider: ProviderDisplay): string {
  return provider.testSigner ? `${provider.name} (test signer)` : provider.name;
}

function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter((word) => word.length > 0);
  return (
    words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : name.slice(0, 1)
  ).toUpperCase();
}
