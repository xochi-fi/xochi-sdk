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
} from "viem";
import { readContract } from "viem/actions";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import type { Deployment } from "@xochi/sdk/deployments";
import type { CircuitLoader, CompiledCircuit, IssuedCredential, ProofBundle } from "@xochi/sdk";

import {
  IssuedCredentialResponseSchema,
  credentialRequestMessage,
  type CredentialRequest,
} from "./request.js";

/** Proof type 0x04, ATTESTATION. */
export const CREDENTIAL_PROOF_TYPE = 0x04;

/** Offer renewal this long before the attestation expires (the Oracle's TTL is 24 h). */
export const RENEW_WINDOW_SECONDS = 2 * 60 * 60;

export type CredentialStatus =
  | { state: "none" }
  | { state: "valid"; recordedAt: number; expiresAt: number; renewDue: boolean }
  | { state: "expired"; recordedAt: number; expiresAt: number };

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
 * Ask the issuer for the holder's credential. `sign` signs the EIP-191 request
 * message with the holder's own wallet.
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
  const unsigned = {
    chainId: params.deployment.chainId,
    oracle: params.deployment.contracts.ERC8262Oracle,
    holder,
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
  const body: unknown = await response.json();
  if (!response.ok) {
    const reason =
      typeof body === "object" && body !== null && "error" in body ? String(body.error) : "";
    throw new Error(
      `The credential issuer refused the request (${String(response.status)}) ${reason}`.trim(),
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

/** Submit a proved bundle from the holder's wallet and wait for it to land. */
export async function submitCredential(params: {
  bundle: ProofBundle;
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain | undefined, Account>;
}): Promise<Hex> {
  const sdk = await import("@xochi/sdk");
  const hash = await sdk.submitBundle(
    { publicClient: params.publicClient, walletClient: params.walletClient },
    params.bundle,
  );
  const receipt = await params.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success")
    throw new Error(`The credential proof transaction ${hash} reverted`);
  return hash;
}

/** The holder's latest 0x04 attestation for `jurisdictionId`, judged at `now` (chain seconds). */
export async function readCredentialStatus(params: {
  publicClient: PublicClient;
  deployment: Deployment;
  holder: Address;
  jurisdictionId: number;
  now: number;
}): Promise<CredentialStatus> {
  const [valid, attestation] = await readContract(params.publicClient, {
    address: params.deployment.contracts.ERC8262Oracle,
    abi: ORACLE_ABI,
    functionName: "checkComplianceByType",
    args: [params.holder, params.jurisdictionId, CREDENTIAL_PROOF_TYPE],
  });
  const recordedAt = Number(attestation.timestamp);
  if (recordedAt === 0) return { state: "none" };
  const expiresAt = Number(attestation.expiresAt);
  if (!valid || expiresAt <= params.now) return { state: "expired", recordedAt, expiresAt };
  return {
    state: "valid",
    recordedAt,
    expiresAt,
    renewDue: expiresAt - params.now <= RENEW_WINDOW_SECONDS,
  };
}
