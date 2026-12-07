/**
 * Entry point: `node --experimental-strip-types packages/issuer/src/main.ts`
 * (cwd the xochi-sdk checkout, `@xochi/sdk` and `@xochi/provider` built).
 *
 * Startup refuses a configuration, key file or state file it cannot use
 * (exit 1). What depends on the chain or the daemon (the Oracle's signer and
 * publisher, the daemon's health) is not a startup condition: `GET /healthz`
 * reports it, so the service comes up before a rotation finishes and recovers
 * without a restart. SIGTERM / SIGINT stop intake, let the request in flight
 * finish, then exit.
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
  const store = await IssuerStore.open(
    config.stateDir,
    config.baseIssuanceFile,
    {
      providerId: config.providerId,
      chainId: config.deployment.chainId,
      oracle: getAddress(config.deployment.contracts.ERC8262Oracle),
    },
    config.baseIssuanceRequired,
  );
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
  });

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
    signalProviders: config.signalProviders.map((provider) => provider.providerId).join(","),
    publisher: publisher.address,
    holders: store.holders.length,
    lastEpoch: store.lastEpoch.toString(),
  });

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.log("info", "stopping", { signal });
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
