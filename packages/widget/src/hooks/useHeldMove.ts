/**
 * "Move to my wallet" for held `P''` rows (`lib/heldMoveFlow.ts`), bound to the
 * connected wallet. One move at a time.
 */

import { useCallback, useRef } from "react";
import { useConfig } from "wagmi";
import { getAccount, getPublicClient, sendTransaction, switchChain } from "wagmi/actions";
import type { Hex } from "viem";
import type { StealthKeys } from "@xochi/signer";
import { isUserRejection } from "../lib/eip712.js";
import { moveHeld, type MoveResult } from "../lib/heldMoveFlow.js";
import type { HeldPayment } from "../lib/restealth.js";

export type { MoveFailure, MoveResult } from "../lib/heldMoveFlow.js";

export function useHeldMove(
  getHeldKeys: (row: HeldPayment) => StealthKeys | null,
): (row: HeldPayment) => Promise<MoveResult> {
  const config = useConfig();
  const inFlight = useRef(new Map<string, Hex>());
  const busy = useRef(false);

  return useCallback(
    async (row) => {
      if (busy.current) return { moved: false, reason: "busy" };
      const account = getAccount(config);
      const client = getPublicClient(config, { chainId: row.chainId });
      if (!account.address || !client) return { moved: false, reason: "failed" };
      const wallet = account.address;
      busy.current = true;
      try {
        return await moveHeld(row, getHeldKeys(row), {
          client,
          wallet,
          walletChainId: account.chainId,
          switchChain: async (chainId) => {
            await switchChain(config, { chainId });
          },
          sendGas: (to, value) =>
            sendTransaction(config, { to, value, chainId: row.chainId, account: wallet }),
          isRejection: isUserRejection,
          inFlight: inFlight.current,
        });
      } finally {
        busy.current = false;
      }
    },
    [config, getHeldKeys],
  );
}
