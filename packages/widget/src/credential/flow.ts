/**
 * The 0x04 credential proof, framework-free: request the holder's credential
 * from the issuer, prove it client-side with bb.js, submit it to the Oracle of
 * the configured deployment, and read the attestation's status back.
 *
 * `@xochi/sdk`'s prover (bb.js + noir_js, several MB of WASM) and the circuit
 * artifact load only through dynamic imports here, so a build with the feature
 * off never fetches them.
 */

import {
  getAddress,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
  WaitForTransactionReceiptTimeoutError,
} from "viem";
import { readContract } from "viem/actions";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import type { Deployment } from "@xochi/sdk/deployments";
import type { CircuitLoader, CompiledCircuit, IssuedCredential, ProofBundle } from "@xochi/sdk";

import {
  IssuedCredentialResponseSchema,
  credentialRequestMessage,
  issuerOrigin,
  newCredentialRequestNonce,
  readCredentialRefusal,
  type CredentialRefusal,
  type CredentialRequest,
  type UnsignedCredentialRequest,
} from "./request.js";

/** Proof type 0x04, ATTESTATION. */
export const CREDENTIAL_PROOF_TYPE = 0x04;

/** Offer renewal this long before the attestation expires (the Oracle's TTL is 24 h). */
export const RENEW_WINDOW_SECONDS = 2 * 60 * 60;

/**
 * The holder's latest 0x04 attestation as the Oracle judges it. `revoked`
 * (guardian-invalidated, or minted by a revoked verifier version) is distinct
 * from `expired`; `invalid` covers any other reason the Oracle reports it not
 * live while it is unexpired and unrevoked.
 */
export type CredentialStatus =
  | { state: "none" }
  | (RecordedAttestation & { state: "valid"; renewDue: boolean })
  | (RecordedAttestation & { state: "expired" | "revoked" | "invalid" });

/** What the Oracle stores about a recorded 0x04 (chain seconds). */
export interface RecordedAttestation {
  recordedAt: number;
  expiresAt: number;
  /** `keccak256(publicInputs)`: ties the attestation to the transaction that made it. */
  publicInputsHash: Hex;
}

/** Loads only the attestation circuit, from the SDK's bundled artifact. */
export const attestationCircuitLoader: CircuitLoader = {
  async load(name) {
    if (name !== "attestation") throw new Error(`the credential proof loads no ${name} circuit`);
    const artifact = (await import("@xochi/sdk/circuits/attestation.json")) as {
      default: CompiledCircuit;
    };
    return artifact.default;
  },
};

/**
 * The issuer answered with a refusal. `refusal` is read from any issuer
 * version (`readCredentialRefusal`); `retryAtMs` is the device time from which
 * a retry may succeed, when the issuer said (`Retry-After`).
 */
export class CredentialIssuerRefusedError extends Error {
  readonly refusal: CredentialRefusal;
  readonly retryAtMs: number | null;
  constructor(refusal: CredentialRefusal, receivedAtMs: number) {
    super(
      `The credential issuer refused the request (${String(refusal.status)} ${
        refusal.rawCode ?? refusal.code
      }) ${refusal.message}`.trim(),
    );
    this.name = "CredentialIssuerRefusedError";
    this.refusal = refusal;
    this.retryAtMs =
      refusal.retryAfterSeconds === null ? null : receivedAtMs + refusal.retryAfterSeconds * 1_000;
  }
}

/**
 * Ask the issuer for the holder's credential. `sign` signs the EIP-191 request
 * message with the holder's own wallet. Each call signs a fresh nonce, bound
 * to the issuer's origin, chain and Oracle (`request.ts`).
 */
export async function requestCredential(params: {
  issuerUrl: string;
  deployment: Deployment;
  holder: Address;
  sign: (message: string) => Promise<Hex>;
  now: number;
  fetchImpl?: typeof fetch;
}): Promise<IssuedCredential> {
  const holder = getAddress(params.holder);
  const unsigned: UnsignedCredentialRequest = {
    issuer: issuerOrigin(params.issuerUrl),
    chainId: params.deployment.chainId,
    oracle: getAddress(params.deployment.contracts.ERC8262Oracle),
    holder,
    nonce: newCredentialRequestNonce(),
    issuedAt: params.now,
  };
  const request: CredentialRequest = {
    ...unsigned,
    signature: await params.sign(credentialRequestMessage(unsigned)),
  };
  const response = await (params.fetchImpl ?? fetch)(new URL("credentials", params.issuerUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch (cause) {
    // A refusal is still a refusal without a JSON body (a proxy's error page).
    if (!response.ok) body = null;
    else {
      throw new Error(
        `The credential issuer answered ${String(response.status)} with a body that is not JSON`,
        { cause },
      );
    }
  }
  if (!response.ok) {
    const receivedAtMs = Date.now();
    throw new CredentialIssuerRefusedError(
      readCredentialRefusal({
        status: response.status,
        body,
        retryAfterHeader: response.headers.get("retry-after"),
        nowMs: receivedAtMs,
      }),
      receivedAtMs,
    );
  }
  const issued = IssuedCredentialResponseSchema.parse(body);
  if (issued.submitter !== holder) {
    throw new Error("The issuer returned a credential for another address");
  }
  return {
    providerId: BigInt(issued.providerId),
    submitter: issued.submitter,
    credentialType: issued.credentialType,
    credentialAttribute: BigInt(issued.credentialAttribute),
    expiryTimestamp: BigInt(issued.expiryTimestamp),
    credentialRoot: issued.credentialRoot,
    merkleIndex: BigInt(issued.merkleIndex),
    merklePath: issued.merklePath,
  };
}

export interface ProvedCredential {
  bundle: ProofBundle;
  /** Wall-clock milliseconds spent generating the proof (witness + UltraHonk). */
  proveMs: number;
}

/**
 * Prove the credential client-side. The root must be live on the Oracle.
 * `proofTimestamp` is the latest block's timestamp (chain seconds), so the
 * proof is dated by the chain the Oracle judges it on, not the device clock.
 */
export async function proveCredential(params: {
  deployment: Deployment;
  credential: IssuedCredential;
  jurisdictionId: number;
  publicClient: PublicClient;
  proofTimestamp: number;
}): Promise<ProvedCredential> {
  const rootValid = await readContract(params.publicClient, {
    address: params.deployment.contracts.ERC8262Oracle,
    abi: ORACLE_ABI,
    functionName: "isValidCredentialRoot",
    args: [params.credential.credentialRoot],
  });
  if (!rootValid) {
    throw new Error("The credential's root is not live on the Oracle; request a new credential");
  }
  const sdk = await import("@xochi/sdk");
  const prover = new sdk.ERC8262Prover(attestationCircuitLoader, { client: params.publicClient });
  try {
    const bundler = new sdk.ProofBundler(prover, params.deployment);
    const started = performance.now();
    const bundle = await bundler.attestation({
      credential: params.credential,
      jurisdictionId: params.jurisdictionId,
      currentTimestamp: params.proofTimestamp,
    });
    return { bundle, proveMs: performance.now() - started };
  } finally {
    await prover.destroy();
  }
}

/** How long to wait for the 0x04 transaction to land before reporting it as pending. */
export const SUBMIT_RECEIPT_TIMEOUT_MS = 180_000;

/**
 * The transaction was sent but had not landed when the wait ended. `hash` is
 * the last one known (a sped-up replacement's, if the wallet replaced it).
 */
export class CredentialTxPendingError extends Error {
  readonly hash: Hex;
  constructor(hash: Hex, cause: unknown) {
    super(`The credential proof transaction ${hash} is sent but not confirmed yet`, { cause });
    this.name = "CredentialTxPendingError";
    this.hash = hash;
  }
}

/**
 * Submit a proved bundle for `deployment` from the holder's wallet and wait for
 * it to land. `onSent` gets the hash as soon as the wallet sends it, again if
 * the wallet replaces it (sped up or repriced), and the landed one, so a
 * caller keeps it even when the wait times out. Returns the hash of the
 * transaction that landed (`receipt.transactionHash`).
 */
export async function submitCredential(params: {
  bundle: ProofBundle;
  deployment: Deployment;
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain | undefined, Account>;
  onSent: (hash: Hex) => void;
  timeoutMs?: number;
}): Promise<Hex> {
  const sdk = await import("@xochi/sdk");
  // submitBundle checks the bundle's chain and Oracle against this deployment.
  const sent = await sdk.submitBundle(
    {
      publicClient: params.publicClient,
      walletClient: params.walletClient,
      deployment: params.deployment,
    },
    params.bundle,
  );
  let latest = sent;
  params.onSent(sent);
  const receipt = await params.publicClient
    .waitForTransactionReceipt({
      hash: sent,
      timeout: params.timeoutMs ?? SUBMIT_RECEIPT_TIMEOUT_MS,
      onReplaced: (replacement) => {
        latest = replacement.transaction.hash;
        params.onSent(latest);
      },
    })
    .catch((err: unknown) => {
      if (err instanceof WaitForTransactionReceiptTimeoutError) {
        throw new CredentialTxPendingError(latest, err);
      }
      throw err;
    });
  if (receipt.status !== "success") {
    throw new Error(`The credential proof transaction ${receipt.transactionHash} reverted`);
  }
  if (receipt.transactionHash !== latest) params.onSent(receipt.transactionHash);
  return receipt.transactionHash;
}

/**
 * The holder's latest 0x04 attestation for `jurisdictionId`, judged at block
 * `blockNumber` whose timestamp is `now` (chain seconds): every read is pinned
 * to that block, so the Oracle's verdict and `now` agree.
 */
export async function readCredentialStatus(params: {
  publicClient: PublicClient;
  deployment: Deployment;
  holder: Address;
  jurisdictionId: number;
  blockNumber: bigint;
  now: number;
}): Promise<CredentialStatus> {
  const oracle = params.deployment.contracts.ERC8262Oracle;
  const [valid, attestation] = await readContract(params.publicClient, {
    address: oracle,
    abi: ORACLE_ABI,
    functionName: "checkComplianceByType",
    args: [params.holder, params.jurisdictionId, CREDENTIAL_PROOF_TYPE],
    blockNumber: params.blockNumber,
  });
  const recordedAt = Number(attestation.timestamp);
  if (recordedAt === 0) return { state: "none" };
  const expiresAt = Number(attestation.expiresAt);
  const recorded = { recordedAt, expiresAt, publicInputsHash: attestation.publicInputsHash };
  if (valid) {
    return {
      state: "valid",
      ...recorded,
      renewDue: expiresAt - params.now <= RENEW_WINDOW_SECONDS,
    };
  }
  const revoked = await readContract(params.publicClient, {
    address: oracle,
    abi: ORACLE_ABI,
    functionName: "isAttestationRevoked",
    args: [attestation.proofHash],
    blockNumber: params.blockNumber,
  });
  if (revoked) return { state: "revoked", ...recorded };
  // The Oracle keeps an attestation live through `expiresAt` inclusive.
  if (expiresAt < params.now) return { state: "expired", ...recorded };
  return { state: "invalid", ...recorded };
}
