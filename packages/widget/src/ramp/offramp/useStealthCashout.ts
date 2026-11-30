/**
 * Drives one stealth cash-out (`peer_offramp`) through `@xochi/client`'s `cashoutUpdate`:
 *
 *   prepare -> the stealth key signs `PrepareCashout`; the Worker returns the Peer quote, the
 *              approve op, the Permit2 pull and the challenges; `verifyPreparedCashout`
 *              checks every one against the pins and the request before anything is signed;
 *   confirm -> one user action, several stealth-key signatures (approve op, authorization,
 *              Permit2, execute), then submit approve and execute with their own keys;
 *   track   -> Riddler's status, with the status token from submit;
 *   cancel  -> a verified `CancelCashout`, signed by the stealth key.
 *
 * The connected wallet is never the source and never signs.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  signCashoutCancel,
  signPrepareCashout,
  signVerifiedCashout,
  verifyCashoutChallenge,
  verifyPreparedCashout,
  type SignedCashout,
} from "@xochi/signer";
import {
  buildCashoutPrepareBody,
  cashoutSubmitBody,
  cashoutUpdate,
  initialCashoutModel,
  parseCashoutStatus,
  type CashoutModel,
  type CashoutMsg,
  type CashoutStatusView,
} from "@xochi/client";
import type { StealthCashoutConfig } from "../../config.js";
import {
  cashoutRailOptions,
  liveStealthCashoutPort,
  loadCashoutRails,
  type CashoutRailOption,
  type CashoutSource,
  type StealthCashoutPort,
} from "./stealthCashout.js";

export interface CashoutForm {
  rail: string;
  currency: string;
  minRate: bigint;
  payeeAccount: string;
}

/** Prepare proofs live this long; the server allows up to 300 s. */
const PROOF_LIFETIME_SECONDS = 120;
const RETRY_MS = 5_000;
const POLL_MS = 15_000;
/** Submits and approval polls together: about 10 minutes at RETRY_MS. */
const MAX_SUBMIT_ATTEMPTS = 120;
const RETRYABLE = new Set(["approval_pending", "rate_limit_exceeded", "service_unavailable"]);

export function useStealthCashout(input: {
  source: CashoutSource;
  refundMetaAddress: string;
  config: StealthCashoutConfig;
  port: StealthCashoutPort;
}) {
  const { source, refundMetaAddress, config, port } = input;
  const [model, setModel] = useState<CashoutModel>(initialCashoutModel);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const modelRef = useRef(model);
  const signedRef = useRef<SignedCashout | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const dispatch = useCallback((msg: CashoutMsg) => {
    modelRef.current = cashoutUpdate(modelRef.current, msg);
    if (alive.current) setModel(modelRef.current);
  }, []);

  const reply = (body: unknown): CashoutStatusView | null => {
    try {
      return parseCashoutStatus(body);
    } catch {
      return null;
    }
  };

  const prepare = useCallback(
    async (form: CashoutForm) => {
      setRefusal(null);
      dispatch({ type: "prepare" });
      if (modelRef.current.phase !== "preparing") return;
      setBusy(true);
      try {
        const request = {
          originChainId: source.originChainId,
          stealthAddress: source.stealthAddress,
          originToken: source.token,
          originAmount: source.amount,
          rail: form.rail,
          currency: form.currency,
          minRate: form.minRate,
          refundMetaAddress,
          payeeAccount: form.payeeAccount,
        };
        const now = port.nowSec();
        let proof;
        try {
          proof = signPrepareCashout(
            request,
            {
              pin: config.pin,
              nonce: port.random32(),
              expiresAt: now + PROOF_LIFETIME_SECONDS,
              nowSec: now,
            },
            source.stealthPrivHex,
          );
        } catch (e) {
          dispatch({ type: "refused", reason: e instanceof Error ? e.message : String(e) });
          return;
        }
        const res = await port.prepare(buildCashoutPrepareBody(request, proof));
        if (!res.ok) {
          dispatch({ type: "server_error", code: res.code });
          return;
        }
        const checked = verifyPreparedCashout(res.data, {
          pin: config.pin,
          expected: {
            originChainId: source.originChainId,
            stealthAddress: source.stealthAddress,
            signerAddress: source.signerAddress,
            originAmount: source.amount,
            rail: form.rail,
            currency: form.currency,
            minRate: form.minRate,
            refundMetaAddress,
            payeeAccount: form.payeeAccount,
          },
          account: source.account,
          nowSec: port.nowSec(),
        });
        dispatch(
          checked.ok
            ? { type: "prepared", prepared: res.data, verified: checked.value }
            : { type: "refused", reason: checked.reason },
        );
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [source, refundMetaAddress, config, port, dispatch],
  );

  const submitUntilSettled = useCallback(async () => {
    // Approve once (exact retries reuse its key and signed body), then poll status until
    // `execution_ready` or a terminal approval state, then execute.
    let approveSent = false;
    for (let attempt = 0; attempt < MAX_SUBMIT_ATTEMPTS && alive.current; attempt++) {
      const m = modelRef.current;
      if (m.phase === "approving" && approveSent) {
        await port.sleep(RETRY_MS);
        const orderId = m.prepared?.order_id.toLowerCase();
        if (!orderId || !m.statusToken) return;
        const res = await port.status({ order_id: orderId, status_token: m.statusToken });
        if (!res.ok) {
          dispatch({ type: "server_error", code: res.code });
          if (!RETRYABLE.has(res.code)) return;
          continue;
        }
        const view = reply(res.data);
        if (!view) {
          dispatch({ type: "server_error", code: "unknown_error" });
          return;
        }
        dispatch({ type: "status", reply: view });
        continue;
      }
      const signed = signedRef.current;
      const body = signed ? cashoutSubmitBody(m, signed) : null;
      if (!body) return;
      const res = await port.submit(body);
      if (res.ok) {
        const view = reply(res.data);
        if (!view) {
          dispatch({ type: "server_error", code: "unknown_error" });
          return;
        }
        if (body.phase === "approve") approveSent = true;
        dispatch({ type: body.phase === "approve" ? "approved" : "executed", reply: view });
        continue;
      }
      dispatch({ type: "server_error", code: res.code });
      if (!RETRYABLE.has(res.code)) return;
      await port.sleep(RETRY_MS);
    }
  }, [port, dispatch]);

  const confirm = useCallback(async () => {
    const m = modelRef.current;
    if (m.phase !== "review" || !m.verified || busy) return;
    setBusy(true);
    try {
      // One user action; every signature is over a digest verified above.
      signedRef.current = signVerifiedCashout(m.verified, source.stealthPrivHex);
      let approve = port.random32();
      let execute = port.random32();
      while (approve === execute) execute = port.random32();
      dispatch({ type: "confirm", keys: { approve, execute } });
      await submitUntilSettled();
    } catch (e) {
      setRefusal(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [busy, source, port, dispatch, submitUntilSettled]);

  // Status poll while the order is open.
  const tracking = model.phase === "tracking" || model.phase === "cancelling";
  const token = model.statusToken;
  const orderId = model.prepared?.order_id;
  useEffect(() => {
    if (!tracking || !token || !orderId) return;
    let stop = false;
    void (async () => {
      while (!stop && alive.current) {
        await port.sleep(POLL_MS);
        if (stop) return;
        const res = await port.status({ order_id: orderId.toLowerCase(), status_token: token });
        if (stop) return;
        if (!res.ok) {
          dispatch({ type: "server_error", code: res.code });
          // A lost or revoked token will not come back by polling.
          if (!RETRYABLE.has(res.code)) return;
          continue;
        }
        const view = reply(res.data);
        if (view) dispatch({ type: "status", reply: view });
        if (modelRef.current.phase === "closed") return;
      }
    })();
    return () => {
      stop = true;
    };
  }, [tracking, token, orderId, port, dispatch]);

  const cancel = useCallback(async () => {
    const m = modelRef.current;
    if (m.phase !== "tracking" || !m.verified || !m.prepared || busy) return;
    const challenge = m.status?.cancelChallenge ?? m.prepared.cancel_challenge;
    const checked = verifyCashoutChallenge("CancelCashout", challenge, {
      pin: config.pin,
      originChainId: source.originChainId,
      quote: m.verified.quote,
      quoteHash: m.verified.quoteHash,
      nowSec: port.nowSec(),
    });
    if (!checked.ok) {
      setRefusal(checked.reason);
      return;
    }
    setBusy(true);
    try {
      dispatch({ type: "cancel", key: port.random32() });
      const key = modelRef.current.keys.cancel;
      if (modelRef.current.phase !== "cancelling" || !key) return;
      const res = await port.cancel({
        order_id: m.prepared.order_id.toLowerCase(),
        idempotency_key: key,
        cancel_signature: signCashoutCancel(
          checked.value.digest,
          m.verified.signerAddress,
          source.stealthPrivHex,
        ),
      });
      if (!res.ok) {
        dispatch({ type: "server_error", code: res.code });
        return;
      }
      const view = reply(res.data);
      dispatch(
        view ? { type: "cancelled", reply: view } : { type: "server_error", code: "unknown_error" },
      );
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [busy, config, source, port, dispatch]);

  const reset = useCallback(() => {
    signedRef.current = null;
    setRefusal(null);
    dispatch({ type: "reset" });
  }, [dispatch]);

  return { model, refusal: refusal ?? model.refusal, busy, prepare, confirm, cancel, reset };
}

/**
 * Cash-out rails while `enabled`: read once from discovery, with the env config as the
 * fallback when discovery lists none. Empty while loading and when the server has the
 * feature off.
 */
export function useCashoutRails(
  enabled: boolean,
  config: StealthCashoutConfig | undefined,
  port: Pick<StealthCashoutPort, "rails"> = liveStealthCashoutPort,
): readonly CashoutRailOption[] {
  const [rails, setRails] = useState<readonly CashoutRailOption[]>([]);
  useEffect(() => {
    if (!enabled || !config) {
      setRails([]);
      return;
    }
    let stale = false;
    void loadCashoutRails(port).then((discovered) => {
      if (!stale) setRails(cashoutRailOptions(discovered, config));
    });
    return () => {
      stale = true;
    };
  }, [enabled, config, port]);
  return rails;
}
