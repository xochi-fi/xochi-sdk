/**
 * Deployment settings for the ERC-8262 credential proof (0x04), validated once
 * by `configureWidget` while `credentialProof.live` is exactly `true`.
 *
 * The chain and Oracle come only from an ERC-8262 address file: the one the
 * host passes, or `@xochi/sdk`'s published copy (which refuses a chain
 * ERC-8262 has not published). Only the two testnet Oracle chains are
 * accepted until the audited mainnet deploy.
 */

import { getDeployment, parseDeployment, type Deployment } from "@xochi/sdk/deployments";
import { z } from "zod";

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
    jurisdictionId: z.number().int().min(0).max(4).default(0),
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
  readonly jurisdictionId: number;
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
  const { chainId, rpcUrl, issuerUrl, deployment, jurisdictionId, providerNames } = parsed.data;
  return Object.freeze({
    chainId,
    rpcUrl,
    issuerUrl,
    jurisdictionId,
    providerNames: Object.freeze({ ...providerNames }),
    deployment:
      deployment === undefined ? getDeployment(chainId) : parseDeployment(deployment, chainId),
  });
}
