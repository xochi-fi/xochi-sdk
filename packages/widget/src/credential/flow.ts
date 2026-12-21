/**
 * The 0x04 credential proof and the 0x09 compliance proof, framework-free:
 * request the holder's credential (0x04) or providers' signed signals (0x09)
 * from the issuer, prove client-side with bb.js, submit to the Oracle of the
 * configured deployment, and read the attestation's status back.
 *
 * `@xochi/sdk`'s prover (bb.js + noir_js, several MB of WASM) and the circuit
 * artifact load only through dynamic imports here, so a build with the feature
 * off never fetches them.
 */

import {
  getAddress,
  hexToBytes,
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
import { configProviders, type Deployment } from "@xochi/sdk/deployments";
import type {
  CircuitLoader,
  CompiledCircuit,
  IssuedCredential,
  MultiSignedSlot,
  ProofBundle,
} from "@xochi/sdk";
import { MAX_PROVIDERS_MULTI, MIN_MULTI_PROVIDER_THRESHOLDS } from "@xochi/sdk/constants";

import {
  COMPLIANCE_SIGNALS_PATH,
  ComplianceSignalsResponseSchema,
  IdkitResultSchema,
  IssuedCredentialResponseSchema,
  RpContextResponseSchema,
  WORLD_ID_CREDENTIALS_PATH,
  WORLD_ID_RP_CONTEXT_PATH,
  walletSignalHash,
  worldIdCredentialRequestTypedData,
  complianceSignalsRequestTypedData,
  credentialRequestTypedData,
  type CredentialSignable,
  issuerOrigin,
  newCredentialRequestNonce,
  readCredentialRefusal,
  type CredentialRefusal,
  type ComplianceSignalsResponse,
  type CredentialRequest,
  type UnsignedComplianceSignalsRequest,
  type RpContextResponse,
  type UnsignedCredentialRequest,
  type WorldIdCredentialRequest,
} from "./request.js";

/** Proof type 0x04, ATTESTATION. */
export const CREDENTIAL_PROOF_TYPE = 0x04;
/** Proof type 0x09, COMPLIANCE_MULTI_SIGNED. */
export const COMPLIANCE_MULTI_PROOF_TYPE = 0x09;

/** Where the panel's single-flight action is (`useCredentialProof`). */
export type CredentialPhase =
  | "idle"
  | "switching"
  | "requesting"
  | "proving"
  | "confirming"
  | "submitting";

/** The proofs the panel offers. */
export type PanelProofType = typeof CREDENTIAL_PROOF_TYPE | typeof COMPLIANCE_MULTI_PROOF_TYPE;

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
  /** The attestation's proof hash, indexed in the Oracle's `ComplianceVerified` log. */
  proofHash: Hex;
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

/** Loads only the 0x09 circuit, from the SDK's bundled artifact. */
export const complianceMultiCircuitLoader: CircuitLoader = {
  async load(name) {
    if (name !== "compliance_multi_signed") {
      throw new Error(`the compliance proof loads no ${name} circuit`);
    }
    const artifact = (await import("@xochi/sdk/circuits/compliance_multi_signed.json")) as {
      default: CompiledCircuit;
    };
    return artifact.default;
  },
};

/** The jurisdiction's floor on M (ERC-8262 `JurisdictionConfig.minMultiProviderThreshold`). */
export function multiProviderFloor(jurisdictionId: number): number {
  const floor = (MIN_MULTI_PROVIDER_THRESHOLDS as Record<number, number | undefined>)[
    jurisdictionId
  ];
  if (floor === undefined) throw new Error(`Unknown jurisdiction ${String(jurisdictionId)}`);
  return floor;
}

/**
 * The M the proof choice names: the highest floor among `jurisdictionIds`, so
 * its label stays fixed as the jurisdiction changes.
 */
export function choiceThreshold(jurisdictionIds: readonly number[]): number {
  return Math.max(1, ...jurisdictionIds.map(multiProviderFloor));
}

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
 * Ask the issuer for the holder's credential. `sign` signs the EIP-712 request
 * (`credentialRequestTypedData`) with the holder's own wallet. Each call signs a fresh nonce, bound
 * to the issuer's origin, chain and Oracle (`request.ts`).
 */
export async function requestCredential(params: {
  issuerUrl: string;
  deployment: Deployment;
  holder: Address;
  sign: (request: CredentialSignable) => Promise<Hex>;
  now: number;
  /** The provider the issuer must issue for (World ID's issuer); any when absent. */
  providerId?: string;
  fetchImpl?: typeof fetch;
}): Promise<IssuedCredential> {
  const unsigned = unsignedRequest(params);
  const request: CredentialRequest = {
    ...unsigned,
    signature: await params.sign(credentialRequestTypedData(unsigned)),
    format: "eip712",
  };
  const body = await postToIssuer(params.issuerUrl, "credentials", request, params.fetchImpl);
  return issuedCredential(body, unsigned.holder, params.providerId);
}

function unsignedRequest(params: {
  issuerUrl: string;
  deployment: Deployment;
  holder: Address;
  now: number;
}): UnsignedCredentialRequest {
  return {
    issuer: issuerOrigin(params.issuerUrl),
    chainId: params.deployment.chainId,
    oracle: getAddress(params.deployment.contracts.ERC8262Oracle),
    holder: getAddress(params.holder),
    nonce: newCredentialRequestNonce(),
    issuedAt: params.now,
  };
}

/** The issuer's answer, held to the holder (and the provider, when one is expected). */
function issuedCredential(body: unknown, holder: Address, providerId?: string): IssuedCredential {
  const issued = IssuedCredentialResponseSchema.parse(body);
  if (issued.submitter !== holder) {
    throw new Error("The issuer returned a credential for another address");
  }
  if (providerId !== undefined && issued.providerId !== providerId) {
    throw new Error("The issuer returned a credential for another provider");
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

/** POST `request` to the issuer's `path`; the parsed 200 body, or the refusal thrown. */
async function postToIssuer(
  issuerUrl: string,
  path: string,
  request: unknown,
  fetchImpl: typeof fetch | undefined,
): Promise<unknown> {
  const response = await (fetchImpl ?? fetch)(new URL(path, issuerUrl), {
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
  return body;
}

/** What the widget asks World ID's issuer for: its configured app and action. */
export interface WorldIdTarget {
  issuerUrl: string;
  appId: string;
  rpId: string;
  action: string;
  environment: string;
}

/**
 * A signed RP context from the World ID issuer for its action. The answer
 * must name the app, RP, action and environment this deploy configured: an
 * issuer set up for another World target is refused before IDKit runs.
 */
export async function fetchRpContext(
  target: WorldIdTarget,
  fetchImpl?: typeof fetch,
): Promise<RpContextResponse> {
  const body = await postToIssuer(
    target.issuerUrl,
    WORLD_ID_RP_CONTEXT_PATH,
    { action: target.action },
    fetchImpl,
  );
  const answer = RpContextResponseSchema.parse(body);
  if (
    answer.app_id !== target.appId ||
    answer.rp_context.rp_id !== target.rpId ||
    answer.action !== target.action ||
    answer.environment !== target.environment
  ) {
    throw new Error("The World ID issuer serves another World app, RP, action or environment");
  }
  return answer;
}

/**
 * Ask the World ID issuer for the holder's credential with an IDKit result.
 * The holder signs a request naming the result's action and RP nonce
 * (`worldIdCredentialRequestTypedData`), so it commits to that one IDKit
 * session; the result is sent unchanged. A result that is not one Orb proof
 * for this action and environment is refused here, before the wallet signs.
 */
export async function requestWorldIdCredential(params: {
  issuerUrl: string;
  deployment: Deployment;
  holder: Address;
  sign: (request: CredentialSignable) => Promise<Hex>;
  now: number;
  /** The IDKit result, as IDKit returned it. */
  idkitResult: unknown;
  action: string;
  environment: string;
  /** The provider World ID's issuer issues for. */
  providerId: string;
  fetchImpl?: typeof fetch;
}): Promise<IssuedCredential> {
  const result = IdkitResultSchema.safeParse(params.idkitResult);
  if (!result.success) {
    // Which fields failed, never their values (the result carries the proof).
    console.error(
      "[xochi-widget] World ID result refused",
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.code}`),
    );
    throw new Error(
      params.environment === "staging"
        ? "Simulator test answer. Scan again."
        : "World ID sent an answer this widget cannot use. Try again.",
    );
  }
  if (result.data.action !== params.action || result.data.environment !== params.environment) {
    throw new Error("World ID returned a proof for another action or environment");
  }
  // A proof for another wallet is never signed for, nor sent.
  const [response] = result.data.responses;
  if (
    response === undefined ||
    BigInt(response.signal_hash) !== BigInt(walletSignalHash(getAddress(params.holder)))
  ) {
    throw new Error("World ID returned a proof for another wallet");
  }
  const unsigned = unsignedRequest(params);
  const signature = await params.sign(
    worldIdCredentialRequestTypedData({
      ...unsigned,
      worldIdAction: result.data.action,
      worldIdNonce: result.data.nonce,
    }),
  );
  const request: Omit<WorldIdCredentialRequest, "idkitResult"> & { idkitResult: unknown } = {
    ...unsigned,
    signature,
    format: "eip712",
    idkitResult: params.idkitResult,
  };
  const body = await postToIssuer(
    params.issuerUrl,
    WORLD_ID_CREDENTIALS_PATH,
    request,
    params.fetchImpl,
  );
  return issuedCredential(body, unsigned.holder, params.providerId);
}

/** Signed signals for the holder: the issuer's answer, checked against the deployment. */
export interface ComplianceSignals extends ComplianceSignalsResponse {
  /** Provider ids that signed, in slot order. */
  signers: bigint[];
}

/**
 * Ask the issuer for providers' signed signals (0x09) for `jurisdictionId`.
 * The answer must be for this holder and jurisdiction, carry at least the
 * jurisdiction's floor on M, and every slot must be a distinct provider
 * signing with the key the deployment registers for it; anything else is
 * refused here, before proving.
 */
export async function requestComplianceSignals(params: {
  issuerUrl: string;
  deployment: Deployment;
  holder: Address;
  jurisdictionId: number;
  sign: (request: CredentialSignable) => Promise<Hex>;
  now: number;
  fetchImpl?: typeof fetch;
}): Promise<ComplianceSignals> {
  const holder = getAddress(params.holder);
  const unsigned: UnsignedComplianceSignalsRequest = {
    issuer: issuerOrigin(params.issuerUrl),
    chainId: params.deployment.chainId,
    oracle: getAddress(params.deployment.contracts.ERC8262Oracle),
    holder,
    jurisdictionId: params.jurisdictionId,
    nonce: newCredentialRequestNonce(),
    issuedAt: params.now,
  };
  const request = {
    ...unsigned,
    signature: await params.sign(complianceSignalsRequestTypedData(unsigned)),
    format: "eip712" as const,
  };
  const body = await postToIssuer(
    params.issuerUrl,
    COMPLIANCE_SIGNALS_PATH,
    request,
    params.fetchImpl,
  );
  return checkComplianceSignals(ComplianceSignalsResponseSchema.parse(body), {
    deployment: params.deployment,
    holder,
    jurisdictionId: params.jurisdictionId,
  });
}

/**
 * Hold an issuer's 0x09 answer to what was asked and to the deployment: its
 * config, its provider sets (schema 2) and its registered signer keys.
 */
export function checkComplianceSignals(
  answer: ComplianceSignalsResponse,
  expected: { deployment: Deployment; holder: Address; jurisdictionId: number },
): ComplianceSignals {
  if (answer.submitter !== expected.holder) {
    throw new Error("The issuer returned signals for another address");
  }
  if (answer.jurisdictionId !== expected.jurisdictionId) {
    throw new Error("The issuer returned signals for another jurisdiction");
  }
  const { configHash, providerSetHashes } = expected.deployment.providerConfig;
  if (answer.configHash !== configHash) {
    throw new Error("The issuer's signals name another provider config");
  }
  // A schema-2 deployment lists the provider sets its Oracle accepts.
  if (
    providerSetHashes !== undefined &&
    !providerSetHashes.some((set) => set.hash === answer.providerSetHash)
  ) {
    throw new Error("The issuer's signals name a provider set the Oracle does not accept");
  }
  if (answer.thresholdM < multiProviderFloor(expected.jurisdictionId)) {
    throw new Error("The issuer asked for fewer providers than the jurisdiction needs");
  }
  if (answer.slots.length < answer.thresholdM) {
    throw new Error("The issuer returned fewer signed slots than it requires");
  }
  const seenSlots = new Set<number>();
  const seenProviders = new Set<string>();
  for (const slot of answer.slots) {
    // Only a config provider signs signals (never a 0x04-only one such as World ID's provider 4).
    const registered = configProviders(expected.deployment).find(
      (provider) => String(provider.id) === slot.providerId,
    );
    if (registered === undefined || registered.signerPubkeyHash !== slot.signerPubkeyHash) {
      throw new Error(`Provider ${slot.providerId} did not sign with its registered key`);
    }
    if (seenSlots.has(slot.slotIndex) || seenProviders.has(slot.providerId)) {
      throw new Error("The issuer returned a provider or slot twice");
    }
    seenSlots.add(slot.slotIndex);
    seenProviders.add(slot.providerId);
  }
  const ordered = [...answer.slots].sort((a, b) => a.slotIndex - b.slotIndex);
  return {
    ...answer,
    slots: ordered,
    signers: ordered.map((slot) => BigInt(slot.providerId)),
  };
}

/** The bundler's five slots: each signed slot at its index, `null` elsewhere. */
export function multiSignedSlots(signals: ComplianceSignals): (MultiSignedSlot | null)[] {
  const slots: (MultiSignedSlot | null)[] = Array.from({ length: MAX_PROVIDERS_MULTI }, () => null);
  for (const slot of signals.slots) {
    slots[slot.slotIndex] = {
      signals: slot.signals,
      weights: slot.weights,
      pubkeyX: hexToBytes(slot.pubkeyX),
      pubkeyY: hexToBytes(slot.pubkeyY),
      signature: hexToBytes(slot.signature),
      signerPubkeyHash: hexToBytes(slot.signerPubkeyHash),
    };
  }
  return slots;
}

/** Prove the providers' signals client-side (0x09), dated by the time they signed. */
export async function proveComplianceSignals(params: {
  deployment: Deployment;
  signals: ComplianceSignals;
  publicClient: PublicClient;
}): Promise<ProvedProof> {
  const { signals } = params;
  const sdk = await import("@xochi/sdk");
  const prover = new sdk.ERC8262Prover(complianceMultiCircuitLoader, {
    client: params.publicClient,
  });
  try {
    const bundler = new sdk.ProofBundler(prover, params.deployment);
    const started = performance.now();
    const bundle = await bundler.complianceMultiSigned({
      jurisdictionId: signals.jurisdictionId as 0 | 1 | 2 | 3 | 4,
      thresholdM: signals.thresholdM,
      providerSetHash: signals.providerSetHash,
      configHash: signals.configHash,
      timestamp: signals.timestamp,
      submitter: signals.submitter,
      slots: multiSignedSlots(signals),
    });
    return { bundle, proveMs: performance.now() - started };
  } finally {
    await prover.destroy();
  }
}

export interface ProvedProof {
  bundle: ProofBundle;
  /** Wall-clock milliseconds spent generating the proof (witness + UltraHonk). */
  proveMs: number;
}

export type ProvedCredential = ProvedProof;

/**
 * Delays between reads of a freshly issued root: 5 reads over 10 s. The issuer
 * answers only after its publish landed, but a load-balanced public RPC
 * (ethereum-sepolia-rpc.publicnode.com) can route the read to a node a few
 * blocks behind, which still reports the root as not live.
 */
export const ROOT_READ_BACK_DELAYS_MS: readonly number[] = [1_000, 2_000, 3_000, 4_000];

/**
 * Whether `root` is live on the Oracle, read again after each of `delaysMs`
 * while it is not, so a lagging node does not fail a root the issuer just
 * published. False only when every read says so; an RPC error throws at once.
 */
export async function waitForLiveRoot(params: {
  publicClient: PublicClient;
  deployment: Deployment;
  root: Hex;
  delaysMs?: readonly number[] | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}): Promise<boolean> {
  const delays = params.delaysMs ?? ROOT_READ_BACK_DELAYS_MS;
  const sleep = params.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    const live = await readContract(params.publicClient, {
      address: params.deployment.contracts.ERC8262Oracle,
      abi: ORACLE_ABI,
      functionName: "isValidCredentialRoot",
      args: [params.root],
    });
    if (live) return true;
    const delay = delays[attempt];
    if (delay === undefined) return false;
    console.warn(
      `[xochi-widget] credential root ${params.root} not live yet on chain ${String(params.deployment.chainId)}; read ${String(attempt + 2)} of ${String(delays.length + 1)} in ${String(delay)} ms`,
    );
    await sleep(delay);
  }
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
  /** Override of `ROOT_READ_BACK_DELAYS_MS` (tests). */
  rootReadBackDelaysMs?: readonly number[];
}): Promise<ProvedCredential> {
  const rootValid = await waitForLiveRoot({
    publicClient: params.publicClient,
    deployment: params.deployment,
    root: params.credential.credentialRoot,
    delaysMs: params.rootReadBackDelaysMs,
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
 * The proof's transaction was mined and reverted: it is on chain, so sending
 * the same proof again is never offered (it would revert again, or record a
 * duplicate), and its hash is kept for the receipt.
 */
export class CredentialTxRevertedError extends Error {
  readonly hash: Hex;
  constructor(hash: Hex) {
    super(`The credential proof transaction ${hash} reverted`);
    this.name = "CredentialTxRevertedError";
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
    // Sent: any failure to read its receipt (a timeout, an RPC error) leaves
    // it pending, never unsent, so no caller offers to send it again.
    .catch((err: unknown) => {
      throw new CredentialTxPendingError(latest, err);
    });
  if (receipt.status !== "success") {
    params.onSent(receipt.transactionHash);
    throw new CredentialTxRevertedError(receipt.transactionHash);
  }
  if (receipt.transactionHash !== latest) params.onSent(receipt.transactionHash);
  return receipt.transactionHash;
}

/**
 * The holder's latest attestation of `proofType` (default 0x04) for
 * `jurisdictionId`, judged at block `blockNumber` whose timestamp is `now`
 * (chain seconds): every read is pinned to that block, so the Oracle's
 * verdict and `now` agree.
 */
export async function readCredentialStatus(params: {
  publicClient: PublicClient;
  deployment: Deployment;
  holder: Address;
  jurisdictionId: number;
  proofType?: PanelProofType;
  blockNumber: bigint;
  now: number;
}): Promise<CredentialStatus> {
  const oracle = params.deployment.contracts.ERC8262Oracle;
  const [valid, attestation] = await readContract(params.publicClient, {
    address: oracle,
    abi: ORACLE_ABI,
    functionName: "checkComplianceByType",
    args: [params.holder, params.jurisdictionId, params.proofType ?? CREDENTIAL_PROOF_TYPE],
    blockNumber: params.blockNumber,
  });
  const recordedAt = Number(attestation.timestamp);
  if (recordedAt === 0) return { state: "none" };
  const expiresAt = Number(attestation.expiresAt);
  const recorded = {
    recordedAt,
    expiresAt,
    publicInputsHash: attestation.publicInputsHash,
    proofHash: attestation.proofHash,
  };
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
