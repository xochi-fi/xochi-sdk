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

/**
 * Chains an address file may declare: the two testnets and a local dev chain
 * (31337). Base (8453) joins only with the audited mainnet deploy; until then
 * a file claiming it, or any other chain, is refused.
 */
export const SUPPORTED_DEPLOYMENT_CHAIN_IDS: readonly number[] = [
  DEPLOYMENT_CHAIN_IDS.BASE_SEPOLIA,
  DEPLOYMENT_CHAIN_IDS.ETHEREUM_SEPOLIA,
  31337,
];

function assertSupportedChain(chainId: number): void {
  if (!SUPPORTED_DEPLOYMENT_CHAIN_IDS.includes(chainId)) {
    throw new Error(
      `chain ${String(chainId)} is not a supported ERC-8262 deployment chain ` +
        `(${SUPPORTED_DEPLOYMENT_CHAIN_IDS.join(", ")})`,
    );
  }
}

/**
 * The newest address-file schema version this SDK reads. Version 2 adds
 * `providerConfig.providerSetHashes` (the provider sets bound to the config
 * on an Oracle with the provider-set registry); version 1 files (the
 * `erc8262-testnet-v1` Oracle, which predates the registry) stay accepted and
 * parse without the field.
 */
export const DEPLOYMENT_SCHEMA_VERSION = 2;

/** Every address-file schema version this SDK reads. */
export const SUPPORTED_DEPLOYMENT_SCHEMA_VERSIONS: readonly number[] = [1, 2];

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

/** Schema version 1 or 2 of `deployments/<chainId>.json`. Unknown fields are refused. */
export const DeploymentSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    chainId: positiveInt.refine((id) => SUPPORTED_DEPLOYMENT_CHAIN_IDS.includes(id), {
      message: `expected one of ${SUPPORTED_DEPLOYMENT_CHAIN_IDS.join(", ")}`,
    }),
    network: z.string().min(1),
    explorer: z.url(),
    /** HEAD when recorded; `-dirty` when the tree differed from it (ERC-8262 `RecordDeployment`). */
    gitCommit: z
      .string()
      .regex(/^[0-9a-f]{40}(-dirty)?$/, "expected a 40-hex commit, optionally -dirty"),
    /** Block `RecordDeployment.s.sol` read the chain at (at or after the deploy block). */
    recordedAtBlock: z.number().int().nonnegative(),
    deploySalt: bytes32,
    contracts: z
      .object({
        ERC8262Verifier: nonZeroAddress,
        ERC8262Oracle: nonZeroAddress,
        /** `address(0)` when the chain deploys no registry (opt-in per chain, ERC-8262 #62). */
        SettlementRegistry: checksummedAddress,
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
      .object({
        configHash: bytes32,
        providerIds: z.array(positiveInt).min(1),
        /**
         * Schema 2 only: the `provider_set_hash` values bound to `configHash`
         * (empty until Bootstrap), each with ERC-8262's label (e.g.
         * `providers-1-2-3-canonical`, the set every 0x09 proof carries).
         */
        providerSetHashes: z
          .array(z.object({ hash: bytes32, label: z.string().min(1) }).strict())
          .optional(),
      })
      .strict(),
    reportingThresholds: z.array(z.number().int().nonnegative()),
    providers: z.array(DeploymentProviderSchema),
  })
  .strict()
  .superRefine((deployment, ctx) => {
    const hasSets = deployment.providerConfig.providerSetHashes !== undefined;
    if (hasSets !== (deployment.schemaVersion === 2)) {
      ctx.addIssue({
        code: "custom",
        path: ["providerConfig", "providerSetHashes"],
        message: "present in schema version 2, absent in version 1",
      });
    }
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

/**
 * Whether the deployment's Oracle accepts `providerSetHash` under its config:
 * listed in a schema-2 file's `providerConfig.providerSetHashes`. A schema-1
 * file (an Oracle without the provider-set registry) lists none and returns
 * `undefined`, meaning "not recorded", not "refused".
 */
export function deploymentBindsProviderSet(
  deployment: Deployment,
  providerSetHash: Hex,
): boolean | undefined {
  const sets = deployment.providerConfig.providerSetHashes;
  if (sets === undefined) return undefined;
  const wanted = providerSetHash.toLowerCase();
  return sets.some((set) => set.hash === wanted);
}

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
 * Validate one parsed `deployments/<chainId>.json` for `expectedChainId`, which
 * must be a supported chain; a file for any other chain is refused. Error
 * messages name fields, not values.
 */
export function parseDeployment(json: unknown, expectedChainId: number): Deployment {
  assertSupportedChain(expectedChainId);
  const parsed = DeploymentSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    throw new Error(`invalid ERC-8262 deployment file: ${issues.join("; ")}`);
  }
  if (parsed.data.chainId !== expectedChainId) {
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

/**
 * The deployment's providers inside its config (`providerConfig.providerIds`),
 * in file order: the only providers whose signals a 0x07 / 0x09 proof may
 * carry, and the N of an M-of-N. A provider registered on the Oracle outside
 * the config (0x04 credentials only, e.g. World ID's provider 4) is never in
 * an address file and never counted here.
 */
export function configProviders(deployment: Deployment): readonly DeploymentProvider[] {
  const configured = new Set(deployment.providerConfig.providerIds);
  return deployment.providers.filter((provider) => configured.has(provider.id));
}
