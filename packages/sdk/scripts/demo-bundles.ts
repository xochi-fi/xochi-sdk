#!/usr/bin/env -S npx tsx
/**
 * Live demo: produce and verify 0x04 / 0x07 / 0x09 proof bundles against a
 * published ERC-8262 testnet deployment (Base Sepolia 84532 or Ethereum
 * Sepolia 11155111).
 *
 * Addresses come from the deployment file only: the vendored copy
 * (`getDeployment`, which refuses until ERC-8262 publishes the chain) or
 * `DEPLOYMENT_FILE` (a `deployments/<chainId>.json`). For each requested type
 * it builds the bundle, submits it from the holder's account and reads the
 * attestation back.
 *
 *   CHAIN_ID=84532 RPC_URL=https://sepolia.base.org \
 *   SUBMITTER_KEY_FILE=./holder.key PROOF_TYPES=4,7,9 \
 *   CREDENTIAL_FILE=./credential.json \
 *   SIGNER_URL=https://provider-1/  SIGNER_API_KEY_FILE=./provider-1.key \
 *   SIGNER_URLS=https://provider-1/,https://provider-2/ SIGNER_API_KEY_FILES=./p1.key,./p2.key \
 *   npx tsx packages/sdk/scripts/demo-bundles.ts
 *
 * - 0x04 needs CREDENTIAL_FILE: the holder's issued credential (JSON of
 *   `IssuedCredential`, numbers as decimal strings) whose root the provider
 *   has published on this deployment.
 * - 0x07 needs one provider signing daemon (`/sign`, packages/provider/daemon)
 *   pinned to this chain and Oracle; 0x09 needs at least two (`/sign-multi`,
 *   one slot each).
 * Keys and API keys are read from files and never printed.
 */

import { readFileSync } from "node:fs";

import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  hexToBytes,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getBlock } from "viem/actions";
import { z } from "zod";

import { BundledCircuitLoader } from "../src/circuits.js";
import {
  ERC8262Oracle,
  ERC8262Prover,
  PROOF_TYPES,
  ProofBundler,
  getDeployment,
  parseDeployment,
  submitBundle,
  type IssuedCredential,
  type ProofBundle,
} from "../src/index.js";

const hex = z.string().regex(/^0x[0-9a-fA-F]*$/);
const decimal = z.string().regex(/^\d+$/);

const EnvSchema = z.object({
  CHAIN_ID: z.enum(["84532", "11155111"]).transform(Number),
  RPC_URL: z.url(),
  SUBMITTER_KEY_FILE: z.string().min(1),
  DEPLOYMENT_FILE: z.string().min(1).optional(),
  PROOF_TYPES: z
    .string()
    .default("4")
    .transform((value) => value.split(",").map((type) => Number(type.trim())))
    .pipe(z.array(z.union([z.literal(4), z.literal(7), z.literal(9)])).min(1)),
  JURISDICTION_ID: z.string().default("0").transform(Number).pipe(z.number().int().min(0).max(4)),
  PROVIDER_SET_HASH: hex.length(66).optional(),
  CREDENTIAL_FILE: z.string().min(1).optional(),
  SIGNER_URL: z.url().optional(),
  SIGNER_API_KEY_FILE: z.string().min(1).optional(),
  SIGNER_URLS: z.string().optional(),
  SIGNER_API_KEY_FILES: z.string().optional(),
});

const CredentialFileSchema = z.object({
  providerId: decimal,
  submitter: z.string(),
  credentialType: z.number().int(),
  credentialAttribute: decimal,
  expiryTimestamp: decimal,
  credentialRoot: hex.length(66),
  merkleIndex: decimal,
  merklePath: z.array(hex.length(66)).length(20),
});

const SignedResponseSchema = z.object({
  signature: hex,
  pubkeyX: hex,
  pubkeyY: hex,
  signerPubkeyHash: hex,
  payloadHash: hex,
});

/** PROVIDER_SET_HASH default: the single-provider set the SDK tests use. */
const DEFAULT_PROVIDER_SET_HASH: Hex =
  "0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2";
const SIGNALS = [25, 0, 0, 0, 0, 0, 0, 0];
const WEIGHTS = [100, 0, 0, 0, 0, 0, 0, 0];

const log = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function secret(path: string): string {
  const value = readFileSync(path, "utf8").trim();
  if (value === "") throw new Error(`${path} is empty`);
  return value;
}

async function sign(
  url: string,
  apiKey: string,
  route: "/sign" | "/sign-multi",
  body: Record<string, unknown>,
): Promise<z.infer<typeof SignedResponseSchema>> {
  const response = await fetch(new URL(route, url), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    // The body of a failed request may be anything (a proxy's HTML page): report it as text.
    const body = await response.text();
    throw new Error(
      `${route} on ${new URL(url).host} returned ${String(response.status)}: ${body.slice(0, 500)}`,
    );
  }
  return SignedResponseSchema.parse(await response.json());
}

async function main(): Promise<void> {
  const env = EnvSchema.parse(process.env);
  const deployment = env.DEPLOYMENT_FILE
    ? parseDeployment(JSON.parse(readFileSync(env.DEPLOYMENT_FILE, "utf8")), env.CHAIN_ID)
    : getDeployment(env.CHAIN_ID);
  const oracleAddress = deployment.contracts.ERC8262Oracle;
  const chain = defineChain({
    id: deployment.chainId,
    name: deployment.network,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [env.RPC_URL] } },
  });
  const account = privateKeyToAccount(secret(env.SUBMITTER_KEY_FILE) as Hex);
  const publicClient = createPublicClient({ chain, transport: http(env.RPC_URL) });
  const walletClient = createWalletClient({ chain, transport: http(env.RPC_URL), account });
  const oracle = new ERC8262Oracle(oracleAddress, publicClient);
  const prover = new ERC8262Prover(new BundledCircuitLoader(), { client: publicClient });
  const bundler = new ProofBundler(prover, deployment);
  const providerSetHash = (env.PROVIDER_SET_HASH ?? DEFAULT_PROVIDER_SET_HASH) as Hex;
  const submitter = account.address;
  log(
    `chain ${String(deployment.chainId)} (${deployment.network}) Oracle ${oracleAddress} submitter ${submitter}`,
  );

  const chainNow = async (): Promise<bigint> =>
    (await getBlock(publicClient, { blockTag: "latest" })).timestamp;

  const land = async (bundle: ProofBundle): Promise<void> => {
    const hash = await submitBundle({ publicClient, walletClient, deployment }, bundle);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`submitCompliance ${hash} reverted`);
    const { valid, attestation } = await oracle.checkComplianceByType(
      submitter,
      bundle.jurisdictionId,
      bundle.proofType,
    );
    if (!valid || attestation.proofType !== bundle.proofType) {
      throw new Error(`0x0${String(bundle.proofType)} attestation not readable after ${hash}`);
    }
    log(`0x0${String(bundle.proofType)} verified: ${deployment.explorer}/tx/${hash}`);
  };

  try {
    for (const proofType of env.PROOF_TYPES) {
      if (proofType === PROOF_TYPES.ATTESTATION) {
        if (!env.CREDENTIAL_FILE) throw new Error("0x04 needs CREDENTIAL_FILE");
        const raw = CredentialFileSchema.parse(
          JSON.parse(readFileSync(env.CREDENTIAL_FILE, "utf8")),
        );
        const credential: IssuedCredential = {
          providerId: BigInt(raw.providerId),
          submitter: getAddress(raw.submitter),
          credentialType: raw.credentialType,
          credentialAttribute: BigInt(raw.credentialAttribute),
          expiryTimestamp: BigInt(raw.expiryTimestamp),
          credentialRoot: raw.credentialRoot as Hex,
          merkleIndex: BigInt(raw.merkleIndex),
          merklePath: raw.merklePath as Hex[],
        };
        if (credential.submitter !== submitter) {
          throw new Error(`credential is issued to ${credential.submitter}, not the submitter`);
        }
        if (!(await oracle.isValidCredentialRoot(credential.credentialRoot))) {
          throw new Error(
            `credential root ${credential.credentialRoot} is not valid on this Oracle`,
          );
        }
        await land(await bundler.attestation({ credential, jurisdictionId: env.JURISDICTION_ID }));
      } else if (proofType === PROOF_TYPES.COMPLIANCE_SIGNED) {
        if (!env.SIGNER_URL || !env.SIGNER_API_KEY_FILE) {
          throw new Error("0x07 needs SIGNER_URL and SIGNER_API_KEY_FILE");
        }
        const timestamp = await chainNow();
        const signed = await sign(env.SIGNER_URL, secret(env.SIGNER_API_KEY_FILE), "/sign", {
          proofType: 7,
          chainId: deployment.chainId,
          oracleAddress,
          providerSetHash,
          signals: SIGNALS,
          weights: WEIGHTS,
          timestamp: timestamp.toString(),
          submitter,
        });
        await land(
          await bundler.complianceSigned({
            score: 25,
            jurisdictionId: env.JURISDICTION_ID,
            providerSetHash,
            timestamp: timestamp.toString(),
            submitter,
            signedBundle: {
              signature: hexToBytes(signed.signature as Hex),
              pubkeyX: hexToBytes(signed.pubkeyX as Hex),
              pubkeyY: hexToBytes(signed.pubkeyY as Hex),
              signerPubkeyHash: hexToBytes(signed.signerPubkeyHash as Hex),
            },
          }),
        );
      } else {
        const urls = (env.SIGNER_URLS ?? "").split(",").filter(Boolean);
        const keyFiles = (env.SIGNER_API_KEY_FILES ?? "").split(",").filter(Boolean);
        if (urls.length < 2 || urls.length !== keyFiles.length || urls.length > 5) {
          throw new Error("0x09 needs 2-5 SIGNER_URLS and as many SIGNER_API_KEY_FILES");
        }
        const timestamp = await chainNow();
        const slots = await Promise.all(
          urls.map(async (url, slotIndex) => {
            const signed = await sign(url, secret(keyFiles[slotIndex] as string), "/sign-multi", {
              slotIndex,
              chainId: deployment.chainId,
              oracleAddress,
              jurisdictionId: env.JURISDICTION_ID,
              providerSetHash,
              configHash: deployment.providerConfig.configHash,
              signals: SIGNALS,
              weights: WEIGHTS,
              timestamp: timestamp.toString(),
              submitter,
            });
            return {
              signals: SIGNALS,
              weights: WEIGHTS,
              pubkeyX: hexToBytes(signed.pubkeyX as Hex),
              pubkeyY: hexToBytes(signed.pubkeyY as Hex),
              signature: hexToBytes(signed.signature as Hex),
              signerPubkeyHash: hexToBytes(signed.signerPubkeyHash as Hex),
            };
          }),
        );
        await land(
          await bundler.complianceMultiSigned({
            jurisdictionId: env.JURISDICTION_ID as 0 | 1 | 2 | 3 | 4,
            thresholdM: slots.length,
            providerSetHash,
            timestamp: timestamp.toString(),
            submitter: submitter as Address,
            slots: [...slots, ...Array<null>(5 - slots.length).fill(null)],
          }),
        );
      }
    }
  } finally {
    await prover.destroy();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `demo-bundles failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
