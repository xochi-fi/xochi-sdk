/**
 * Deployment settings for the ERC-8262 credential proof (0x04) and, when
 * `proofTypes` lists it, the providers' compliance proof (0x09), validated
 * once by `configureWidget` while `credentialProof.live` is exactly `true`.
 *
 * The chain and Oracle come only from an ERC-8262 address file: the one the
 * host passes, or `@xochi/sdk`'s published copy (which refuses a chain
 * ERC-8262 has not published). Only the two testnet Oracle chains are
 * accepted until the audited mainnet deploy. A deploy offers one chain
 * (`chainId`, `rpcUrl`, `issuerUrl`) or both (`chains`, the first the
 * default); each chain has its own issuer, as each issuer serves one chain.
 */

import {
  configProviders,
  getDeployment,
  parseDeployment,
  type Deployment,
} from "@xochi/sdk/deployments";
import { z } from "zod";

import type { PanelProofType } from "./flow.js";
import {
  PROVIDER_CATALOG_KEYS,
  isCatalogName,
  providerDisplay,
  providerLabel,
  type ProviderDisplay,
} from "./providerCatalog.js";

/** Chains the credential proof may run on: Base Sepolia, Ethereum Sepolia. */
export const CREDENTIAL_PROOF_CHAIN_IDS = [84532, 11155111] as const;

export type CredentialProofChainId = (typeof CREDENTIAL_PROOF_CHAIN_IDS)[number];

/**
 * Provider ids a deploy may name outside the deployment config: registered on
 * the Oracle for 0x04 credentials only, never in an address file. Today World
 * ID's provider 4 (the v4 Oracle on both testnets).
 */
export const OUTSIDE_CONFIG_PROVIDER_IDS: readonly string[] = ["4"];

/** Plain http is accepted only for a local issuer or node (development and tests). */
const LOCAL_HOSTNAMES: readonly string[] = ["localhost", "127.0.0.1"];

const secureUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  // Zod runs this check even when the URL check above failed.
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" || LOCAL_HOSTNAMES.includes(url.hostname);
}, "expected an https URL (http only for localhost or 127.0.0.1)");

/**
 * The section's looks. `candidate-d` is the Candidate D v2.1 design (Raxol
 * tokens, coral action, inset wells) for staging review; same markup and
 * behaviour, its own stylesheet (`styles/credential-candidate-d.css`).
 * Honoured only in a staging build (`peerEnvironment: "staging"`, which the
 * host sets from its build mode); any other build gets `classic`.
 */
export const CREDENTIAL_PANEL_STYLES = ["classic", "candidate-d"] as const;

export type CredentialPanelStyle = (typeof CREDENTIAL_PANEL_STYLES)[number];

const chainId = z.union([z.literal(84532), z.literal(11155111)]);

const ChainSettingsSchema = z
  .object({
    chainId,
    rpcUrl: secureUrl,
    issuerUrl: secureUrl,
    deployment: z.unknown().optional(),
  })
  .strict();

const CredentialProofSettingsSchema = z
  .object({
    live: z.literal(true),
    chainId: chainId.optional(),
    rpcUrl: secureUrl.optional(),
    issuerUrl: secureUrl.optional(),
    deployment: z.unknown().optional(),
    /** Every chain offered, the first the default; instead of the four fields above. */
    chains: z
      .array(ChainSettingsSchema)
      .min(1)
      .max(CREDENTIAL_PROOF_CHAIN_IDS.length)
      .refine((list) => new Set(list.map((chain) => chain.chainId)).size === list.length, {
        message: "a chain is listed twice",
      })
      .optional(),
    /** The default jurisdiction: else the first of `jurisdictionIds`, else 0. */
    jurisdictionId: z.number().int().min(0).max(4).optional(),
    /** Jurisdictions the holder may pick, in this order, deduplicated. */
    jurisdictionIds: z.array(z.number().int().min(0).max(4)).min(1).max(5).optional(),
    /** Proofs offered: 4 (credential, the default) and 9 (M-of-N providers). */
    proofTypes: z
      .array(z.union([z.literal(4), z.literal(9)]))
      .min(1)
      .max(2)
      .default([4]),
    /**
     * Display names per deployment: by chain id, then by decimal provider id
     * (`{ "84532": { "1": "Xochi test issuer" } }`), so a chain whose provider
     * ids differ never borrows another chain's names. An entry may instead
     * name a catalog provider (`{ "catalog": "zkpassport", "testSigner": true }`,
     * `providerCatalog.ts`) for the Trust row's badge, caption and name.
     * `testSigner` must be `true` while `CREDENTIAL_PROOF_CHAIN_IDS` holds only
     * testnets, and a plain name matching a catalog name is refused. An id
     * in `providerConfig.providerIds` must be registered in the deployment;
     * an id outside the config must be one of `OUTSIDE_CONFIG_PROVIDER_IDS`
     * (World ID's provider 4) and a catalog entry
     * (`{ "4": { "catalog": "world-id", "testSigner": true } }`): it names its
     * credentials' signer and is never counted in an M of N.
     */
    providerNames: z
      .partialRecord(
        z.enum(["84532", "11155111"]),
        z.record(
          z.string().regex(/^[1-9][0-9]{0,18}$/),
          z.union([
            // A plain name may not pass for a catalog provider: that one
            // must come as a catalog entry, which carries "test signer".
            z
              .string()
              .trim()
              .min(1)
              .max(40)
              .refine((name) => !isCatalogName(name), "use a catalog entry for a catalog provider"),
            z
              .object({
                catalog: z.enum(PROVIDER_CATALOG_KEYS),
                // Every chain allowed today is a testnet, where each provider
                // key is our own test signer: the label is not optional.
                testSigner: z.literal(true),
              })
              .strict(),
          ]),
        ),
      )
      .optional(),
    /** The section's look: `classic` (default) or `candidate-d` (staging review only). */
    panelStyle: z.enum(CREDENTIAL_PANEL_STYLES).default("classic"),
  })
  .strict()
  .superRefine((value, context) => {
    const single = ["chainId", "rpcUrl", "issuerUrl", "deployment"] as const;
    if (value.chains !== undefined) {
      for (const key of single) {
        if (value[key] !== undefined)
          context.addIssue({ code: "custom", path: [key], message: "use chains or one chain" });
      }
      return;
    }
    for (const key of ["chainId", "rpcUrl", "issuerUrl"] as const) {
      if (value[key] === undefined)
        context.addIssue({ code: "custom", path: [key], message: "required without chains" });
    }
  });

/** One chain the proof runs on: its node, its issuer and its ERC-8262 deployment. */
export interface CredentialProofChain {
  readonly chainId: CredentialProofChainId;
  readonly rpcUrl: string;
  readonly issuerUrl: string;
  readonly deployment: Deployment;
  /** This chain's display names by decimal provider id ("(test signer)" included). */
  readonly providerNames: Readonly<Record<string, string>>;
  /**
   * The deployment's config providers (`providerConfig.providerIds`), in its
   * order, as the Trust picker shows them: the N of an M-of-N.
   */
  readonly providers: readonly ProviderDisplay[];
  /**
   * Every provider a recorded proof may name as its signer: `providers`, then
   * each named provider outside the config (a 0x04-only provider such as
   * World ID's provider 4, which no deployment file lists), by id. Never
   * counted toward an M of N.
   */
  readonly signers: readonly ProviderDisplay[];
}

/**
 * The settings, viewed on one chain: `chainId`, `rpcUrl`, `issuerUrl`,
 * `deployment` and `providerNames` are the selected chain's (`forChain`), the
 * default's as parsed.
 */
export interface CredentialProofConfig {
  /** Every chain offered, the default first; one entry shows no choice. */
  readonly chains: readonly CredentialProofChain[];
  readonly chainId: CredentialProofChainId;
  readonly rpcUrl: string;
  readonly issuerUrl: string;
  readonly deployment: Deployment;
  /** The default jurisdiction (one of `jurisdictionIds`). */
  readonly jurisdictionId: number;
  /** Jurisdictions offered, in configured order, no repeats; one entry shows no choice. */
  readonly jurisdictionIds: readonly number[];
  /** Proofs offered, 0x04 first when listed; one entry shows no choice. */
  readonly proofTypes: readonly PanelProofType[];
  /** The chain's providers a proof may name as signer, outside-config ones included (`CredentialProofChain.signers`). */
  readonly signers: readonly ProviderDisplay[];
  /** The chain's display names by decimal provider id ("Xochi test issuer"). */
  readonly providerNames: Readonly<Record<string, string>>;
  /** The chain's config providers as the Trust picker shows them (`providerCatalog.ts`). */
  readonly providers: readonly ProviderDisplay[];
  /** The section's look: `classic` unless a staging build picks another. */
  readonly panelStyle: CredentialPanelStyle;
}

/** Validate live credential-proof settings; throws on anything invalid (fail closed). */
export function parseCredentialProofSettings(
  settings: unknown,
  { staging = false }: { staging?: boolean } = {},
): CredentialProofConfig {
  const parsed = CredentialProofSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || issue.message);
    throw new Error(`Invalid credential proof settings: ${fields.join(", ")}`);
  }
  const { providerNames, panelStyle } = parsed.data;
  const listedChains = parsed.data.chains ?? [
    {
      // Present: the refinement above requires them without `chains`.
      chainId: parsed.data.chainId as CredentialProofChainId,
      rpcUrl: parsed.data.rpcUrl as string,
      issuerUrl: parsed.data.issuerUrl as string,
      deployment: parsed.data.deployment,
    },
  ];
  const chains = listedChains.map((chain): CredentialProofChain => {
    const deployment =
      chain.deployment === undefined
        ? getDeployment(chain.chainId)
        : parseDeployment(chain.deployment, chain.chainId);
    const names = providerNames?.[String(chain.chainId) as "84532" | "11155111"] ?? {};
    // A name for a config provider this deployment does not register is a
    // config error. A provider outside the config (0x04 only, e.g. World ID's
    // provider 4) is on the Oracle but never in the file: it may be named, so
    // its credential shows who signed it, and is never counted.
    const configured = new Set(deployment.providerConfig.providerIds.map(String));
    const listed = configProviders(deployment);
    const registered = new Set(listed.map((provider) => String(provider.id)));
    // Outside the config only an allowlisted id, as a catalog entry, so a typo
    // ("5") or a plain name never passes for a signer.
    const unknown = Object.keys(names).filter((id) =>
      configured.has(id)
        ? !registered.has(id)
        : !OUTSIDE_CONFIG_PROVIDER_IDS.includes(id) || typeof names[id] === "string",
    );
    const outside = Object.keys(names)
      .filter((id) => !configured.has(id))
      .sort((a, b) => Number(a) - Number(b));
    if (unknown.length > 0) {
      throw new Error(
        `Invalid credential proof settings: providerNames.${String(chain.chainId)}.${unknown.join(", ")}`,
      );
    }
    const providers = Object.freeze(
      listed.map((provider) =>
        Object.freeze(providerDisplay(String(provider.id), names[String(provider.id)])),
      ),
    );
    return Object.freeze({
      chainId: chain.chainId,
      rpcUrl: chain.rpcUrl,
      issuerUrl: chain.issuerUrl,
      deployment,
      providerNames: Object.freeze(
        Object.fromEntries(
          Object.entries(names).map(([id, setting]) => [
            id,
            providerLabel(providerDisplay(id, setting)),
          ]),
        ),
      ),
      providers,
      signers: Object.freeze([
        ...providers,
        ...outside.map((id) => Object.freeze(providerDisplay(id, names[id]))),
      ]),
    });
  });
  const [first] = chains;
  if (first === undefined) throw new Error("Invalid credential proof settings: chains");
  const listed = [...new Set(parsed.data.jurisdictionIds ?? [])];
  const jurisdictionId = parsed.data.jurisdictionId ?? listed[0] ?? 0;
  // The default is offered even when the list leaves it out; the list keeps its order.
  const jurisdictionIds = listed.includes(jurisdictionId) ? listed : [jurisdictionId, ...listed];
  const proofTypes = ([4, 9] as const).filter((type) => parsed.data.proofTypes.includes(type));
  return Object.freeze({
    ...first,
    chains: Object.freeze(chains),
    jurisdictionId,
    jurisdictionIds: Object.freeze(jurisdictionIds),
    proofTypes: Object.freeze(proofTypes),
    panelStyle: staging ? panelStyle : "classic",
  });
}

/** The settings on `chainId` (one of `settings.chains`); the default chain otherwise. */
export function forChain(settings: CredentialProofConfig, chainId: number): CredentialProofConfig {
  const chain = settings.chains.find((entry) => entry.chainId === chainId);
  if (chain === undefined || chain.chainId === settings.chainId) return settings;
  return Object.freeze({ ...settings, ...chain });
}
