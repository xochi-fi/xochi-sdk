/**
 * Test credential issuer (development and testnets only; not shipped).
 *
 * A provider's issuing service in miniature: `POST /credentials` takes a
 * holder's signed `CredentialRequest`, adds a KYC-basic credential for that
 * holder to the provider's tree, signs the new root with the provider's
 * credential signer (`@xochi/provider`), publishes it from the provider's
 * publisher account, and answers with the holder's issued credential.
 *
 * Every holder that asks gets a credential: this is a test provider. Requests
 * are serialized, so each answer's root is the one just published. It follows
 * the issuer rules in `../credential/request.ts`: a request must name this
 * issuer's origin, its deployment and a fresh chain time, and each nonce is
 * accepted once (a replay gets 409).
 *
 * Not hostable (origin from its listen address, in-process signing, state in
 * memory, no rate limit): the hosted issuer is `packages/issuer`.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { Barretenberg } from "@aztec-foundation/bb.js";
import { CredentialTree, ERC8262Oracle, type Credential } from "@xochi/sdk";
import type { Deployment } from "@xochi/sdk/deployments";
import { bytesToHex, signCredentialRoot, type DigestSigner } from "@xochi/provider";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getBlock } from "viem/actions";

import {
  CREDENTIAL_REQUEST_MAX_AGE_SECONDS,
  CREDENTIAL_REQUEST_MAX_SKEW_SECONDS,
  CredentialRequestSchema,
  credentialRefusalBody,
  credentialRequestMessage,
  credentialRequestTypedData,
  issuerOrigin,
  type CredentialRefusalCode,
} from "../credential/request.js";

export interface TestCredentialIssuerOptions {
  api: Barretenberg;
  deployment: Deployment;
  rpcUrl: string;
  providerId: number;
  /** The provider's registered credential signer. */
  credentialSigner: DigestSigner;
  /** Private key of the provider's registered publisher. */
  publisherKey: Hex;
  /** Credential lifetime from issuance, seconds. Default 30 days. */
  credentialLifetimeSeconds?: number;
  host?: string;
  port?: number;
}

export interface TestCredentialIssuer {
  url: string;
  /** Credential requests received so far (POST /credentials). */
  readonly requests: number;
  close(): Promise<void>;
}

class RequestRefused extends Error {
  readonly status: number;
  readonly code: CredentialRefusalCode;
  constructor(status: number, code: CredentialRefusalCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > 16 * 1024) throw new RequestRefused(413, "MALFORMED", "request too large");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (cause) {
    throw new RequestRefused(400, "MALFORMED", `body is not JSON: ${String(cause)}`);
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(body));
}

export async function startTestCredentialIssuer(
  options: TestCredentialIssuerOptions,
): Promise<TestCredentialIssuer> {
  const { api, deployment, providerId } = options;
  const chain = defineChain({
    id: deployment.chainId,
    name: deployment.network,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [options.rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(options.rpcUrl) });
  const publisher = createWalletClient({
    chain,
    transport: http(options.rpcUrl),
    account: privateKeyToAccount(options.publisherKey),
  });
  const oracle = new ERC8262Oracle(
    deployment.contracts.ERC8262Oracle,
    publicClient,
    publisher,
    chain,
  );
  const lifetime = BigInt(options.credentialLifetimeSeconds ?? 30 * 86_400);
  const credentials: Credential[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let ownOrigin = "";
  /** Accepted nonces and their `issuedAt`, kept until those requests are stale. */
  const usedNonces = new Map<string, bigint>();
  const forgetStaleNonces = (now: bigint): void => {
    for (const [nonce, issuedAt] of usedNonces) {
      if (now - issuedAt > BigInt(CREDENTIAL_REQUEST_MAX_AGE_SECONDS)) usedNonces.delete(nonce);
    }
  };

  const issue = async (body: unknown): Promise<Record<string, unknown>> => {
    const parsed = CredentialRequestSchema.safeParse(body);
    if (!parsed.success) throw new RequestRefused(400, "MALFORMED", "malformed credential request");
    const request = parsed.data;
    if (request.issuer !== ownOrigin) {
      throw new RequestRefused(403, "WRONG_ISSUER", "request is for another issuer");
    }
    if (
      request.chainId !== deployment.chainId ||
      request.oracle !== deployment.contracts.ERC8262Oracle
    ) {
      throw new RequestRefused(403, "WRONG_DEPLOYMENT", "request is for another deployment");
    }
    const now = (await getBlock(publicClient, { blockTag: "latest" })).timestamp;
    if (
      BigInt(request.issuedAt) > now + BigInt(CREDENTIAL_REQUEST_MAX_SKEW_SECONDS) ||
      now - BigInt(request.issuedAt) > BigInt(CREDENTIAL_REQUEST_MAX_AGE_SECONDS)
    ) {
      throw new RequestRefused(403, "REQUEST_EXPIRED", "request is stale or from the future");
    }
    // As `packages/issuer`: typed data, or the legacy text for one release.
    const signed =
      request.format === "eip712"
        ? await publicClient.verifyTypedData({
            address: request.holder,
            ...credentialRequestTypedData(request),
            signature: request.signature,
          })
        : await publicClient.verifyMessage({
            address: request.holder,
            message: credentialRequestMessage(request),
            signature: request.signature,
          });
    if (!signed)
      throw new RequestRefused(403, "BAD_SIGNATURE", "signature does not match the holder");
    // Requests are serialized, so check-then-record cannot race. A nonce is
    // spent once its signature verifies, even if issuing then fails.
    forgetStaleNonces(now);
    if (usedNonces.has(request.nonce))
      throw new RequestRefused(409, "NONCE_REPLAYED", "nonce already used");
    usedNonces.set(request.nonce, BigInt(request.issuedAt));

    const holder: Address = request.holder;
    const credential: Credential = {
      providerId: BigInt(providerId),
      submitter: holder,
      credentialType: 1,
      credentialAttribute: 1n,
      expiryTimestamp: now + lifetime,
    };
    const existing = credentials.findIndex((entry) => entry.submitter === holder);
    if (existing === -1) credentials.push(credential);
    else credentials[existing] = credential;
    const index = existing === -1 ? credentials.length - 1 : existing;

    const tree = await CredentialTree.build(api, credentials);
    const publication = {
      chainId: BigInt(deployment.chainId),
      oracleAddress: deployment.contracts.ERC8262Oracle,
      providerId: BigInt(providerId),
      root: tree.root,
      cid: `xochi-test-issuer:${tree.root}`,
      notBefore: now - 60n,
      notAfter: now + 3600n,
    };
    const signature = await signCredentialRoot(options.credentialSigner, publication);
    const hash = await oracle.publishCredentialRoot(
      providerId,
      publication.root,
      publication.cid,
      publication.notBefore,
      publication.notAfter,
      bytesToHex(signature.signature),
    );
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`publishCredentialRoot ${hash} reverted`);

    const issued = tree.issued(index);
    return {
      providerId: issued.providerId.toString(),
      submitter: issued.submitter,
      credentialType: issued.credentialType,
      credentialAttribute: issued.credentialAttribute.toString(),
      expiryTimestamp: issued.expiryTimestamp.toString(),
      credentialRoot: issued.credentialRoot,
      merkleIndex: issued.merkleIndex.toString(),
      merklePath: issued.merklePath,
    };
  };

  let requests = 0;
  const server: Server = createServer((req, res) => {
    if (req.method === "OPTIONS") {
      send(res, 204, {});
      return;
    }
    if (req.method !== "POST" || req.url !== "/credentials") {
      send(res, 404, credentialRefusalBody("NOT_FOUND", "not found"));
      return;
    }
    requests += 1;
    const run = queue.then(async () => issue(await readJson(req)));
    // The queue only orders requests; each failure is reported by the handler below.
    queue = run.catch(() => undefined);
    run.then(
      (issued) => send(res, 200, issued),
      (error: unknown) => {
        if (error instanceof RequestRefused) {
          send(res, error.status, credentialRefusalBody(error.code, error.message));
          return;
        }
        console.error("[test-credential-issuer] issuing failed", error);
        send(res, 500, credentialRefusalBody("INTERNAL", "issuing failed"));
      },
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const url = `http://${address.address}:${String(address.port)}/`;
  ownOrigin = issuerOrigin(url);
  return {
    url,
    get requests() {
      return requests;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
