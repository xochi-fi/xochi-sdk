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
 * Badges are initials in a circle until a provider's official mark is
 * vendored under `licenses/assets.json` (its redistribution gate); none is
 * cleared yet, and marks are never hotlinked.
 */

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

export interface ProviderCatalogEntry {
  readonly name: string;
  /** What it supplies, in one short line. */
  readonly caption: string;
  /** One or two letters for the badge. */
  readonly initials: string;
}

export const PROVIDER_CATALOG: Readonly<Record<ProviderCatalogKey, ProviderCatalogEntry>> = {
  "human-passport": {
    name: "Human Passport",
    caption: "KYC, humanity score, clean hands",
    initials: "H",
  },
  zkpassport: {
    name: "ZKPassport",
    caption: "Passport chip: age, nationality, sanctions",
    initials: "Z",
  },
  chainalysis: { name: "Chainalysis", caption: "Sanctions list", initials: "C" },
  "coinbase-verifications": {
    name: "Coinbase Verifications",
    caption: "Verified account and country",
    initials: "CB",
  },
  "world-id": { name: "World ID", caption: "Proof of personhood", initials: "W" },
  "privado-id": { name: "Privado ID", caption: "Reusable identity credentials", initials: "P" },
  civic: { name: "Civic", caption: "ID verification, uniqueness", initials: "CV" },
  "xochi-history": {
    name: "Xochi History",
    caption: "Your Xochi trade history",
    initials: "X",
  },
};

/** One provider id as the Trust row and picker show it. */
export interface ProviderDisplay {
  readonly id: string;
  readonly name: string;
  readonly caption: string | null;
  readonly initials: string;
  readonly testSigner: boolean;
}

/** A deploy's entry for one provider id: a plain display name, or a catalog provider. */
export type ProviderNameSetting = string | { catalog: ProviderCatalogKey; testSigner?: boolean };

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
      testSigner: false,
    };
  }
  if (typeof setting === "string") {
    return { id, name: setting, caption: null, initials: initialsOf(setting), testSigner: false };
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
