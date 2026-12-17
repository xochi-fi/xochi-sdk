import { getPublicClient } from "@wagmi/core";
import { useQuery } from "@tanstack/react-query";
import { useConfig } from "wagmi";
import type { Address } from "viem";

import {
  resolvePrimaryName,
  type PrimaryName,
  type RecipientDeps,
} from "../lib/recipient/index.js";

export function usePrimaryName(address: Address | undefined): PrimaryName | undefined {
  const config = useConfig();
  const clientFor = (chainId: number) =>
    config.chains.some((chain) => chain.id === chainId)
      ? getPublicClient(config, { chainId })
      : undefined;
  const mainnetClient = clientFor(1);
  const deps: RecipientDeps | undefined = mainnetClient ? { mainnetClient, clientFor } : undefined;
  const query = useQuery({
    queryKey: ["wallet-primary-name", address],
    // TanStack Query reserves undefined for "no data" and rejects it from a
    // successful query. Cache the absence explicitly, then keep the hook's
    // component-facing API unchanged below.
    queryFn: async ({ signal }) => (await resolvePrimaryName(address!, deps!, signal)) ?? null,
    enabled: address !== undefined && deps !== undefined,
    staleTime: Infinity,
    retry: false,
  });
  return query.data ?? undefined;
}
