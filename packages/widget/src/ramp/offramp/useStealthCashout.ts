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
  RETRYABLE_CASHOUT_ERRORS,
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
import {
  findCashoutOrder,
  removeCashoutOrder,
  saveCashoutOrder,
  type StoredCashoutOrder,
} from "./cashoutOrders.js";

export interface CashoutForm {
  rail: string;
  currency: string;
  minRate: bigint;
  payeeAccount: string;
}

/**
 * Prepare proofs live this long: enough for one prepare round trip with margin, well inside
 * the server's 300 s cap, so a captured proof is soon useless.
 */
const PROOF_LIFETIME_SECONDS = 120;
/** Between exact retries and approval polls: one Base block is about 2 s, an L1 one 12 s. */
const RETRY_MS = 5_000;
/** Order status after execute changes on human timescales (a buyer pays fiat). */
const POLL_MS = 15_000;
/**
 * Safety cap on submit retries and approval polls. In practice the loop ends first at the
 * execute challenge's expiry (at most the quote's 900 s), after which nothing can be submitted.
 */
const MAX_SUBMIT_ATTEMPTS = 240;
/** Polling codes that cannot heal by asking again: the token or order is gone. */
const POLL_STOP = new Set(["not_found", "unauthorized", "invalid_authorization"]);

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
  const cancelKeyRef = useRef<{ digest: string; key: string } | null>(null);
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

  // Resume an open order saved before a reload: tracking and cancel only (nothing to sign
  // but a cancel). What cancel needs from the quote comes from the record.
  const resumedRef = useRef<StoredCashoutOrder | null>(null);
  useEffect(() => {
    const saved = findCashoutOrder(source.paymentRef);
    if (!saved || saved.originChainId !== source.originChainId) return;
    resumedRef.current = saved;
    dispatch({ type: "resume", orderId: saved.orderId, statusToken: saved.statusToken });
  }, [source.paymentRef, source.originChainId, dispatch]);

  // Persist while open, forget at a terminal status.
  useEffect(() => {
    const { orderId, statusToken, status, verified } = model;
    if (!orderId || !statusToken) return;
    if (status?.terminal) {
      removeCashoutOrder(orderId);
      return;
    }
    const quote = verified
      ? { quoteHash: verified.quoteHash, quoteExpiresAt: String(verified.quote.expiresAt) }
      : resumedRef.current?.orderId === orderId
        ? resumedRef.current
        : null;
    if (!quote) return;
    saveCashoutOrder({
      orderId,
      statusToken,
      paymentRef: source.paymentRef,
      quoteHash: quote.quoteHash,
      quoteExpiresAt: quote.quoteExpiresAt,
      originChainId: source.originChainId,
    });
  }, [model, source.paymentRef, source.originChainId]);

  const reply = (body: unknown): CashoutStatusView | null => {
    try {
      return parseCashoutStatus(body);
    } catch {
      return null;
    }
  };

  const prepare = useCallback(
    async (form: CashoutForm) => {
      // One prepare at a time: a second would spend another proof and open an orphan order.
      const phase = () => modelRef.current.phase;
      if (phase() === "preparing") return;
      setRefusal(null);
      dispatch({ type: "prepare" });
      if (phase() !== "preparing") return;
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
    const giveUp = () => {
      if (alive.current) dispatch({ type: "give_up" });
    };
    for (let attempt = 0; attempt < MAX_SUBMIT_ATTEMPTS && alive.current; attempt++) {
      const m = modelRef.current;
      if (m.phase !== "approving" && m.phase !== "executing") return;
      // Past the execute challenge nothing can be submitted: stop, keep the status token.
      if (m.verified && BigInt(port.nowSec()) > m.verified.executeExpiresAt) return giveUp();
      if (m.phase === "approving" && approveSent) {
        await port.sleep(RETRY_MS);
        const orderId = m.orderId;
        if (!orderId || !m.statusToken) return giveUp();
        const res = await port.status({ order_id: orderId, status_token: m.statusToken });
        if (!res.ok) {
          dispatch({ type: "server_error", code: res.code });
          if (!RETRYABLE_CASHOUT_ERRORS.has(res.code)) return;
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
      if (!RETRYABLE_CASHOUT_ERRORS.has(res.code)) return;
      await port.sleep(RETRY_MS);
    }
    giveUp();
  }, [port, dispatch]);

  const confirm = useCallback(async () => {
    const m = modelRef.current;
    if (m.phase !== "review" || !m.verified || busy) return;
    setBusy(true);
    try {
      // One user action; every signature is over a digest verified above.
      signedRef.current = signVerifiedCashout(m.verified, source.stealthPrivHex, port.nowSec());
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
  const orderId = model.orderId;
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
          // A lost or revoked token will not come back by polling; anything else may.
          if (POLL_STOP.has(res.code)) return;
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
    if (m.phase !== "tracking" || !m.orderId || busy) return;
    // From this session's verified quote, or from the record a reload resumed.
    const resumed = resumedRef.current?.orderId === m.orderId ? resumedRef.current : null;
    const quoteHash = m.verified?.quoteHash ?? resumed?.quoteHash;
    const expiresAt =
      m.verified?.quote.expiresAt ?? (resumed ? BigInt(resumed.quoteExpiresAt) : undefined);
    const challenge = m.status?.cancelChallenge ?? m.prepared?.cancel_challenge;
    if (!quoteHash || expiresAt === undefined || !challenge) return;
    const checked = verifyCashoutChallenge("CancelCashout", challenge, {
      pin: config.pin,
      originChainId: source.originChainId,
      quote: { orderId: m.orderId, expiresAt },
      quoteHash,
      nowSec: port.nowSec(),
    });
    if (!checked.ok) {
      setRefusal(checked.reason);
      return;
    }
    setBusy(true);
    try {
      // Same key only to resend the same signed cancel; a renewed challenge is new content.
      const prior = cancelKeyRef.current;
      const key0 = prior?.digest === checked.value.digest ? prior.key : port.random32();
      cancelKeyRef.current = { digest: checked.value.digest, key: key0 };
      dispatch({ type: "cancel", key: key0 });
      const key = modelRef.current.keys.cancel;
      if (modelRef.current.phase !== "cancelling" || !key) return;
      const res = await port.cancel({
        order_id: m.orderId,
        idempotency_key: key,
        cancel_signature: signCashoutCancel(
          checked.value.digest,
          source.signerAddress,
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
