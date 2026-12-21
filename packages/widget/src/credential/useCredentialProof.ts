/**
 * React state for the 0x04 credential proof or the 0x09 compliance proof
 * (`choice`). One single-flight action: switch the widget's wallet to the
 * deployment's chain, sign the request (credential, or providers' signals),
 * prove in the browser, wait for the holder to confirm the public
 * record (`confirming`: nothing is sent until `answerSubmit(true)`), submit,
 * then refresh the attestation status. The confirm expires
 * `CONFIRM_WINDOW_SECONDS` after the proof time, and Send proof re-checks the
 * proof's age against chain time, so a stale proof is never sent.
 *
 * A wallet relayed from the embedding page (`refusesStealth`) is refused, as
 * for Stealth: the proof binds the credential to the signing address, and a
 * third-party relay would hold that signing authority.
 */

import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IssuedCredential, ProofBundle } from "@xochi/sdk";
import { configProviders } from "@xochi/sdk/deployments";
import { createPublicClient, http, type Address, type Hex, type PublicClient } from "viem";
import { getBlock } from "viem/actions";
import { useAccount, useConfig } from "wagmi";
import { getAccount, getWalletClient, signTypedData, switchChain } from "wagmi/actions";

import { credentialProofChain, refusesStealth } from "../wagmi.js";
import { CONFIRM_WINDOW_SECONDS, proofSendable, type UnsentOutcome } from "./disclosure.js";
import {
  CredentialIssuerRefusedError,
  CredentialTxPendingError,
  proveComplianceSignals,
  proveCredential,
  readCredentialStatus,
  requestComplianceSignals,
  requestCredential,
  submitCredential,
  type ComplianceSignals,
  type CredentialPhase,
  type CredentialStatus,
  type PanelProofType,
  type RecordedAttestation,
} from "./flow.js";
import { describeProofError, type WalletAction } from "./proofError.js";
import { issuerOrigin, type CredentialRefusal, type CredentialSignable } from "./request.js";
import {
  findReceiptTx,
  loadReceiptTx,
  readReceiptRecord,
  saveReceiptTx,
  type ReceiptKey,
  type ReceiptRecord,
} from "./receipt.js";
import { useRefusalLock, type RefusalLock, type RefusalView } from "./useRefusalLock.js";
import type { CredentialProofConfig } from "./settings.js";

export type { CredentialPhase } from "./flow.js";

export interface CredentialProofState {
  holder: Address | undefined;
  refused: boolean;
  status: CredentialStatus | undefined;
  statusError: string | null;
  phase: CredentialPhase;
  /** Device milliseconds the current phase began. */
  phaseStartedMs: number;
  error: string | null;
  /** The issuer's last refusal (instead of `error`), until the next attempt. */
  refusal: CredentialRefusal | null;
  /** Device milliseconds from which a retry may succeed, when the issuer said. */
  retryAtMs: number | null;
  /** The issuer's retry time has not passed yet: proving stays disabled until it does. */
  waiting: boolean;
  /** Another issuer's refusal on this chain (World ID's, for a Renew from it). */
  refusalAt: (issuer: string) => RefusalView;
  /** Device milliseconds now, ticking while a retry time is pending. */
  nowMs: number;
  /** Browser proving time of the last proof, in milliseconds. */
  lastProveMs: number | null;
  /** Chain seconds the status was judged at. */
  checkedAt: number | null;
  /** Device milliseconds when that status was read (to advance `checkedAt` between reads). */
  checkedAtMs: number | null;
  /** A status refresh is running. */
  refreshing: boolean;
  /**
   * Run the flow. With a `source` (World ID), the credential comes from it
   * instead of the deploy's issuer; resolves with how the run ended.
   */
  prove: (source?: CredentialSource) => Promise<ProveOutcome>;
  /** Read the status again (after a failed refresh). */
  refresh: () => void;
  /** The proved credential awaiting the holder's confirm (phase `confirming`). */
  pending: PendingProof | null;
  /** The holder's answer to the confirm step: send the proof, or not. */
  answerSubmit: (send: boolean) => void;
  /** How the last confirm step ended without sending, if it did. */
  unsent: UnsentOutcome | null;
  /** The credential the issuer last returned in this session. */
  lastCredential: IssuedCredential | null;
  /** The signals the issuer last returned in this session (0x09). */
  lastSignals: ComplianceSignals | null;
  /**
   * The live attestation's public inputs, from the transaction that recorded
   * it: the hash this browser kept, else the one the Oracle's log names
   * (`receipt.ts`); null when neither holds.
   */
  record: ReceiptRecord | null;
  /** Reading the kept transaction failed (an RPC error, not a missing tx). */
  recordError: boolean;
  /** Read the kept transaction again. */
  retryRecord: () => void;
}

/**
 * Where a 0x04 credential comes from instead of the deploy's issuer: World
 * ID's issuer (`WorldIdConnect.tsx`). `request` runs after the chain switch,
 * with the chain time and the holder's signer.
 */
export interface CredentialSource {
  request: (context: {
    holder: Address;
    now: number;
    sign: (request: CredentialSignable) => Promise<Hex>;
  }) => Promise<IssuedCredential>;
  /**
   * The source shows its own refusals and failures: they come back in the
   * outcome and neither lock the deploy's issuer nor show as the panel's error.
   */
  own?: boolean;
  /**
   * The issuer's origin: its refusals lock proving from it only, never from
   * the deploy's issuer (or back).
   */
  issuer: string;
}

/** How a run of `prove` ended. */
export type ProveOutcome =
  /** Not started: already running, locked by a refusal, no wallet, or a relayed wallet. */
  | { kind: "skipped" }
  /** Sent and recorded (or sent and pending). */
  | { kind: "sent" }
  /** Proved, then declined or expired at the confirm step. */
  | { kind: "unsent" }
  /** An own source's issuer refused (`CredentialSource.own`). */
  | { kind: "refused"; refusal: CredentialRefusal; retryAtMs: number | null }
  /** Failed: before the credential arrived (`credential`), or after it (`proof`). */
  | { kind: "failed"; stage: "credential" | "proof"; message: string };

/** What the panel proves: the proof type and the jurisdiction it is filed under. */
export interface ProofChoice {
  proofType: PanelProofType;
  jurisdictionId: number;
}

/** A proved proof: the credential (0x04) or signals (0x09) it proves, and its time. */
export type ReadyProof = {
  /** The proof's timestamp (chain seconds). */
  proofTimestamp: number;
} & ({ proofType: 4; credential: IssuedCredential } | { proofType: 9; signals: ComplianceSignals });

/** A proved proof awaiting the holder's confirm. */
export type PendingProof = ReadyProof & {
  /** When the confirm expires (seconds, device clock). */
  sendBy: number;
};

type Answer = "send" | "decline" | "expired";

/** How often a status is read again while shown. */
export const STATUS_REFETCH_MS = 60_000;

/** One status read: the Oracle's answer and the chain time it was judged at. */
export interface StatusRead {
  status: CredentialStatus;
  now: number;
}

/** The status query's key; the Trust row and the picker share it, so they share reads. */
export function statusQueryKey(
  deployment: CredentialProofConfig["deployment"],
  jurisdictionId: number,
  proofType: PanelProofType,
  address: Address | undefined,
) {
  return [
    "credential-proof",
    deployment.chainId,
    deployment.contracts.ERC8262Oracle,
    jurisdictionId,
    proofType,
    address,
  ] as const;
}

/** Read one proof type's status for `holder` at the latest block. */
export async function fetchStatus(params: {
  publicClient: PublicClient;
  deployment: CredentialProofConfig["deployment"];
  holder: Address;
  jurisdictionId: number;
  proofType: PanelProofType;
}): Promise<StatusRead> {
  const block = await getBlock(params.publicClient, { blockTag: "latest" });
  const now = Number(block.timestamp);
  const status = await readCredentialStatus({ ...params, blockNumber: block.number, now });
  return { status, now };
}

/** The receipt query's key (shared as the status key is). */
export function recordQueryKey(
  base: Omit<ReceiptKey, "holder">,
  address: Address | undefined,
  publicInputsHash: Hex | null,
) {
  return ["credential-receipt", base, address, publicInputsHash] as const;
}

/** The recording transaction's public inputs: the one kept here, else found on chain. */
export async function fetchRecord(params: {
  publicClient: PublicClient;
  deployment: CredentialProofConfig["deployment"];
  key: ReceiptKey;
  recorded: RecordedAttestation;
}): Promise<ReceiptRecord | null> {
  const { publicClient, deployment, key, recorded } = params;
  const read = (txHash: Hex) =>
    readReceiptRecord({
      publicClient,
      key,
      txHash,
      publicInputsHash: recorded.publicInputsHash,
      providers: configProviders(deployment),
    });
  const kept = loadReceiptTx(key);
  const fromKept = kept === null ? null : await read(kept);
  if (fromKept !== null) return fromKept;
  // Not kept here, or kept from an older proof: find it on chain.
  const found = await findReceiptTx({
    publicClient,
    key,
    proofHash: recorded.proofHash,
    recordedAt: recorded.recordedAt,
  });
  if (found === null) return null;
  const record = await read(found);
  if (record !== null) saveReceiptTx(key, found);
  return record;
}

/** The proof chain's public client, from the deploy's RPC. */
export function credentialPublicClient(settings: CredentialProofConfig): PublicClient {
  const chain = credentialProofChain(settings.chainId);
  if (chain?.id !== settings.chainId) {
    throw new Error("credential proof chain is not configured");
  }
  return createPublicClient({ chain, transport: http(settings.rpcUrl) });
}

export function useCredentialProof(
  settings: CredentialProofConfig,
  choice: ProofChoice = { proofType: 4, jurisdictionId: settings.jurisdictionId },
  /**
   * The panel's lock, which outlives a chain switch (`useRefusalLock` keyed by
   * wallet and chain); without it the hook keeps its own.
   */
  refusalLock?: RefusalLock,
): CredentialProofState {
  const config = useConfig();
  const { address, connector } = useAccount();
  const refused = refusesStealth(connector);
  const publicClient = useMemo(() => credentialPublicClient(settings), [settings]);
  const { deployment } = settings;
  const network = credentialProofChain(settings.chainId)?.name ?? "this network";
  const { proofType, jurisdictionId } = choice;

  const statusQuery = useQuery({
    queryKey: statusQueryKey(deployment, jurisdictionId, proofType, address),
    enabled: address !== undefined,
    refetchInterval: STATUS_REFETCH_MS,
    queryFn: async () => {
      if (address === undefined) throw new Error("no wallet");
      return fetchStatus({ publicClient, deployment, holder: address, jurisdictionId, proofType });
    },
  });

  const receiptBase = useMemo(
    (): Omit<ReceiptKey, "holder"> => ({
      chainId: deployment.chainId,
      oracle: deployment.contracts.ERC8262Oracle,
      jurisdictionId,
      proofType,
    }),
    [deployment, jurisdictionId, proofType],
  );
  const attestation = statusQuery.data?.status;
  const recorded = attestation === undefined || attestation.state === "none" ? null : attestation;
  const publicInputsHash = recorded?.publicInputsHash ?? null;
  const recordQuery = useQuery({
    queryKey: recordQueryKey(receiptBase, address, publicInputsHash),
    enabled: address !== undefined && recorded !== null,
    staleTime: Infinity,
    retry: 1,
    queryFn: async (): Promise<ReceiptRecord | null> => {
      if (address === undefined || recorded === null) return null;
      return fetchRecord({
        publicClient,
        deployment,
        key: { ...receiptBase, holder: address },
        recorded,
      });
    },
  });
  const { refetch: refetchRecord } = recordQuery;
  const retryRecord = useCallback((): void => {
    refetchRecord().catch((err: unknown) => {
      console.error("[xochi-widget] credential receipt re-read failed", err);
    });
  }, [refetchRecord]);
  const recordFailure = recordQuery.error;
  useEffect(() => {
    if (recordFailure)
      console.error("[xochi-widget] credential receipt read failed", recordFailure);
  }, [recordFailure]);

  const [phase, setPhaseState] = useState<CredentialPhase>("idle");
  const [phaseStartedMs, setPhaseStartedMs] = useState(() => Date.now());
  const setPhase = useCallback((next: CredentialPhase): void => {
    setPhaseState(next);
    setPhaseStartedMs(Date.now());
  }, []);
  const [error, setError] = useState<string | null>(null);
  const deployIssuer = issuerOrigin(settings.issuerUrl);
  const ownLock = useRefusalLock(address, settings.chainId, deployIssuer);
  const lock = refusalLock ?? ownLock;
  const { locked, clear: clearRefusal, refuse: recordRefusal } = lock;
  const [lastProveMs, setLastProveMs] = useState<number | null>(null);
  const [pending, setPending] = useState<PendingProof | null>(null);
  const [unsent, setUnsent] = useState<UnsentOutcome | null>(null);
  const [lastCredential, setLastCredential] = useState<IssuedCredential | null>(null);
  const [lastSignals, setLastSignals] = useState<ComplianceSignals | null>(null);
  const running = useRef(false);
  const decision = useRef<((answer: Answer) => void) | null>(null);

  const answerSubmit = useCallback((send: boolean): void => {
    decision.current?.(send ? "send" : "decline");
  }, []);
  // Leaving the panel mid-confirm declines, so the flow ends without sending.
  useEffect(() => () => decision.current?.("decline"), []);

  const prove = useCallback(
    async (source?: CredentialSource): Promise<ProveOutcome> => {
      if (running.current) return { kind: "skipped" };
      // An own source has its own issuer: the deploy issuer's lock is not its.
      const fromIssuer = source?.issuer ?? deployIssuer;
      if (source?.own !== true && locked(fromIssuer)) return { kind: "skipped" };
      if (address === undefined) {
        setError("Connect a wallet first.");
        return { kind: "skipped" };
      }
      if (refused) {
        setError("Connect a wallet in the widget to prove a credential.");
        return { kind: "skipped" };
      }
      if (source !== undefined && proofType !== 4) {
        return {
          kind: "failed",
          stage: "credential",
          message: "Choose the credential proof first.",
        };
      }
      running.current = true;
      setError(null);
      setUnsent(null);
      if (source?.own !== true) clearRefusal(fromIssuer);
      let issued = false;
      // What the wallet is asked to do: switch network, sign the request, then send the proof.
      let walletAction: WalletAction = "switch";
      try {
        setPhase("switching");
        await switchChain(config, { chainId: deployment.chainId });
        walletAction = "sign";
        const sameWallet = (): void => {
          const account = getAccount(config);
          if (account.address !== address || refusesStealth(account.connector)) {
            throw new Error("The wallet changed during the credential proof");
          }
        };
        setPhase("requesting");
        const block = await getBlock(publicClient, { blockTag: "latest" });
        // EIP-712 under the Oracle's chain: the wallet is switched to it above,
        // and a wallet refuses typed data whose domain names another chain.
        const sign = (typed: CredentialSignable) =>
          signTypedData(config, { account: address, ...typed });
        let proved: { bundle: ProofBundle; proveMs: number };
        let ready: ReadyProof;
        let sendByMs: number;
        if (proofType === 9) {
          const signals = await requestComplianceSignals({
            issuerUrl: settings.issuerUrl,
            deployment,
            holder: address,
            jurisdictionId,
            now: Number(block.timestamp),
            sign,
          });
          setLastSignals(signals);
          sameWallet();
          setPhase("proving");
          // The proof is dated by the signatures: the deadline counts from then.
          const proofTimestamp = Number(signals.timestamp);
          const head = await getBlock(publicClient, { blockTag: "latest" });
          sendByMs =
            Date.now() +
            Math.max(0, CONFIRM_WINDOW_SECONDS - (Number(head.timestamp) - proofTimestamp)) * 1000;
          proved = await proveComplianceSignals({ deployment, signals, publicClient });
          ready = { proofType: 9, signals, proofTimestamp };
        } else {
          const now = Number(block.timestamp);
          const credential =
            source === undefined
              ? await requestCredential({
                  issuerUrl: settings.issuerUrl,
                  deployment,
                  holder: address,
                  now,
                  sign,
                })
              : await source.request({ holder: address, now, sign });
          issued = true;
          setLastCredential(credential);
          sameWallet();
          setPhase("proving");
          const head = await getBlock(publicClient, { blockTag: "latest" });
          const proofTimestamp = Number(head.timestamp);
          // Device-clock deadline, counted from before proving: never later than
          // the chain-time one.
          sendByMs = Date.now() + CONFIRM_WINDOW_SECONDS * 1000;
          proved = await proveCredential({
            deployment,
            credential,
            jurisdictionId,
            publicClient,
            proofTimestamp,
          });
          ready = { proofType: 4, credential, proofTimestamp };
        }
        const { bundle, proveMs } = proved;
        const { proofTimestamp } = ready;
        setLastProveMs(proveMs);
        sameWallet();
        // A failed send keeps the proof: back to confirm with the reason, so
        // a retry only sends again (no new signature, no new proof), until
        // the holder declines or the send-by time passes.
        for (;;) {
          setPhase("confirming");
          let expiry: ReturnType<typeof setTimeout> | undefined;
          const answer = await new Promise<Answer>((resolve) => {
            decision.current = resolve;
            expiry = setTimeout(() => resolve("expired"), Math.max(0, sendByMs - Date.now()));
            setPending({ ...ready, sendBy: Math.floor(sendByMs / 1000) });
          });
          clearTimeout(expiry);
          decision.current = null;
          // Sending keeps the proof on screen (one layout from confirm until the
          // send settles); a decline or an expiry ends it (`finally` clears it).
          if (answer !== "send") {
            setError(null);
            setUnsent(answer === "decline" ? "declined" : "expired");
            return { kind: "unsent" };
          }
          const latest = await getBlock(publicClient, { blockTag: "latest" });
          if (!proofSendable(proofTimestamp, Number(latest.timestamp))) {
            setError(null);
            setUnsent("expired");
            return { kind: "unsent" };
          }
          sameWallet();
          setError(null);
          setPhase("submitting");
          walletAction = "send";
          // Once the wallet broadcasts, the proof is on its way to the chain:
          // a later failure is pending or reverted, never a reason to send again.
          let broadcast = false;
          try {
            const walletClient = await getWalletClient(config, {
              chainId: deployment.chainId,
              account: address,
            });
            // Kept as soon as the wallet sends it (and on a replacement), so a slow
            // or timed-out wait never loses it.
            await submitCredential({
              bundle,
              deployment,
              publicClient,
              walletClient,
              onSent: (hash) => {
                broadcast = true;
                saveReceiptTx({ ...receiptBase, holder: address }, hash);
              },
            });
            break;
          } catch (err) {
            if (broadcast || err instanceof CredentialTxPendingError) throw err;
            console.error("[xochi-widget] credential proof send failed", err);
            setError(describeProofError(err, network));
          }
        }
        // A failed read lands in statusQuery.error, which the panel shows.
        await statusQuery.refetch();
        return { kind: "sent" };
      } catch (err) {
        console.error("[xochi-widget] credential proof failed", err);
        // An own source's refusals and failures before its credential are its own to show.
        if (source?.own === true && !issued) {
          return err instanceof CredentialIssuerRefusedError
            ? { kind: "refused", refusal: err.refusal, retryAtMs: err.retryAtMs }
            : {
                kind: "failed",
                stage: "credential",
                message: describeProofError(err, network, walletAction),
              };
        }
        if (err instanceof CredentialIssuerRefusedError) {
          recordRefusal(address, err.refusal, err.retryAtMs, fromIssuer);
          return { kind: "refused", refusal: err.refusal, retryAtMs: err.retryAtMs };
        }
        if (err instanceof CredentialTxPendingError) {
          setError("Sent, not confirmed yet. The receipt updates once it lands.");
          void statusQuery.refetch();
          return { kind: "sent" };
        }
        const message = describeProofError(err, network, walletAction);
        setError(message);
        return { kind: "failed", stage: issued ? "proof" : "credential", message };
      } finally {
        decision.current = null;
        setPending(null);
        running.current = false;
        setPhase("idle");
      }
    },
    [
      address,
      config,
      deployment,
      jurisdictionId,
      proofType,
      publicClient,
      refused,
      locked,
      deployIssuer,
      clearRefusal,
      recordRefusal,
      settings,
      statusQuery,
      setPhase,
      receiptBase,
      network,
    ],
  );

  const { refetch } = statusQuery;
  const refresh = useCallback((): void => {
    refetch().catch((err: unknown) => {
      console.error("[xochi-widget] credential status refresh failed", err);
    });
  }, [refetch]);

  const statusFailure = statusQuery.error;
  useEffect(() => {
    if (statusFailure) console.error("[xochi-widget] credential status read failed", statusFailure);
  }, [statusFailure]);

  return {
    holder: address,
    refused,
    status: statusQuery.data?.status,
    statusError: statusQuery.error ? describeProofError(statusQuery.error, network) : null,
    phase,
    phaseStartedMs,
    error,
    refusal: lock.refusal,
    retryAtMs: lock.retryAtMs,
    waiting: lock.waiting,
    nowMs: lock.nowMs,
    refusalAt: lock.at,
    lastProveMs,
    checkedAt: statusQuery.data?.now ?? null,
    checkedAtMs: statusQuery.data === undefined ? null : statusQuery.dataUpdatedAt,
    refreshing: statusQuery.isFetching,
    prove,
    refresh,
    pending,
    answerSubmit,
    unsent,
    lastCredential,
    lastSignals,
    record: recordQuery.data ?? null,
    recordError: recordQuery.isError,
    retryRecord,
  };
}
