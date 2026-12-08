/**
 * Entry point: `node --experimental-strip-types packages/issuer/src/main.ts`
 * (cwd the xochi-sdk checkout, `@xochi/sdk` and `@xochi/provider` built).
 *
 * Startup refuses a configuration, key file or state file it cannot use
 * (exit 1). What depends on the chain or the daemon (the Oracle's signer and
 * publisher, the daemon's health) is not a startup condition: `GET /healthz`
 * reports it, so the service comes up before a rotation finishes and recovers
 * without a restart. The exception is a provider outside the deployment config
 * (`providerSource: "oracle"`, World ID's provider 4): no deployment file pins
 * it, so startup reads its publisher and signer from the Oracle and refuses to
 * start unless they are this publisher and the daemon's key; the provider
 * check timer reads them again. SIGTERM / SIGINT stop intake, let the request
 * in flight finish, then exit.
 */

import { Barretenberg } from "@aztec-foundation/bb.js";
import { getAddress } from "viem";

import { loadConfig, readSecretFile } from "./config.ts";
import { SigningDaemonClient } from "./daemon-client.ts";
import { CredentialIssuer } from "./issuer.ts";
import { loadPublisherAccount } from "./keystore.ts";
import { createLogger, formatError } from "./log.ts";
import { createIssuerServer } from "./server.ts";
import { SignalCollector, resolveSignalProviderSet } from "./signals.ts";
import { IssuerStore } from "./store.ts";
import { NullifierStore } from "./world-id/nullifiers.ts";
import { RpNonceBook, loadRpSigner } from "./world-id/rp.ts";
import { WorldIdVerifier } from "./world-id/verify.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const publisher = loadPublisherAccount(
    config.publisherKeystore,
    readSecretFile(config.publisherPasswordFile, "ISSUER_PUBLISHER_PASSWORD_FILE"),
  );
  const daemon = new SigningDaemonClient(
    config.daemonUrl,
    readSecretFile(config.rootApiKeyFile, "ISSUER_SIGNER_ROOT_API_KEY_FILE"),
  );
  const identity = {
    providerId: config.providerId,
    chainId: config.deployment.chainId,
    oracle: getAddress(config.deployment.contracts.ERC8262Oracle),
  };
  const store = await IssuerStore.open(
    config.stateDir,
    config.baseIssuanceFile,
    identity,
    config.baseIssuanceRequired,
    config.worldId?.action,
  );
  const worldId =
    config.worldId === undefined
      ? undefined
      : {
          config: config.worldId,
          rpSigner: loadRpSigner(
            readSecretFile(config.worldId.signingKeyFile, "ISSUER_WORLD_ID_SIGNING_KEY_FILE"),
            config.worldId.rpId,
            config.worldId.signerAddress,
          ),
          verifier: new WorldIdVerifier({
            baseUrl: config.worldId.verifyUrl,
            rpId: config.worldId.rpId,
            action: config.worldId.action,
            environment: config.worldId.environment,
          }),
          rpNonces: new RpNonceBook(),
          nullifiers: await NullifierStore.open(
            store.directory,
            identity,
            config.worldId.action,
            store.worldIdSummary,
          ),
        };
  const logger = createLogger(store.logSalt);
  const api = await Barretenberg.new();
  const signals =
    config.signalProviders.length === 0
      ? undefined
      : new SignalCollector(
          config.signalProviders.map((provider) => ({
            ...provider,
            apiKey: readSecretFile(
              provider.apiKeyFile,
              `ISSUER_SIGNAL_API_KEY_FILES (provider ${String(provider.providerId)})`,
            ),
          })),
          api,
          logger,
          await resolveSignalProviderSet(api, config.deployment, config.signalConfigWeights),
        );
  const issuer = new CredentialIssuer({
    config,
    api,
    store,
    daemon,
    publisher,
    logger,
    ...(signals === undefined ? {} : { signals }),
    ...(worldId === undefined ? {} : { worldId }),
  });

  // A provider outside the config is pinned by the Oracle, not the deployment file.
  await issuer.verifyOracleProvider();
  // The timer's merged issuance reflects the operator file as of this start.
  await issuer.start();

  const server = createIssuerServer(config, issuer, logger);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  logger.log("info", "started", {
    origin: config.publicOrigin,
    listen: `${config.host}:${String(config.port)}`,
    chainId: config.deployment.chainId,
    oracle: config.deployment.contracts.ERC8262Oracle,
    providerId: config.providerId,
    providerSource: config.providerSource,
    signalProviders: config.signalProviders.map((provider) => provider.providerId).join(","),
    // Public portal values only; the signing key is never logged.
    worldIdAction: config.worldId?.action ?? null,
    worldIdEnvironment: config.worldId?.environment ?? null,
    publisher: publisher.address,
    holders: store.holders.length,
    lastEpoch: store.lastEpoch.toString(),
  });

  // The recovery timer: held reservations (a publish whose outcome was unknown)
  // settle from the chain without a restart. One pass at a time.
  let recovering = false;
  const recoveryTimer =
    config.worldId === undefined
      ? undefined
      : setInterval(() => {
          if (recovering) return;
          recovering = true;
          issuer
            .settleHeld()
            .catch((error: unknown) =>
              logger.log("error", "world_id_recovery_failed", { error: formatError(error) }),
            )
            .finally(() => {
              recovering = false;
            });
        }, config.worldId.recoveryIntervalSeconds * 1_000);

  // The provider check timer (outside-config providers only): the Oracle's
  // publisher and signer read again, issuing stopped while they differ.
  let checking = false;
  const providerTimer =
    config.providerSource !== "oracle"
      ? undefined
      : setInterval(() => {
          if (checking) return;
          checking = true;
          issuer.recheckOracleProvider().finally(() => {
            checking = false;
          });
        }, config.providerCheckIntervalSeconds * 1_000);

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.log("info", "stopping", { signal });
    if (recoveryTimer !== undefined) clearInterval(recoveryTimer);
    if (providerTimer !== undefined) clearInterval(providerTimer);
    server.close((error) => {
      if (error) logger.log("error", "server_close_failed", { error: formatError(error) });
    });
    server.closeIdleConnections();
    issuer
      .drain()
      .then(() => api.destroy())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          logger.log("error", "shutdown_failed", { error: formatError(error) });
          process.exit(1);
        },
      );
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

main().catch((error: unknown) => {
  process.stderr.write(`[xochi-issuer] startup failed: ${formatError(error)}\n`);
  process.exit(1);
});
