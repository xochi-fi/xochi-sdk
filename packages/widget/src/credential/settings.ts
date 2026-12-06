/**
 * Deployment settings for the ERC-8262 credential proof (0x04) and, when
 * `proofTypes` lists it, the providers' compliance proof (0x09), validated
 * once by `configureWidget` while `credentialProof.live` is exactly `true`.
 *
 * The chain and Oracle come only from an ERC-8262 address file: the one the
 * host passes, or `@xochi/sdk`'s published copy (which refuses a chain
 * ERC-8262 has not published). Only the two testnet Oracle chains are
 * accepted until the audited mainnet deploy.
 */

import { getDeployment, parseDeployment, type Deployment } from "@xochi/sdk/deployments";
import { z } from "zod";

import type { PanelProofType } from "./flow.js";

/** Chains the credential proof may run on: Base Sepolia, Ethereum Sepolia. */
export const CREDENTIAL_PROOF_CHAIN_IDS = [84532, 11155111] as const;

export type CredentialProofChainId = (typeof CREDENTIAL_PROOF_CHAIN_IDS)[number];

/** Plain http is accepted only for a local issuer or node (development and tests). */
const LOCAL_HOSTNAMES: readonly string[] = ["localhost", "127.0.0.1"];

const secureUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  // Zod runs this check even when the URL check above failed.
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" || LOCAL_HOSTNAMES.includes(url.hostname);
}, "expected an https URL (http only for localhost or 127.0.0.1)");

const CredentialProofSettingsSchema = z
  .object({
    live: z.literal(true),
    chainId: z.union([z.literal(84532), z.literal(11155111)]),
    rpcUrl: secureUrl,
    issuerUrl: secureUrl,
    deployment: z.unknown().optional(),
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
    providerNames: z
      .record(z.string().regex(/^[1-9][0-9]{0,18}$/), z.string().trim().min(1).max(40))
      .optional(),
  })
  .strict();

export interface CredentialProofConfig {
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
  /** Display names by decimal provider id, for the receipt ("Xochi test issuer"). */
  readonly providerNames: Readonly<Record<string, string>>;
}

/** Validate live credential-proof settings; throws on anything invalid (fail closed). */
export function parseCredentialProofSettings(settings: unknown): CredentialProofConfig {
  const parsed = CredentialProofSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || issue.message);
    throw new Error(`Invalid credential proof settings: ${fields.join(", ")}`);
  }
  const { chainId, rpcUrl, issuerUrl, deployment, providerNames } = parsed.data;
  const listed = [...new Set(parsed.data.jurisdictionIds ?? [])];
  const jurisdictionId = parsed.data.jurisdictionId ?? listed[0] ?? 0;
  // The default is offered even when the list leaves it out; the list keeps its order.
  const jurisdictionIds = listed.includes(jurisdictionId) ? listed : [jurisdictionId, ...listed];
  const proofTypes = ([4, 9] as const).filter((type) => parsed.data.proofTypes.includes(type));
  return Object.freeze({
    chainId,
    rpcUrl,
    issuerUrl,
    jurisdictionId,
    jurisdictionIds: Object.freeze(jurisdictionIds),
    proofTypes: Object.freeze(proofTypes),
    providerNames: Object.freeze({ ...providerNames }),
    deployment:
      deployment === undefined ? getDeployment(chainId) : parseDeployment(deployment, chainId),
  });
}
