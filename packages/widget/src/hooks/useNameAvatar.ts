import { getPublicClient } from "@wagmi/core";
import { useQuery } from "@tanstack/react-query";
import { useConfig } from "wagmi";
import type { Address } from "viem";

import { resolveNameAvatar, type AvatarSources } from "../lib/recipient/avatar.js";
import type { PrimaryName } from "../lib/recipient/index.js";

const NONE: AvatarSources = [];

/**
 * The avatar image sources for a verified name, best first; empty while the
 * lookup runs, when the name has none, and on any failure (logged by
 * resolveNameAvatar). Cached per name and address for the session.
 */
export function useNameAvatar(
  name: PrimaryName | undefined,
  owner: Address | undefined,
): AvatarSources {
  const config = useConfig();
  const clientFor = (chainId: number) =>
    config.chains.some((chain) => chain.id === chainId)
      ? getPublicClient(config, { chainId })
      : undefined;
  const mainnetClient = clientFor(1);
  const query = useQuery({
    queryKey: ["name-avatar", name?.service, name?.name, owner],
    queryFn: ({ signal }) =>
      resolveNameAvatar(name!, owner!, { mainnetClient: mainnetClient!, clientFor }, signal),
    enabled: name !== undefined && owner !== undefined && mainnetClient !== undefined,
    staleTime: Infinity,
    retry: false,
  });
  return query.data ?? NONE;
}
