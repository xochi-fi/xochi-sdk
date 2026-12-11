import { useLayoutEffect, useRef, useState } from "react";
import { CANTON_MAINNET_CHAIN_ID } from "@xochi/client";
import type { CantonConnectResult } from "@xochi/widget-lib";
import { METATARZ_NETWORK } from "../../config.js";
import {
  hasMetatarzProvider,
  METATARZ_MAINNET,
  metatarzProvider,
  readMetatarzSession,
} from "../send/metatarz.js";

const HOST_NOTES: Record<Exclude<CantonConnectResult, "connected" | "unavailable">, string> = {
  declined: "Connection declined.",
  locked: "Unlock your wallet and try again.",
  network: "Select Canton MainNet in Metatarz.",
  party: "Select an allocated Canton MainNet party in Metatarz.",
  changed: "Wallet changed. Try again.",
  failed: "Check your Metatarz connection and retry.",
};

/**
 * `connectHost`: a first-party host connects Metatarz on its own origin and
 * shares the verified party (`hostCantonRecipient`). The frame then never asks
 * the wallet itself: an embedded frame is a separate site to the wallet.
 */
export function useCantonRecipientFill(
  chainId: number,
  scope: string,
  locked: boolean,
  connectHost?: () => Promise<CantonConnectResult>,
) {
  // Xochi has one Canton destination. Metatarz's TestNet and EVM facade IDs
  // confer no authority to supply a party for this route.
  const destination = chainId === CANTON_MAINNET_CHAIN_ID ? METATARZ_MAINNET : undefined;
  const network = destination === METATARZ_NETWORK ? destination : undefined;
  const embedded = window.parent !== window;
  const isolated = !connectHost && embedded && window.origin === "null";
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [offerInstall, setOfferInstall] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    setNote("");
    setOfferInstall(false);
    setBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [chainId, scope, locked]);

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setNote("");
    setOfferInstall(false);
  }

  function unavailable(detected: boolean) {
    setNote(
      detected
        ? "Xochi can’t access Metatarz here. Open Metatarz and paste your Canton party ID."
        : "If Metatarz is installed, open it and paste your Canton party ID.",
    );
    setOfferInstall(!detected);
  }

  async function fillFromHost(connect: () => Promise<CantonConnectResult>) {
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setNote("");
    setOfferInstall(false);
    try {
      const result = await connect();
      if (request.signal.aborted || result === "connected") return;
      if (result === "unavailable") unavailable(false);
      else setNote(HOST_NOTES[result]);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  async function fill(apply: (party: string) => void) {
    if (!network || isolated || locked || pending.current) return;
    if (connectHost) return fillFromHost(connectHost);
    const wallet = metatarzProvider();
    if (!wallet) {
      unavailable(hasMetatarzProvider());
      return;
    }

    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setNote("");
    setOfferInstall(false);
    try {
      const session = await readMetatarzSession(wallet, true, network, request.signal);
      if (request.signal.aborted) return;
      const activeWallet = metatarzProvider();
      if (!activeWallet) {
        unavailable(true);
      } else if (session.kind === "changed" || wallet !== activeWallet) {
        setNote("Wallet changed. Try again.");
      } else if (session.kind === "connected") {
        apply(session.primaryParty);
      } else if (session.kind === "wrong-network") {
        setNote("Select Canton MainNet in Metatarz.");
      } else if (session.kind === "no-primary") {
        setNote("Select an allocated Canton MainNet party in Metatarz.");
      } else {
        setNote("Check your Metatarz connection and retry.");
      }
    } catch (error) {
      if (!request.signal.aborted) {
        const activeWallet = metatarzProvider();
        if (!activeWallet) return unavailable(true);
        if (wallet !== activeWallet) return setNote("Wallet changed. Try again.");
        const { code, message } = (error as { code?: unknown; message?: unknown } | null) ?? {};
        if (code === 4100 && message === "Unauthorized: unknown origin") {
          unavailable(true);
        } else if (
          code === 4100 &&
          typeof message === "string" &&
          /wallet is locked/i.test(message)
        ) {
          setNote("Unlock your wallet and try again.");
        } else if (code === 4001) {
          setNote("Connection declined.");
        } else {
          setNote("Check your Metatarz connection and retry.");
        }
      }
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  const available = network !== undefined;
  return {
    fill,
    cancel,
    busy,
    note:
      available && isolated && !locked
        ? "Xochi can’t access Metatarz here. Open Metatarz and paste your Canton party ID."
        : note,
    available,
    isolated,
    offerInstall: available && !isolated && !locked && offerInstall,
  };
}
