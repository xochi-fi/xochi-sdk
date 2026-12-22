import { useEffect, useMemo, useState } from "react";
import { getPublicClient } from "@wagmi/core";
import { useConfig } from "wagmi";
import {
  resolveRecipient,
  type BareWord,
  type RecipientDeps,
  type ResolveResult,
} from "../../lib/recipient/index.js";

const LOOKING = { status: "looking" } as const;
const EMPTY = { status: "empty" } as const;

type Lookup = ResolveResult | typeof LOOKING | typeof EMPTY;

export function useRecipientDeps(): RecipientDeps | undefined {
  const config = useConfig();
  return useMemo(() => {
    const clientFor = (chainId: number) =>
      config.chains.some((chain) => chain.id === chainId)
        ? getPublicClient(config, { chainId })
        : undefined;
    const mainnetClient = clientFor(1);
    return mainnetClient ? { mainnetClient, clientFor } : undefined;
  }, [config]);
}

/**
 * One resolution per input and payment chain: the caller sends to this answer.
 * A resolver or gateway error is unavailable, never an address; a different
 * payment-chain address comes back as `networkMismatch`.
 */
export function lookupSendRecipient(
  value: string,
  chainId: number,
  deps: RecipientDeps,
  signal: AbortSignal,
  bareWord?: BareWord,
): Promise<ResolveResult> {
  return resolveRecipient(value, deps, signal, chainId, bareWord);
}

/** `bareWord`: how the selected destination reads a dotless word (`BareWord`). */
export function useSendRecipient(
  input: string,
  chainId: number,
  attempt = 0,
  bareWord?: BareWord,
): Lookup {
  const deps = useRecipientDeps();
  const [result, setResult] = useState<{
    input: string;
    chainId: number;
    deps: RecipientDeps | undefined;
    lookup: Lookup;
    attempt: number;
    bareWord: BareWord | undefined;
  }>();
  const value = input.trim();

  useEffect(() => {
    if (!value) return;
    const controller = new AbortController();
    const { signal } = controller;
    const publish = (lookup: Lookup) => {
      if (!signal.aborted) setResult({ input, chainId, deps, lookup, attempt, bareWord });
    };
    const timer = setTimeout(() => {
      void (async () => {
        if (!deps) {
          publish({ status: "unavailable", reason: "Lookup unavailable" });
          return;
        }
        publish(await lookupSendRecipient(value, chainId, deps, signal, bareWord));
      })().catch(() => publish({ status: "unavailable", reason: "Lookup unavailable" }));
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [input, value, chainId, deps, attempt, bareWord]);

  if (!value) return EMPTY;
  return result?.input === input &&
    result.chainId === chainId &&
    result.deps === deps &&
    result.attempt === attempt &&
    result.bareWord === bareWord
    ? result.lookup
    : LOOKING;
}
