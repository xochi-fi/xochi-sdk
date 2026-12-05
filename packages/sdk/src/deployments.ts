/**
 * ERC-8262 deployment config: the per-chain address files ERC-8262 publishes as
 * `deployments/<chainId>.json` (schema version 1, ERC-8262 `deployments/README.md`).
 *
 * Every chain ID and contract address the SDK binds a proof to comes from one of
 * these files, never from a literal: `parseDeployment` validates one (zod), and
 * `getDeployment` returns the copy vendored in `deployments.published.ts` by
 * `scripts/sync-deployments.mjs`. A chain whose file ERC-8262 has not published
 * yet (no broadcast) has no entry, and `getDeployment` throws
 * `DeploymentNotPublishedError` rather than guessing.
 *
 * The on-chain state stays the source of truth; the file is what the SDK pins.
 */

import { getAddress, isAddress, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";

import { PUBLISHED_DEPLOYMENTS } from "./deployments.published.js";

/** Chains ERC-8262 deploys to. Base mainnet stays unpublished until the audited deploy. */
export const DEPLOYMENT_CHAIN_IDS = {
  BASE_SEPOLIA: 84532,
  ETHEREUM_SEPOLIA: 11155111,
  BASE: 8453,
} as const;

export type DeploymentChainId = (typeof DEPLOYMENT_CHAIN_IDS)[keyof typeof DEPLOYMENT_CHAIN_IDS];

/** The address-file schema version this SDK reads. */
export const DEPLOYMENT_SCHEMA_VERSION = 1;

/** An EIP-55 checksummed address (the file's encoding; a lowercase or mis-cased one is refused). */
const checksummedAddress = z
  .string()
  .refine((value) => isAddress(value, { strict: true }) && value === getAddress(value), {
    message: "expected an EIP-55 checksummed address",
  })
  .transform((value) => value as Address);

const nonZeroAddress = checksummedAddress.refine((value) => value !== zeroAddress, {
  message: "expected a non-zero address",
});

const bytes32 = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/, "expected lowercase 0x-prefixed bytes32")
  .transform((value) => value as Hex);

const positiveInt = z.number().int().positive();

const ProofTypeVerifiersSchema = z
  .object({
    COMPLIANCE: nonZeroAddress,
    RISK_SCORE: nonZeroAddress,
    PATTERN: nonZeroAddress,
    ATTESTATION: nonZeroAddress,
    MEMBERSHIP: nonZeroAddress,
    NON_MEMBERSHIP: nonZeroAddress,
    COMPLIANCE_SIGNED: nonZeroAddress,
    RISK_SCORE_SIGNED: nonZeroAddress,
    COMPLIANCE_MULTI_SIGNED: nonZeroAddress,
  })
  .strict();

const DeploymentProviderSchema = z
  .object({
    id: positiveInt,
    publisher: nonZeroAddress,
    credentialSigner: nonZeroAddress,
    signerPubkeyHash: bytes32,
  })
  .strict();

/** Schema version 1 of `deployments/<chainId>.json`. Unknown fields are refused. */
export const DeploymentSchema = z
  .object({
    schemaVersion: z.literal(DEPLOYMENT_SCHEMA_VERSION),
    chainId: positiveInt,
    network: z.string().min(1),
    explorer: z.url(),
    gitCommit: z.string().regex(/^[0-9a-f]{40}$/, "expected a 40-hex commit"),
    deployBlock: z.number().int().nonnegative(),
    deploySalt: bytes32,
    contracts: z
      .object({
        ERC8262Verifier: nonZeroAddress,
        ERC8262Oracle: nonZeroAddress,
        SettlementRegistry: nonZeroAddress,
        Timelock: checksummedAddress,
        proofTypeVerifiers: ProofTypeVerifiersSchema,
      })
      .strict(),
    roles: z
      .object({
        owner: nonZeroAddress,
        pendingOwner: checksummedAddress,
        registrar: nonZeroAddress,
        config: nonZeroAddress,
        guardian: nonZeroAddress,
      })
      .strict(),
    providerConfig: z
      .object({ configHash: bytes32, providerIds: z.array(positiveInt).min(1) })
      .strict(),
    reportingThresholds: z.array(z.number().int().nonnegative()),
    providers: z.array(DeploymentProviderSchema),
  })
  .strict()
  .superRefine((deployment, ctx) => {
    const configured = new Set(deployment.providerConfig.providerIds);
    const seen = new Set<number>();
    deployment.providers.forEach((provider, index) => {
      if (!configured.has(provider.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["providers", index, "id"],
          message: `provider ${String(provider.id)} is not in providerConfig.providerIds`,
        });
      }
      if (seen.has(provider.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["providers", index, "id"],
          message: `provider ${String(provider.id)} is listed twice`,
        });
      }
      seen.add(provider.id);
    });
  });

export type Deployment = z.output<typeof DeploymentSchema>;
export type DeploymentProvider = Deployment["providers"][number];

/** No published address file for this chain (not deployed, or the SDK predates it). */
export class DeploymentNotPublishedError extends Error {
  readonly chainId: number;
  constructor(chainId: number) {
    super(
      `no ERC-8262 deployment is published for chain ${String(chainId)}; ` +
        "pass a deployments/<chainId>.json to parseDeployment instead",
    );
    this.name = "DeploymentNotPublishedError";
    this.chainId = chainId;
  }
}

/**
 * Validate one parsed `deployments/<chainId>.json`. With `expectedChainId`, a
 * file for another chain is refused. Error messages name fields, not values.
 */
export function parseDeployment(json: unknown, expectedChainId?: number): Deployment {
  const parsed = DeploymentSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    throw new Error(`invalid ERC-8262 deployment file: ${issues.join("; ")}`);
  }
  if (expectedChainId !== undefined && parsed.data.chainId !== expectedChainId) {
    throw new Error(
      `deployment file is for chain ${String(parsed.data.chainId)}, expected ${String(expectedChainId)}`,
    );
  }
  return parsed.data;
}

/** The published deployment for `chainId`, vendored from ERC-8262. */
export function getDeployment(chainId: number): Deployment {
  const json: unknown = Object.hasOwn(PUBLISHED_DEPLOYMENTS, chainId)
    ? PUBLISHED_DEPLOYMENTS[chainId as keyof typeof PUBLISHED_DEPLOYMENTS]
    : undefined;
  if (json === undefined || json === null) throw new DeploymentNotPublishedError(chainId);
  return parseDeployment(json, chainId);
}

/** The deployment's provider entry for `providerId` (registered by Bootstrap). */
export function deploymentProvider(deployment: Deployment, providerId: number): DeploymentProvider {
  const provider = deployment.providers.find((entry) => entry.id === providerId);
  if (!provider) {
    throw new Error(
      `provider ${String(providerId)} is not registered in the chain ${String(deployment.chainId)} deployment`,
    );
  }
  return provider;
}
