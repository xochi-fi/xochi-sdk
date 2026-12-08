/**
 * Issuer configuration from the environment (zod-validated).
 *
 * The env contract is the one ansible-riddler's `roles/erc8262_issuer` passes
 * (its `docs/runbook-erc8262-issuer.md`, "Issuer service"); README
 * "Configuration" lists every variable.
 *
 * The deployment (chain ID, Oracle and the rest of the address file) comes
 * from `@xochi/sdk`'s vendored `PUBLISHED_DEPLOYMENTS`, never from a literal.
 * `ISSUER_DEPLOYMENT_FILE`, when given, must equal that published copy value
 * for value; a file that differs (a local anvil deploy) is accepted only with
 * `ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT=1` and a loopback RPC.
 */

import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { DEFAULT_CONFIG_WEIGHTS } from "@xochi/sdk";
import {
  DEPLOYMENT_CHAIN_IDS,
  DeploymentNotPublishedError,
  deploymentProvider,
  getDeployment,
  parseDeployment,
  type Deployment,
} from "@xochi/sdk/deployments";
import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";

/** Hosts a plain-HTTP URL may name (bearer keys and the dev deployment override travel only here). */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLoopbackUrl(value: string): boolean {
  return LOOPBACK_HOSTS.has(new URL(value).hostname);
}

/** True for a listen address only this host can reach. */
export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

const flag = z
  .enum(["0", "1", ""])
  .default("")
  .transform((value) => value === "1");

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const origin = z
  .string()
  .refine((value) => URL.canParse(value) && new URL(value).origin === value, {
    message: "expected an origin (scheme://host[:port], no path or trailing slash)",
  })
  .refine((value) => value.startsWith("https://") || isLoopbackUrl(value), {
    message: "expected https (plain http only on loopback)",
  });

const loopbackHttpUrl = z
  .string()
  .refine((value) => URL.canParse(value), { message: "expected a URL" })
  .refine((value) => new URL(value).protocol === "http:" && isLoopbackUrl(value), {
    message: "expected a loopback http URL (the daemon must not be reachable off-host)",
  })
  .transform((value) => value.replace(/\/+$/, ""));

/** World's developer portal, whose `POST /api/v4/verify/{rp_id}` checks IDKit results. */
export const WORLD_VERIFY_ORIGIN = "https://developer.world.org";

const EnvSchema = z.object({
  ISSUER_PUBLIC_ORIGIN: origin,
  ISSUER_CORS_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ""),
    )
    .pipe(z.array(origin)),
  ISSUER_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
  ISSUER_HTTP_PORT: z.coerce.number().int().min(0).max(65_535).default(8080),
  ISSUER_CHAIN_ID: z.coerce.number().int().positive(),
  ISSUER_RPC_URL: z.string().refine((value) => URL.canParse(value), { message: "expected a URL" }),
  ISSUER_DEPLOYMENT_FILE: z.string().min(1).optional(),
  ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: flag,
  ISSUER_PROVIDER_ID: z.coerce.number().int().positive(),
  ISSUER_SIGNER_DAEMON_URL: loopbackHttpUrl,
  ISSUER_SIGNER_ROOT_API_KEY_FILE: z.string().min(1),
  ISSUER_PUBLISHER_KEYSTORE: z.string().min(1),
  ISSUER_PUBLISHER_PASSWORD_FILE: z.string().min(1),
  ISSUER_STATE_DIR: z.string().min(1),
  ISSUER_BASE_ISSUANCE_FILE: z.string().min(1).optional(),
  ISSUER_CLIENT_IP_HEADER: z
    .string()
    .regex(/^[a-z0-9-]+$/, "expected a lowercase header name")
    .optional(),
  ISSUER_TRUST_PROXY: flag,
  ISSUER_JURISDICTION_IDS: z
    .string()
    .default("0,1,2,3,4")
    .transform((value) => value.split(",").map((entry) => Number(entry.trim())))
    .pipe(z.array(z.number().int().min(0).max(4)).min(1)),
  ISSUER_CREDENTIAL_LIFETIME_SECONDS: z.coerce
    .number()
    .int()
    .min(3_600)
    .max(7 * 86_400)
    .default(72 * 3_600),
  ISSUER_PROOF_GRACE_SECONDS: z.coerce
    .number()
    .int()
    .min(600)
    .max(7 * 86_400)
    .default(7_200),
  ISSUER_SIGNING_WINDOW_SECONDS: z.coerce.number().int().min(120).max(3_600).default(1_800),
  ISSUER_RATE_WINDOW_SECONDS: positiveInt(3_600),
  ISSUER_RATE_LIMIT_PER_IP: positiveInt(20),
  ISSUER_RATE_LIMIT_PER_HOLDER: positiveInt(6),
  ISSUER_RATE_LIMIT_GLOBAL: positiveInt(120),
  ISSUER_RATE_LIMIT_RP_CONTEXTS_PER_PREFIX: positiveInt(120),
  ISSUER_RATE_LIMIT_REJECTS_PER_IP: positiveInt(10),
  ISSUER_NEW_HOLDERS_PER_IP_PER_DAY: positiveInt(3),
  ISSUER_MAX_HOLDERS: z.coerce.number().int().positive().max(1_000_000).default(4_096),
  ISSUER_MAX_PENDING: positiveInt(16),
  ISSUER_SIGNAL_DAEMONS: z.string().default(""),
  ISSUER_SIGNAL_API_KEY_FILES: z.string().default(""),
  ISSUER_SIGNAL_CONFIG_WEIGHTS: z
    .string()
    .optional()
    .transform((value) =>
      value === undefined
        ? [...DEFAULT_CONFIG_WEIGHTS]
        : value.split(",").map((entry) => Number(entry.trim())),
    )
    .pipe(z.array(z.number().int().min(0).max(10_000)).length(8)),
  ISSUER_WORLD_ID_APP_ID: z
    .string()
    .regex(/^app_[A-Za-z0-9_]{1,64}$/, "expected a portal app_id (app_...)")
    .optional(),
  ISSUER_WORLD_ID_RP_ID: z
    .string()
    .regex(/^rp_[A-Za-z0-9_]{1,64}$/, "expected a portal rp_id (rp_...)")
    .optional(),
  ISSUER_WORLD_ID_ACTION: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,128}$/, "expected an action name ([A-Za-z0-9._-], at most 128)")
    .optional(),
  ISSUER_WORLD_ID_ENVIRONMENT: z.enum(["production", "staging"]).optional(),
  ISSUER_WORLD_ID_SIGNING_KEY_FILE: z.string().min(1).optional(),
  ISSUER_WORLD_ID_SIGNER_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, "expected an address")
    .transform((value) => getAddress(value))
    .optional(),
  ISSUER_WORLD_ID_VERIFY_URL: origin.default(WORLD_VERIFY_ORIGIN),
  ISSUER_WORLD_ID_RECOVERY_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3_600).default(60),
  ISSUER_PROVIDER_CHECK_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3_600).default(60),
});

/** The World ID variables: all set (a World ID instance) or none (the test issuer). */
const WORLD_ID_VARIABLES = [
  "ISSUER_WORLD_ID_APP_ID",
  "ISSUER_WORLD_ID_RP_ID",
  "ISSUER_WORLD_ID_ACTION",
  "ISSUER_WORLD_ID_ENVIRONMENT",
  "ISSUER_WORLD_ID_SIGNING_KEY_FILE",
] as const;

/** The World ID instance's settings (README "World ID"). */
export interface WorldIdConfig {
  /** Portal `app_id` (public), answered with each RP context. */
  appId: string;
  /** Portal `rp_id` (public): the verify path and every RP context's `rp_id`. */
  rpId: string;
  /** The one action this instance signs and accepts. */
  action: string;
  /** `staging` (World simulator) or `production`; a result for the other is refused. */
  environment: "production" | "staging";
  /** Path of the portal `signing_key` (hex); read at startup, never logged. */
  signingKeyFile: string;
  /**
   * The RP signer address the portal shows for that key (public); when set,
   * startup refuses a key whose address differs.
   */
  signerAddress: Address | undefined;
  /** Origin of World's verify API (a loopback fake in tests). */
  verifyUrl: string;
  /** How often held reservations are settled from the chain (the recovery timer). */
  recoveryIntervalSeconds: number;
}

/**
 * Chains World's staging environment (the simulator) may serve: the testnets
 * and a local chain. Anything else is treated as a mainnet (fail closed).
 */
const WORLD_STAGING_CHAIN_IDS: readonly number[] = [
  DEPLOYMENT_CHAIN_IDS.BASE_SEPOLIA,
  DEPLOYMENT_CHAIN_IDS.ETHEREUM_SEPOLIA,
  31337,
];

/**
 * World's staging environment (the simulator, anyone can be "verified") only
 * on a testnet or local chain; production only with the RP signer address
 * pinned (`ISSUER_WORLD_ID_SIGNER_ADDRESS`).
 */
export function checkWorldIdEnvironment(
  environment: "production" | "staging",
  chainId: number,
  signerAddress: Address | undefined,
): void {
  if (environment === "staging" && !WORLD_STAGING_CHAIN_IDS.includes(chainId)) {
    throw new ConfigError(
      `ISSUER_WORLD_ID_ENVIRONMENT=staging (World's simulator) is refused on chain ` +
        `${String(chainId)}, a mainnet`,
    );
  }
  if (environment === "production" && signerAddress === undefined) {
    throw new ConfigError(
      "ISSUER_WORLD_ID_ENVIRONMENT=production requires ISSUER_WORLD_ID_SIGNER_ADDRESS",
    );
  }
}

function resolveWorldId(
  env: z.output<typeof EnvSchema>,
  deployment: Deployment,
): WorldIdConfig | undefined {
  const set = WORLD_ID_VARIABLES.filter((name) => env[name] !== undefined);
  if (set.length === 0) {
    if (env.ISSUER_WORLD_ID_SIGNER_ADDRESS !== undefined) {
      throw new ConfigError("ISSUER_WORLD_ID_SIGNER_ADDRESS is for a World ID instance only");
    }
    return undefined;
  }
  if (set.length !== WORLD_ID_VARIABLES.length) {
    const missing = WORLD_ID_VARIABLES.filter((name) => env[name] === undefined);
    throw new ConfigError(
      `a World ID instance needs every ISSUER_WORLD_ID_* variable; missing ${missing.join(", ")}`,
    );
  }
  if (env.ISSUER_SIGNAL_DAEMONS.trim() !== "") {
    throw new ConfigError(
      "a World ID instance serves the World ID path only: unset ISSUER_SIGNAL_DAEMONS",
    );
  }
  // Only World's own verify API, except a loopback fake on a local chain (tests).
  const verifyUrl = env.ISSUER_WORLD_ID_VERIFY_URL;
  if (verifyUrl !== WORLD_VERIFY_ORIGIN) {
    const localChain = env.ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT && isLoopbackUrl(env.ISSUER_RPC_URL);
    if (!(new URL(verifyUrl).protocol === "http:" && isLoopbackUrl(verifyUrl) && localChain)) {
      throw new ConfigError(
        `ISSUER_WORLD_ID_VERIFY_URL must be ${WORLD_VERIFY_ORIGIN}; another (loopback http) ` +
          "only with ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT=1 and a loopback ISSUER_RPC_URL",
      );
    }
  }
  checkWorldIdEnvironment(
    env.ISSUER_WORLD_ID_ENVIRONMENT as "production" | "staging",
    deployment.chainId,
    env.ISSUER_WORLD_ID_SIGNER_ADDRESS,
  );
  return {
    appId: env.ISSUER_WORLD_ID_APP_ID as string,
    rpId: env.ISSUER_WORLD_ID_RP_ID as string,
    action: env.ISSUER_WORLD_ID_ACTION as string,
    environment: env.ISSUER_WORLD_ID_ENVIRONMENT as "production" | "staging",
    signingKeyFile: env.ISSUER_WORLD_ID_SIGNING_KEY_FILE as string,
    signerAddress: env.ISSUER_WORLD_ID_SIGNER_ADDRESS,
    verifyUrl,
    recoveryIntervalSeconds: env.ISSUER_WORLD_ID_RECOVERY_INTERVAL_SECONDS,
  };
}

/** `1=a,2=b` as a map by provider id; empty means none. */
function idList(name: string, value: string): Map<number, string> {
  const entries = new Map<number, string>();
  for (const part of value.split(",").map((entry) => entry.trim())) {
    if (part === "") continue;
    const match = /^([1-9][0-9]{0,8})=(.+)$/.exec(part);
    if (match === null)
      throw new ConfigError(`${name}: expected <providerId>=<value>, comma-separated`);
    const id = Number(match[1]);
    if (entries.has(id)) throw new ConfigError(`${name}: provider ${String(id)} is listed twice`);
    entries.set(id, (match[2] as string).trim());
  }
  return entries;
}

/** At most this many providers sign compliance signals (`MAX_PROVIDERS_MULTI` slots). */
const MAX_SIGNAL_PROVIDERS = 5;

/**
 * The providers asked to sign compliance signals (0x09), in slot order (by
 * provider id): `ISSUER_SIGNAL_DAEMONS` and `ISSUER_SIGNAL_API_KEY_FILES`
 * must name the same providers, each in the deployment, each daemon on
 * loopback http.
 */
function resolveSignalProviders(
  env: z.output<typeof EnvSchema>,
  deployment: Deployment,
): SignalProviderConfig[] {
  const urls = idList("ISSUER_SIGNAL_DAEMONS", env.ISSUER_SIGNAL_DAEMONS);
  const keys = idList("ISSUER_SIGNAL_API_KEY_FILES", env.ISSUER_SIGNAL_API_KEY_FILES);
  const ids = [...urls.keys()].sort((a, b) => a - b);
  const keyIds = [...keys.keys()].sort((a, b) => a - b);
  if (ids.join(",") !== keyIds.join(",")) {
    throw new ConfigError(
      "ISSUER_SIGNAL_DAEMONS and ISSUER_SIGNAL_API_KEY_FILES must name the same providers",
    );
  }
  if (ids.length > MAX_SIGNAL_PROVIDERS) {
    throw new ConfigError(
      `ISSUER_SIGNAL_DAEMONS: at most ${String(MAX_SIGNAL_PROVIDERS)} providers (one per slot)`,
    );
  }
  return ids.map((providerId, slotIndex) => {
    const provider = deployment.providers.find((entry) => entry.id === providerId);
    if (provider === undefined) {
      throw new ConfigError(
        `ISSUER_SIGNAL_DAEMONS: provider ${String(providerId)} is not in the deployment`,
      );
    }
    const parsed = loopbackHttpUrl.safeParse(urls.get(providerId));
    if (!parsed.success) {
      throw new ConfigError(
        `ISSUER_SIGNAL_DAEMONS: provider ${String(providerId)}: ${parsed.error.issues[0]?.message ?? "invalid URL"}`,
      );
    }
    return {
      providerId,
      slotIndex,
      daemonUrl: parsed.data,
      apiKeyFile: keys.get(providerId) as string,
      signerPubkeyHash: provider.signerPubkeyHash,
    };
  });
}

/** One provider asked to sign a compliance-signals slot (0x09). */
export interface SignalProviderConfig {
  providerId: number;
  /** Its slot in the proof (position by provider id), bound into the signed digest. */
  slotIndex: number;
  /** Its signing daemon; loopback http only. */
  daemonUrl: string;
  /** Path of that daemon's signals bearer key (`SIGNER_API_KEY`); read at startup, never logged. */
  apiKeyFile: string;
  /** The deployment's registered `signer_pubkey_hash` for this provider. */
  signerPubkeyHash: Hex;
}

export interface IssuerConfig {
  /** The only `issuer` a request may name (what browsers reach, behind TLS termination). */
  publicOrigin: string;
  /** Browser origins allowed to call `POST /credentials`; empty answers no CORS request. */
  corsOrigins: readonly string[];
  host: string;
  port: number;
  rpcUrl: string;
  deployment: Deployment;
  providerId: number;
  /**
   * Where this provider's publisher and credential signer are pinned:
   * `deployment` for a provider in `providerConfig.providerIds` (the
   * deployment file registers it); `oracle` for one outside the config, which
   * issues 0x04 credentials only (World ID, provider 4; a World ID instance
   * only, else `loadConfig` refuses) and which no
   * deployment file can list. An `oracle` provider is read from the Oracle at
   * startup and on the provider check timer (README "Providers outside the
   * config").
   */
  providerSource: "deployment" | "oracle";
  daemonUrl: string;
  /** Path of the daemon's credential-root bearer key; read at startup, never logged. */
  rootApiKeyFile: string;
  publisherKeystore: string;
  publisherPasswordFile: string;
  stateDir: string;
  /** Operator issuance file (ERC-8262 `credential-tree.ts` format); missing means none. */
  baseIssuanceFile: string;
  /** `ISSUER_BASE_ISSUANCE_FILE` was set: the file must exist (a missing mount fails). */
  baseIssuanceRequired: boolean;
  /**
   * Header carrying the client address, set by the trusted proxy (TLS
   * terminator). When set, a request without a valid address in it is
   * refused; unset (loopback-only deployments) uses the socket peer.
   */
  clientIpHeader: string | undefined;
  /** Jurisdictions checked for a holder's 0x04 attestation before reclaiming its slot. */
  jurisdictionIds: readonly number[];
  credentialLifetimeSeconds: number;
  /** How long an issued credential may stay unproven before its slot can be reclaimed. */
  proofGraceSeconds: number;
  signingWindowSeconds: number;
  rateLimits: {
    windowSeconds: number;
    perIp: number;
    perHolder: number;
    global: number;
    /** Refused requests (malformed, unsigned, stale, replayed) per client key. */
    rejectsPerIp: number;
    /** RP contexts signed per window per network prefix (IPv6 /48, IPv4 /24; World ID instance). */
    rpContextsPerPrefix: number;
    /** Credentials for holders not yet in the tree, per client key per day. */
    newHoldersPerIpPerDay: number;
  };
  maxHolders: number;
  maxPending: number;
  /** How often an `oracle` provider's publisher and signer are read again (the provider check timer). */
  providerCheckIntervalSeconds: number;
  /** Providers asked for compliance signals (0x09); empty turns the route off (404). */
  signalProviders: readonly SignalProviderConfig[];
  /**
   * The deployment config's 8 weights (the values whose Pedersen hash is its
   * `configHash`), for the 0x09 provider set; checked against it at startup.
   */
  signalConfigWeights: readonly number[];
  /**
   * Set for a World ID instance: it issues through `POST /world-id/credentials`
   * only, and `POST /credentials` renews its World ID holders only.
   */
  worldId: WorldIdConfig | undefined;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * A provider in the deployment config must be registered in the deployment
 * file (unchanged); one outside it (0x04 only, e.g. World ID's provider 4)
 * cannot be, as `parseDeployment` holds `providers` to
 * `providerConfig.providerIds`, and is pinned from the Oracle instead.
 */
function resolveProviderSource(
  deployment: Deployment,
  providerId: number,
): IssuerConfig["providerSource"] {
  if (deployment.providerConfig.providerIds.includes(providerId)) {
    deploymentProvider(deployment, providerId);
    return "deployment";
  }
  return "oracle";
}

function resolveDeployment(env: z.output<typeof EnvSchema>): Deployment {
  const chainId = env.ISSUER_CHAIN_ID;
  let published: Deployment | undefined;
  try {
    published = getDeployment(chainId);
  } catch (error) {
    if (!(error instanceof DeploymentNotPublishedError)) throw error;
    published = undefined;
  }
  if (env.ISSUER_DEPLOYMENT_FILE === undefined) {
    if (published === undefined) {
      throw new ConfigError(
        `no ERC-8262 deployment is published for chain ${String(chainId)} in @xochi/sdk`,
      );
    }
    return published;
  }
  const raw: unknown = JSON.parse(readFileSync(env.ISSUER_DEPLOYMENT_FILE, "utf8"));
  const fromFile = parseDeployment(raw, chainId);
  if (published !== undefined && isDeepStrictEqual(fromFile, published)) return published;
  if (!env.ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT) {
    throw new ConfigError(
      `ISSUER_DEPLOYMENT_FILE differs from the deployment @xochi/sdk publishes for chain ` +
        `${String(chainId)}` +
        (published === undefined ? " (none published)" : ""),
    );
  }
  if (!isLoopbackUrl(env.ISSUER_RPC_URL)) {
    throw new ConfigError(
      "ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT=1 is for a local chain: ISSUER_RPC_URL must be loopback",
    );
  }
  return fromFile;
}

/** Parse and check the environment; throws `ConfigError` naming the variables at fault. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): IssuerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(env)"}: ${issue.message}`,
    );
    throw new ConfigError(`invalid issuer configuration: ${issues.join("; ")}`);
  }
  const values = parsed.data;
  // Behind a proxy every request arrives from the proxy's address: without the
  // client-address header all clients would share one rate-limit key.
  const behindProxy = values.ISSUER_TRUST_PROXY || !isLoopbackHost(values.ISSUER_HTTP_HOST);
  if (behindProxy && values.ISSUER_CLIENT_IP_HEADER === undefined) {
    throw new ConfigError(
      "ISSUER_CLIENT_IP_HEADER is required when ISSUER_HTTP_HOST is not loopback or " +
        "ISSUER_TRUST_PROXY=1 (e.g. cf-connecting-ip behind Cloudflare)",
    );
  }
  const deployment = resolveDeployment(values);
  const providerSource = resolveProviderSource(deployment, values.ISSUER_PROVIDER_ID);
  // A named operator file that is missing is a broken mount, not "no operator holders".
  if (
    values.ISSUER_BASE_ISSUANCE_FILE !== undefined &&
    !existsSync(values.ISSUER_BASE_ISSUANCE_FILE)
  ) {
    throw new ConfigError(
      `ISSUER_BASE_ISSUANCE_FILE ${values.ISSUER_BASE_ISSUANCE_FILE} does not exist; ` +
        "unset it for no operator holders",
    );
  }
  const worldId = resolveWorldId(values, deployment);
  // Only World ID's instance takes the Oracle-pinned path: a provider outside
  // the config is a personhood provider, never a test issuer without a check.
  if (providerSource === "oracle" && worldId === undefined) {
    throw new ConfigError(
      `ISSUER_PROVIDER_ID ${String(values.ISSUER_PROVIDER_ID)} is outside the deployment config ` +
        `(providers ${deployment.providerConfig.providerIds.join(", ")}); only a World ID ` +
        "instance (every ISSUER_WORLD_ID_* set) may run a provider pinned from the Oracle",
    );
  }
  return {
    publicOrigin: values.ISSUER_PUBLIC_ORIGIN,
    corsOrigins: values.ISSUER_CORS_ORIGINS,
    host: values.ISSUER_HTTP_HOST,
    port: values.ISSUER_HTTP_PORT,
    rpcUrl: values.ISSUER_RPC_URL,
    deployment,
    providerId: values.ISSUER_PROVIDER_ID,
    providerSource,
    daemonUrl: values.ISSUER_SIGNER_DAEMON_URL,
    rootApiKeyFile: values.ISSUER_SIGNER_ROOT_API_KEY_FILE,
    publisherKeystore: values.ISSUER_PUBLISHER_KEYSTORE,
    publisherPasswordFile: values.ISSUER_PUBLISHER_PASSWORD_FILE,
    stateDir: values.ISSUER_STATE_DIR,
    baseIssuanceFile:
      values.ISSUER_BASE_ISSUANCE_FILE ?? `${values.ISSUER_STATE_DIR}/issuance.json`,
    baseIssuanceRequired: values.ISSUER_BASE_ISSUANCE_FILE !== undefined,
    clientIpHeader: values.ISSUER_CLIENT_IP_HEADER,
    jurisdictionIds: values.ISSUER_JURISDICTION_IDS,
    credentialLifetimeSeconds: values.ISSUER_CREDENTIAL_LIFETIME_SECONDS,
    proofGraceSeconds: values.ISSUER_PROOF_GRACE_SECONDS,
    signingWindowSeconds: values.ISSUER_SIGNING_WINDOW_SECONDS,
    rateLimits: {
      windowSeconds: values.ISSUER_RATE_WINDOW_SECONDS,
      perIp: values.ISSUER_RATE_LIMIT_PER_IP,
      perHolder: values.ISSUER_RATE_LIMIT_PER_HOLDER,
      global: values.ISSUER_RATE_LIMIT_GLOBAL,
      rpContextsPerPrefix: values.ISSUER_RATE_LIMIT_RP_CONTEXTS_PER_PREFIX,
      rejectsPerIp: values.ISSUER_RATE_LIMIT_REJECTS_PER_IP,
      newHoldersPerIpPerDay: values.ISSUER_NEW_HOLDERS_PER_IP_PER_DAY,
    },
    maxHolders: values.ISSUER_MAX_HOLDERS,
    maxPending: values.ISSUER_MAX_PENDING,
    providerCheckIntervalSeconds: values.ISSUER_PROVIDER_CHECK_INTERVAL_SECONDS,
    signalProviders: resolveSignalProviders(values, deployment),
    signalConfigWeights: values.ISSUER_SIGNAL_CONFIG_WEIGHTS,
    worldId,
  };
}

/** A secret file's contents with one trailing newline removed; refuses an empty file. */
export function readSecretFile(path: string, what: string): string {
  const value = readFileSync(path, "utf8").replace(/\r?\n$/, "");
  if (value === "") throw new ConfigError(`${what} file is empty`);
  return value;
}
