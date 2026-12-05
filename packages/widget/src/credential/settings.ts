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

const httpUrl = z.url({ protocol: /^https?$/ });

const CredentialProofSettingsSchema = z
  .object({
    live: z.literal(true),
    chainId: z.union([z.literal(84532), z.literal(11155111)]),
    rpcUrl: httpUrl,
    issuerUrl: httpUrl,
    deployment: z.unknown().optional(),
    jurisdictionId: z.number().int().min(0).max(4).default(0),
  })
  .strict();

export interface CredentialProofConfig {
  readonly chainId: CredentialProofChainId;
  readonly rpcUrl: string;
  readonly issuerUrl: string;
  readonly deployment: Deployment;
  readonly jurisdictionId: number;
}

/** Validate live credential-proof settings; throws on anything invalid (fail closed). */
export function parseCredentialProofSettings(settings: unknown): CredentialProofConfig {
  const parsed = CredentialProofSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || issue.message);
    throw new Error(`Invalid credential proof settings: ${fields.join(", ")}`);
  }
  const { chainId, rpcUrl, issuerUrl, deployment, jurisdictionId } = parsed.data;
  return Object.freeze({
    chainId,
    rpcUrl,
    issuerUrl,
    jurisdictionId,
    deployment:
      deployment === undefined ? getDeployment(chainId) : parseDeployment(deployment, chainId),
  });
}
