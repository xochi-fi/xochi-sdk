import { getPublicClient } from "@wagmi/core";
import { useQuery } from "@tanstack/react-query";
import { useConfig } from "wagmi";
import type { Address } from "viem";

import {
  resolveNameAvatar,
  type AvatarAudience,
  type AvatarSources,
} from "../lib/recipient/avatar.js";
import type { PrimaryName } from "../lib/recipient/index.js";

const NONE: AvatarSources = [];

/**
 * The avatar image sources for a verified name, best first, as `audience` may
 * load them (resolveNameAvatar); empty while the lookup runs, when the name has
 * none, and on any failure (logged there). An answer is kept for the session;
 * a lookup that could not finish is not, and runs again on the next mount.
 */
export function useNameAvatar(
  name: PrimaryName | undefined,
  owner: Address | undefined,
  audience: AvatarAudience,
): AvatarSources {
  const config = useConfig();
  const clientFor = (chainId: number) =>
    config.chains.some((chain) => chain.id === chainId)
      ? getPublicClient(config, { chainId })
      : undefined;
  const mainnetClient = clientFor(1);
  const query = useQuery({
    queryKey: ["name-avatar", audience, name?.service, name?.name, owner],
    queryFn: ({ signal }) =>
      resolveNameAvatar(
        name!,
        owner!,
        { mainnetClient: mainnetClient!, clientFor },
        audience,
        signal,
      ),
    enabled: name !== undefined && owner !== undefined && mainnetClient !== undefined,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  return query.data ?? NONE;
}
