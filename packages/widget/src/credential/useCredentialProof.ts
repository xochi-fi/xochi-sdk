/**
 * React state for the 0x04 credential proof. One single-flight action:
 * switch the widget's wallet to the deployment's chain, sign the credential
 * request, prove in the browser, wait for the holder to confirm the public
 * record (`confirming`: nothing is sent until `answerSubmit(true)`), submit,
 * then refresh the attestation status.
 *
 * A wallet relayed from the embedding page (`refusesStealth`) is refused, as
 * for Stealth: the proof binds the credential to the signing address, and a
 * third-party relay would hold that signing authority.
 */

import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IssuedCredential } from "@xochi/sdk";
import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { getBlock } from "viem/actions";
import { useAccount, useConfig } from "wagmi";
import { getAccount, getWalletClient, signMessage, switchChain } from "wagmi/actions";

import { credentialProofChain, refusesStealth } from "../wagmi.js";
import {
  proveCredential,
  readCredentialStatus,
  requestCredential,
  submitCredential,
  type CredentialStatus,
} from "./flow.js";
import type { CredentialProofConfig } from "./settings.js";

export type CredentialPhase =
  | "idle"
  | "switching"
  | "requesting"
  | "proving"
  | "confirming"
  | "submitting";

export interface CredentialProofState {
  holder: Address | undefined;
  refused: boolean;
  status: CredentialStatus | undefined;
  statusError: string | null;
  phase: CredentialPhase;
  error: string | null;
  /** Browser proving time of the last proof, in milliseconds. */
  lastProveMs: number | null;
  /** Chain seconds the status was judged at. */
  checkedAt: number | null;
  /** A status refresh is running. */
  refreshing: boolean;
  prove: () => Promise<void>;
  /** Read the status again (after a failed refresh). */
  refresh: () => void;
  /** The proved credential awaiting the holder's confirm (phase `confirming`). */
  pendingCredential: IssuedCredential | null;
  /** The holder's answer to the confirm step: send the proof, or not. */
  answerSubmit: (send: boolean) => void;
  /** The holder declined the last confirm step; nothing was sent. */
  declined: boolean;
}

const describe = (error: unknown): string =>
  error instanceof Error ? (error.message.split("\n")[0] ?? error.message) : String(error);

export function useCredentialProof(settings: CredentialProofConfig): CredentialProofState {
  const config = useConfig();
  const { address, connector } = useAccount();
  const refused = refusesStealth(connector);
  const publicClient = useMemo((): PublicClient => {
    const chain = credentialProofChain();
    if (chain === undefined) throw new Error("credential proof chain is not configured");
    return createPublicClient({ chain, transport: http(settings.rpcUrl) });
  }, [settings]);
  const { deployment, jurisdictionId } = settings;

  const statusQuery = useQuery({
    queryKey: [
      "credential-proof",
      deployment.chainId,
      deployment.contracts.ERC8262Oracle,
      jurisdictionId,
      address,
    ],
    enabled: address !== undefined,
    refetchInterval: 60_000,
    queryFn: async () => {
      if (address === undefined) throw new Error("no wallet");
      const block = await getBlock(publicClient, { blockTag: "latest" });
      const now = Number(block.timestamp);
      const status = await readCredentialStatus({
        publicClient,
        deployment,
        holder: address,
        jurisdictionId,
        blockNumber: block.number,
        now,
      });
      return { status, now };
    },
  });

  const [phase, setPhase] = useState<CredentialPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [lastProveMs, setLastProveMs] = useState<number | null>(null);
  const [pendingCredential, setPendingCredential] = useState<IssuedCredential | null>(null);
  const [declined, setDeclined] = useState(false);
  const running = useRef(false);
  const decision = useRef<((send: boolean) => void) | null>(null);

  const answerSubmit = useCallback((send: boolean): void => {
    decision.current?.(send);
  }, []);
  // Leaving the panel mid-confirm declines, so the flow ends without sending.
  useEffect(() => () => decision.current?.(false), []);

  const prove = useCallback(async (): Promise<void> => {
    if (running.current) return;
    if (address === undefined) {
      setError("Connect a wallet first.");
      return;
    }
    if (refused) {
      setError("Connect a wallet in the widget to prove a credential.");
      return;
    }
    running.current = true;
    setError(null);
    setDeclined(false);
    try {
      setPhase("switching");
      await switchChain(config, { chainId: deployment.chainId });
      const sameWallet = (): void => {
        const account = getAccount(config);
        if (account.address !== address || refusesStealth(account.connector)) {
          throw new Error("The wallet changed during the credential proof");
        }
      };
      setPhase("requesting");
      const block = await getBlock(publicClient, { blockTag: "latest" });
      const credential = await requestCredential({
        issuerUrl: settings.issuerUrl,
        deployment,
        holder: address,
        now: Number(block.timestamp),
        sign: (message) => signMessage(config, { account: address, message }),
      });
      sameWallet();
      setPhase("proving");
      const head = await getBlock(publicClient, { blockTag: "latest" });
      const { bundle, proveMs } = await proveCredential({
        deployment,
        credential,
        jurisdictionId,
        publicClient,
        proofTimestamp: Number(head.timestamp),
      });
      setLastProveMs(proveMs);
      sameWallet();
      setPhase("confirming");
      const send = await new Promise<boolean>((resolve) => {
        decision.current = resolve;
        setPendingCredential(credential);
      });
      decision.current = null;
      setPendingCredential(null);
      if (!send) {
        setDeclined(true);
        return;
      }
      sameWallet();
      setPhase("submitting");
      const walletClient = await getWalletClient(config, {
        chainId: deployment.chainId,
        account: address,
      });
      await submitCredential({ bundle, deployment, publicClient, walletClient });
      // A failed read lands in statusQuery.error, which the panel shows.
      await statusQuery.refetch();
    } catch (err) {
      console.error("[xochi-widget] credential proof failed", err);
      setError(describe(err));
    } finally {
      decision.current = null;
      setPendingCredential(null);
      running.current = false;
      setPhase("idle");
    }
  }, [address, config, deployment, jurisdictionId, publicClient, refused, settings, statusQuery]);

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
    statusError: statusQuery.error ? describe(statusQuery.error) : null,
    phase,
    error,
    lastProveMs,
    checkedAt: statusQuery.data?.now ?? null,
    refreshing: statusQuery.isFetching,
    prove,
    refresh,
    pendingCredential,
    answerSubmit,
    declined,
  };
}
