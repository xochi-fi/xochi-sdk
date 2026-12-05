/**
 * Reference signing daemon -- env var parsing.
 *
 * The daemon is a thin HTTP wrapper around `@xochi/provider`'s signers. The
 * signing key lives in a PKCS#11 token (`SIGNER_PKCS11_*`); the raw-hex key
 * (`SIGNER_PRIVATE_KEY_HEX`) is development-only and refused unless
 * `SIGNER_DEV_RAW_KEY=1` opts in.
 *
 * The signing policy is pinned here rather than taken from request bodies: the
 * daemon signs only for one Oracle deployment (chain ID + address), only fresh
 * timestamps, and (optionally) only one provider ID. A caller holding a valid
 * credential cannot redirect the key at another chain, another Oracle, or a
 * backdated/future-dated bundle.
 */

import { z } from "zod";

/** Where the signing key lives. */
export type SignerSource =
  | {
      kind: "pkcs11";
      /** Vendor PKCS#11 module path. */
      modulePath: string;
      /** Token label. */
      tokenLabel: string;
      /** File holding the user PIN (trailing newline ignored). */
      pinFile: string;
      /** `CKA_LABEL` of the key pair. */
      keyLabel: string | undefined;
      /** `CKA_ID` of the key pair, hex. */
      keyId: string | undefined;
      /** Accept a key imported into the token rather than generated on it. */
      allowImportedKey: boolean;
    }
  | {
      /** Development only: an extractable key from an env var. */
      kind: "dev-raw-key";
      /** Hex-encoded secp256k1 signing key (32 bytes, "0x..."-prefixed or bare). */
      keyHex: string;
    };

export interface DaemonConfig {
  /** Bind address. Default 127.0.0.1 (localhost-only). */
  host: string;
  /** Listen port. Default 8548. */
  port: number;
  /** Signing key source: a PKCS#11 token, or a development-only raw key. */
  signer: SignerSource;
  /** Bearer token for the signal routes (/sign, /sign-multi) and /pubkey-hash. */
  apiKey: string | undefined;
  /**
   * Bearer token for /sign-credential-root (and /pubkey-hash). Must differ from
   * `apiKey`. Unset (and no `credentialRootClientCns`) disables the route.
   */
  credentialRootApiKey: string | undefined;
  /** Path to TLS server certificate (PEM). Both this and `tlsKeyPath` enable HTTPS. */
  tlsCertPath: string | undefined;
  /** Path to TLS server key (PEM). */
  tlsKeyPath: string | undefined;
  /** Path to a CA cert that signs client certs. Setting this enables mTLS (rejects unauth). */
  clientCaPath: string | undefined;
  /**
   * mTLS: client-cert CNs allowed on the signal routes. Unset means any
   * CA-signed cert whose CN is not in `credentialRootClientCns`.
   */
  signalsClientCns: string[] | undefined;
  /** mTLS: client-cert CNs allowed on /sign-credential-root. Unset disables the route. */
  credentialRootClientCns: string[] | undefined;
  /** Path to write JSONL audit log. Default stdout. */
  auditLogPath: string | undefined;
  /** Provider label surfaced in audit logs. */
  providerLabel: string;
  /** Chain ID of the only Oracle deployment this daemon signs for. */
  chainId: bigint;
  /** Address of the only Oracle deployment this daemon signs for. */
  oracleAddress: `0x${string}`;
  /** If set, /sign-credential-root signs only for this provider ID. */
  providerId: bigint | undefined;
  /** Oldest accepted signal timestamp, in seconds before now. */
  maxTimestampAgeSeconds: number;
  /** Furthest-future accepted signal timestamp, in seconds after now (clock skew). */
  maxTimestampSkewSeconds: number;
  /** Longest accepted credential-root signature lifetime (`notAfter - now`), in seconds. */
  credentialRootMaxValiditySeconds: number;
  /**
   * Directory of the persistent /sign-credential-root replay ledger. Required
   * whenever that route is enabled.
   */
  credentialRootLedgerDir: string | undefined;
  /** Permit binding a non-loopback host over plain HTTP. Default false. */
  allowInsecureBind: boolean;
}

const DEFAULT_MAX_TIMESTAMP_AGE_SECONDS = 300;
const DEFAULT_MAX_TIMESTAMP_SKEW_SECONDS = 30;
const DEFAULT_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS = 3600;

/** A 20-byte EVM address, `0x` + 40 hex, any case. */
export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a non-negative integer; got ${raw}`);
  }
  const n = Number(raw);
  if (n > max) {
    throw new Error(`${name} must be <= ${String(max)}; got ${raw}`);
  }
  return n;
}

function envList(env: NodeJS.ProcessEnv, name: string): string[] | undefined {
  const raw = env[name];
  if (raw === undefined || raw === "") return undefined;
  const items = raw.split(",").map((s) => s.trim());
  if (items.some((s) => s === "")) {
    throw new Error(`${name} must be a comma-separated list with no empty entries; got ${raw}`);
  }
  return items;
}

/** True for addresses that never leave the host. */
function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Refuse to expose the signer over cleartext: a non-loopback bind requires TLS
 * unless explicitly overridden. Enforced by both `loadConfig` and
 * `createDaemonServer`, so a hand-built config cannot skip it.
 */
export function assertSafeBind(config: DaemonConfig): void {
  const tls = Boolean(config.tlsCertPath && config.tlsKeyPath);
  if (!tls && !isLoopbackHost(config.host) && !config.allowInsecureBind) {
    throw new Error(
      `Refusing to bind non-loopback host ${config.host} over plain HTTP: set ` +
        "SIGNER_TLS_CERT/SIGNER_TLS_KEY, bind 127.0.0.1, or set SIGNER_ALLOW_INSECURE_BIND=1",
    );
  }
}

/**
 * Refuse the development raw key on any non-loopback bind, whatever TLS or
 * `SIGNER_ALLOW_INSECURE_BIND` say: a reachable daemon signs through PKCS#11.
 * Enforced by both `loadConfig` and `createDaemonServer`.
 */
export function assertDevKeyLoopback(config: DaemonConfig): void {
  if (config.signer.kind === "dev-raw-key" && !isLoopbackHost(config.host)) {
    throw new Error(
      `Refusing the development raw key (SIGNER_PRIVATE_KEY_HEX) on non-loopback host ${config.host}: ` +
        "configure SIGNER_PKCS11_* or bind 127.0.0.1",
    );
  }
}

/**
 * Enforce route-role separation for parsed and programmatically constructed configs.
 */
export function assertCredentialSeparation(config: DaemonConfig): void {
  if (
    config.apiKey !== undefined &&
    config.credentialRootApiKey !== undefined &&
    config.apiKey === config.credentialRootApiKey
  ) {
    throw new Error("credentialRootApiKey must differ from apiKey");
  }
  if (config.clientCaPath) {
    if (config.credentialRootApiKey !== undefined) {
      throw new Error("credentialRootApiKey is ignored under mTLS");
    }
  } else if (config.signalsClientCns || config.credentialRootClientCns) {
    throw new Error("client CN scope lists require clientCaPath");
  }
  const overlap =
    config.signalsClientCns?.filter((cn) => config.credentialRootClientCns?.includes(cn)) ?? [];
  if (overlap.length > 0) {
    throw new Error(`A client CN may not hold both route scopes; got ${overlap.join(", ")}`);
  }
}

const optional = z
  .string()
  .optional()
  .transform((value) => (value === "" ? undefined : value));
const flag = z
  .enum(["", "0", "1"])
  .optional()
  .transform((value) => value === "1");

const SignerEnvSchema = z
  .object({
    SIGNER_PKCS11_MODULE: optional,
    SIGNER_PKCS11_TOKEN_LABEL: optional,
    SIGNER_PKCS11_PIN_FILE: optional,
    SIGNER_PKCS11_KEY_LABEL: optional,
    SIGNER_PKCS11_KEY_ID: optional.pipe(
      z
        .string()
        .regex(/^(0x)?([0-9a-fA-F]{2})+$/, "must be hex bytes")
        .optional(),
    ),
    SIGNER_PKCS11_ALLOW_IMPORTED_KEY: flag,
    SIGNER_PRIVATE_KEY_HEX: optional,
    SIGNER_DEV_RAW_KEY: flag,
  })
  .transform((env, ctx): SignerSource | typeof z.NEVER => {
    const pkcs11Set =
      env.SIGNER_PKCS11_MODULE !== undefined ||
      env.SIGNER_PKCS11_TOKEN_LABEL !== undefined ||
      env.SIGNER_PKCS11_PIN_FILE !== undefined ||
      env.SIGNER_PKCS11_KEY_LABEL !== undefined ||
      env.SIGNER_PKCS11_KEY_ID !== undefined;
    if (pkcs11Set && env.SIGNER_PRIVATE_KEY_HEX !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "set either SIGNER_PKCS11_* or SIGNER_PRIVATE_KEY_HEX, not both",
      });
      return z.NEVER;
    }
    if (pkcs11Set) {
      const missing = (
        ["SIGNER_PKCS11_MODULE", "SIGNER_PKCS11_TOKEN_LABEL", "SIGNER_PKCS11_PIN_FILE"] as const
      ).filter((name) => env[name] === undefined);
      if (env.SIGNER_PKCS11_KEY_LABEL === undefined && env.SIGNER_PKCS11_KEY_ID === undefined) {
        missing.push("SIGNER_PKCS11_KEY_LABEL or SIGNER_PKCS11_KEY_ID" as never);
      }
      if (missing.length > 0) {
        ctx.addIssue({ code: "custom", message: `PKCS#11 signer needs ${missing.join(", ")}` });
        return z.NEVER;
      }
      return {
        kind: "pkcs11",
        modulePath: env.SIGNER_PKCS11_MODULE as string,
        tokenLabel: env.SIGNER_PKCS11_TOKEN_LABEL as string,
        pinFile: env.SIGNER_PKCS11_PIN_FILE as string,
        keyLabel: env.SIGNER_PKCS11_KEY_LABEL,
        keyId: env.SIGNER_PKCS11_KEY_ID,
        allowImportedKey: env.SIGNER_PKCS11_ALLOW_IMPORTED_KEY,
      };
    }
    if (env.SIGNER_PRIVATE_KEY_HEX !== undefined) {
      if (!env.SIGNER_DEV_RAW_KEY) {
        ctx.addIssue({
          code: "custom",
          message:
            "SIGNER_PRIVATE_KEY_HEX is development-only; set SIGNER_DEV_RAW_KEY=1 to use it, or configure SIGNER_PKCS11_*",
        });
        return z.NEVER;
      }
      return { kind: "dev-raw-key", keyHex: env.SIGNER_PRIVATE_KEY_HEX };
    }
    ctx.addIssue({
      code: "custom",
      message:
        "a signing key is required: SIGNER_PKCS11_* (or SIGNER_PRIVATE_KEY_HEX for development)",
    });
    return z.NEVER;
  });

/** Parse the signing-key source from the environment. */
export function loadSignerSource(env: NodeJS.ProcessEnv): SignerSource {
  const parsed = SignerEnvSchema.safeParse(env);
  if (!parsed.success) {
    // Messages and variable names only: values may be key material.
    throw new Error(
      parsed.error.issues
        .map((issue) =>
          issue.path.length > 0 ? `${issue.path.join(".")} ${issue.message}` : issue.message,
        )
        .join("; "),
    );
  }
  return parsed.data;
}

/** True when a credential can reach /sign-credential-root. */
export function credentialRootRouteEnabled(config: DaemonConfig): boolean {
  return config.clientCaPath
    ? config.credentialRootClientCns !== undefined
    : config.credentialRootApiKey !== undefined;
}

/**
 * Refuse a config that enables /sign-credential-root without a replay ledger.
 * Enforced by `loadConfig` and `createDaemonServer`.
 */
export function assertCredentialRootLedger(config: DaemonConfig): void {
  if (credentialRootRouteEnabled(config) && config.credentialRootLedgerDir === undefined) {
    throw new Error(
      "/sign-credential-root is enabled but SIGNER_CREDENTIAL_ROOT_LEDGER_DIR is not set",
    );
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): DaemonConfig {
  const signer = loadSignerSource(env);

  const tlsCertPath = env.SIGNER_TLS_CERT;
  const tlsKeyPath = env.SIGNER_TLS_KEY;
  if ((tlsCertPath && !tlsKeyPath) || (!tlsCertPath && tlsKeyPath)) {
    throw new Error("SIGNER_TLS_CERT and SIGNER_TLS_KEY must be set together");
  }
  const clientCaPath = env.SIGNER_CLIENT_CA;
  if (clientCaPath && !tlsCertPath) {
    throw new Error("SIGNER_CLIENT_CA requires SIGNER_TLS_CERT/SIGNER_TLS_KEY (mTLS implies TLS)");
  }

  const apiKey = env.SIGNER_API_KEY;
  // mTLS-only mode: when client cert verification is on, also having a bearer
  // token is fine but discouraged (two auth modes invite confusion). Refuse
  // *unauthenticated* operation -- the daemon must have at least one of mTLS
  // or bearer key.
  if (!clientCaPath && !apiKey) {
    throw new Error(
      "Refusing to start: must configure SIGNER_API_KEY or SIGNER_CLIENT_CA (no auth = key oracle for the world)",
    );
  }

  // Credential-root signing authorizes a publisher to mint credential roots,
  // a different trust role from signal signing (EIP712CredentialRoot keeps the
  // HSM key and the publisher separate). It gets its own credential.
  const credentialRootApiKey = env.SIGNER_CREDENTIAL_ROOT_API_KEY;
  const signalsClientCns = envList(env, "SIGNER_SIGNALS_CLIENT_CNS");
  const credentialRootClientCns = envList(env, "SIGNER_CREDENTIAL_ROOT_CLIENT_CNS");
  if (credentialRootApiKey && clientCaPath) {
    throw new Error(
      "SIGNER_CREDENTIAL_ROOT_API_KEY is ignored under mTLS; use SIGNER_CREDENTIAL_ROOT_CLIENT_CNS",
    );
  }
  if (credentialRootApiKey && credentialRootApiKey === apiKey) {
    throw new Error("SIGNER_CREDENTIAL_ROOT_API_KEY must differ from SIGNER_API_KEY");
  }
  if ((signalsClientCns || credentialRootClientCns) && !clientCaPath) {
    throw new Error(
      "SIGNER_SIGNALS_CLIENT_CNS / SIGNER_CREDENTIAL_ROOT_CLIENT_CNS require SIGNER_CLIENT_CA",
    );
  }
  const overlap = signalsClientCns?.filter((cn) => credentialRootClientCns?.includes(cn)) ?? [];
  if (overlap.length > 0) {
    throw new Error(
      `A client CN may not hold both signal and credential-root scopes; got ${overlap.join(", ")}`,
    );
  }

  const chainIdRaw = env.SIGNER_CHAIN_ID;
  if (!chainIdRaw || !/^[1-9]\d*$/.test(chainIdRaw)) {
    throw new Error(
      `SIGNER_CHAIN_ID is required (positive decimal chain ID of the Oracle); got ${String(chainIdRaw)}`,
    );
  }
  const oracleAddress = env.SIGNER_ORACLE_ADDRESS;
  if (!oracleAddress || !ADDRESS_RE.test(oracleAddress)) {
    throw new Error(
      `SIGNER_ORACLE_ADDRESS is required (0x-prefixed 20-byte Oracle address); got ${String(oracleAddress)}`,
    );
  }
  const providerIdRaw = env.SIGNER_PROVIDER_ID;
  if (providerIdRaw !== undefined && providerIdRaw !== "" && !/^\d+$/.test(providerIdRaw)) {
    throw new Error(`SIGNER_PROVIDER_ID must be a decimal integer; got ${providerIdRaw}`);
  }

  const insecure = env.SIGNER_ALLOW_INSECURE_BIND;
  if (insecure !== undefined && insecure !== "" && insecure !== "0" && insecure !== "1") {
    throw new Error(`SIGNER_ALLOW_INSECURE_BIND must be 0 or 1; got ${insecure}`);
  }

  const config: DaemonConfig = {
    host: env.SIGNER_HTTP_HOST ?? "127.0.0.1",
    port: envInt(env, "SIGNER_HTTP_PORT", 8548, 65535),
    signer,
    apiKey: apiKey ?? undefined,
    credentialRootApiKey: credentialRootApiKey ?? undefined,
    tlsCertPath: tlsCertPath ?? undefined,
    tlsKeyPath: tlsKeyPath ?? undefined,
    clientCaPath: clientCaPath ?? undefined,
    signalsClientCns,
    credentialRootClientCns,
    auditLogPath: env.SIGNER_AUDIT_LOG ?? undefined,
    providerLabel: env.SIGNER_PROVIDER_LABEL ?? "xochi-provider",
    chainId: BigInt(chainIdRaw),
    oracleAddress: oracleAddress as `0x${string}`,
    providerId: providerIdRaw ? BigInt(providerIdRaw) : undefined,
    maxTimestampAgeSeconds: envInt(
      env,
      "SIGNER_MAX_TIMESTAMP_AGE_SECONDS",
      DEFAULT_MAX_TIMESTAMP_AGE_SECONDS,
      86_400,
    ),
    maxTimestampSkewSeconds: envInt(
      env,
      "SIGNER_MAX_TIMESTAMP_SKEW_SECONDS",
      DEFAULT_MAX_TIMESTAMP_SKEW_SECONDS,
      3600,
    ),
    credentialRootMaxValiditySeconds: envInt(
      env,
      "SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS",
      DEFAULT_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS,
      172_800,
    ),
    credentialRootLedgerDir:
      env.SIGNER_CREDENTIAL_ROOT_LEDGER_DIR === ""
        ? undefined
        : env.SIGNER_CREDENTIAL_ROOT_LEDGER_DIR,
    allowInsecureBind: insecure === "1",
  };
  assertSafeBind(config);
  assertDevKeyLoopback(config);
  assertCredentialSeparation(config);
  assertCredentialRootLedger(config);
  return config;
}
