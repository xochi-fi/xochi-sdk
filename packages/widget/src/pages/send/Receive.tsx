import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { getAccount, sendTransaction, waitForTransactionReceipt } from "@wagmi/core";
import { useAccount, useConfig } from "wagmi";
import type { Address } from "viem";
import {
  buildRegisterStealthMetaAddressTx,
  readStealthRegistration,
  type StealthRegistration,
} from "../../lib/recipient/index.js";
import { StealthIdentityControls } from "../../components/StealthIdentityControls.js";
import { STEALTH_IDENTITY_ACTION_COPY } from "../../lib/stealthIdentityCopy.js";
import { STEALTH_IDENTITY_V2_LIVE } from "../../config.js";
import { chainName } from "./addressSend.js";
import { abbreviateMetaAddress } from "./stealthRecipient.js";
import { useRecipientDeps } from "./useSendRecipient.js";
import { buildQrSvg } from "../../lib/qr.js";
import { StealthInvite } from "./StealthInvite.js";
import { useStealth } from "../../hooks/useStealth.js";
import { HOST_WALLET_ID } from "../../wagmi.js";
import { STEALTH_SIGN_WARNING } from "../trade/settlementCopy.js";

function ReceiveValue({ label, value }: { label: string; value: string }) {
  const { path, size } = buildQrSvg(value);
  const [feedback, setFeedback] = useState("");
  const code = useRef<HTMLElement>(null);
  const shortened = label === "Stealth address" ? abbreviateMetaAddress(value) : value;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("Copied");
    } catch {
      setFeedback("Select the address to copy it");
      requestAnimationFrame(() => {
        if (code.current) window.getSelection()?.selectAllChildren(code.current);
      });
    }
  };
  return (
    <div className="send-receive__value">
      <strong>{label}</strong>
      <code ref={code} className="send-review__mono" title={value}>
        {feedback === "Select the address to copy it" ? value : shortened}
      </code>
      <button type="button" className="send-secondary" onClick={() => void copy()}>
        Copy {label}
      </button>
      <span role="status">{feedback}</span>
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width="110"
        height="110"
        role="img"
        aria-label={`${label} QR code`}
      >
        <rect width={size} height={size} fill="white" />
        <path d={path} fill="black" shapeRendering="crispEdges" />
      </svg>
    </div>
  );
}

interface ReceiveProps {
  compact?: boolean;
  onConnect?: () => void;
  reviewRequested?: boolean;
}

export function Receive({ compact = false, onConnect, reviewRequested }: ReceiveProps) {
  const { address, chainId, connector, status } = useAccount();
  const stealth = useStealth();
  const deps = useRecipientDeps();
  const meta = stealth.encodedMetaAddress;
  const [initialReview, setInitialReview] = useState(reviewRequested === true);
  const pending = useRef<object | null>(null);
  useEffect(() => {
    setInitialReview(false);
  }, []);

  return (
    <section className="send-review" aria-label="Receive">
      {status === "disconnected" ? (
        <>
          <p className="send-note">Connect your wallet so people can send to you with Stealth.</p>
          <button type="button" className="submit-btn send-cta" onClick={onConnect}>
            Connect wallet
          </button>
        </>
      ) : status === "connected" && address ? (
        <ConnectedReceive
          key={JSON.stringify([address, chainId, connector?.uid, meta])}
          address={address}
          chainId={chainId}
          connectorId={connector?.uid}
          mobileMetaMask={
            connector?.id === HOST_WALLET_ID &&
            "mobileMetaMask" in connector &&
            typeof connector.mobileMetaMask === "function" &&
            connector.mobileMetaMask() === true
          }
          stealth={stealth}
          deps={deps}
          compact={compact}
          initialReview={initialReview}
          pending={pending}
        />
      ) : (
        <p className="send-note" role="status">
          Waiting for wallet connection…
        </p>
      )}
      {status === "connected" && address && (
        <StealthIdentityControls key={`${address}:${connector?.uid}`} />
      )}
      <StealthInvite />
    </section>
  );
}

function ConnectedReceive({
  address,
  chainId,
  connectorId,
  mobileMetaMask,
  stealth,
  deps,
  compact,
  initialReview,
  pending,
}: {
  address: Address;
  chainId: number | undefined;
  connectorId: string | undefined;
  mobileMetaMask: boolean;
  stealth: ReturnType<typeof useStealth>;
  deps: ReturnType<typeof useRecipientDeps>;
  compact: boolean;
  initialReview: boolean;
  pending: { current: object | null };
}) {
  const config = useConfig();
  const locked = stealth.keyStatus === "locked";
  const meta = stealth.encodedMetaAddress;
  const [addressKind, setAddressKind] = useState<"stealth" | "wallet">("stealth");
  const chooseAddress = (kind: "stealth" | "wallet", event?: KeyboardEvent<HTMLButtonElement>) => {
    setAddressKind(kind);
    if (event) {
      event.preventDefault();
      event.currentTarget.parentElement
        ?.querySelector<HTMLButtonElement>(`[data-receive-kind="${kind}"]`)
        ?.focus();
    }
  };
  const moveAddress = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") chooseAddress("stealth", event);
    else if (event.key === "ArrowRight" || event.key === "ArrowDown")
      chooseAddress("wallet", event);
  };
  // Only this button's request, never a Claims scan or a publication unlock.
  const [setupPending, setSetupPending] = useState<Promise<boolean> | null>(null);
  const setup = () => {
    const attempt = stealth.initializeKeys();
    setSetupPending(attempt);
    void attempt.finally(() =>
      setSetupPending((current) => (current === attempt ? null : current)),
    );
  };
  const [revision, refresh] = useState(0);
  const [checked, setChecked] = useState<{
    deps: typeof deps;
    revision: number;
    registration: StealthRegistration;
  }>();
  const [review, setReview] = useState(initialReview);
  const reviewHeading = useRef<HTMLElement>(null);
  const [submission, setSubmission] = useState<"idle" | "failed" | object>("idle");
  const isSubmitting = typeof submission === "object";
  const scope = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => {
      controller.abort();
      if (scope.current === controller) scope.current = null;
    };
  }, [deps]);

  const registration =
    checked?.deps === deps && checked?.revision === revision ? checked.registration : undefined;
  useEffect(() => {
    if (!meta || !chainId || !deps || !scope.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, scope.current.signal]);
    void readStealthRegistration(
      address,
      deps,
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    ).then((value) => {
      if (!signal.aborted) setChecked({ deps, revision, registration: value });
    });
    return () => controller.abort();
  }, [address, chainId, deps, meta, revision]);

  let tx: ReturnType<typeof buildRegisterStealthMetaAddressTx> | undefined;
  if (chainId && deps && meta && (chainId === 1 || deps.clientFor(chainId))) {
    try {
      tx = buildRegisterStealthMetaAddressTx(meta, chainId);
    } catch {
      // No eligible registration transaction on this network.
    }
  }

  const entry = registration?.status === "published" ? registration.entry : undefined;
  const matches = entry?.metaAddress === meta?.toLowerCase();
  const canPublish =
    stealth.keysReady &&
    !stealth.identityReadOnly &&
    !stealth.hasV2Identity &&
    registration?.status === "not_published";

  const showReview = canPublish && !!tx && review;
  useEffect(() => {
    if (showReview) reviewHeading.current?.focus();
  }, [showReview]);

  const approve = async () => {
    const signal = scope.current?.signal;
    if (!review || !canPublish || !chainId || !tx || !deps || !signal || pending.current) return;
    const isCurrent = () => {
      const account = getAccount(config);
      return (
        !signal.aborted &&
        account.status === "connected" &&
        account.address === address &&
        account.chainId === chainId &&
        account.connector?.uid === connectorId &&
        stealth.getLegacyPublicationAddress() === meta
      );
    };
    if (!isCurrent()) return;

    const attempt = {};
    pending.current = attempt;
    setSubmission(attempt);
    let requestedSend = false;
    try {
      const latest = await readStealthRegistration(
        address,
        deps,
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      );
      if (!isCurrent()) return;
      const unchanged =
        latest.status === "not_published"
          ? registration?.status === "not_published"
          : latest.status === "published" &&
            latest.entry.chainId === entry?.chainId &&
            latest.entry.metaAddress === entry?.metaAddress;
      if (!unchanged) {
        setChecked({ deps, revision, registration: latest });
        setReview(false);
        setSubmission("idle");
        return;
      }

      requestedSend = true;
      const hash = await sendTransaction(config, { ...tx, chainId, account: address });
      const receipt = await waitForTransactionReceipt(config, { hash, chainId });
      if (receipt.status !== "success") throw new Error("Registration reverted");
      if (isCurrent()) {
        setReview(false);
        setSubmission("idle");
        refresh((previous) => previous + 1);
      }
    } catch {
      if (isCurrent()) {
        setSubmission("failed");
        setReview(false);
        refresh((previous) => previous + 1);
      }
    } finally {
      if (pending.current === attempt) pending.current = null;
      // The final read may reject a review without triggering a render or
      // unmount. Release only this attempt's pending UI before any send.
      if (!requestedSend && scope.current) {
        setSubmission((current) => (current === attempt ? "idle" : current));
      }
    }
  };

  return (
    <>
      {compact && meta && (
        <div className="send-receive__kind" role="radiogroup" aria-label="Receive address">
          <button
            type="button"
            role="radio"
            aria-checked={addressKind === "stealth"}
            data-receive-kind="stealth"
            tabIndex={addressKind === "stealth" ? 0 : -1}
            onClick={() => chooseAddress("stealth")}
            onKeyDown={moveAddress}
          >
            Stealth
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={addressKind === "wallet"}
            data-receive-kind="wallet"
            tabIndex={addressKind === "wallet" ? 0 : -1}
            onClick={() => chooseAddress("wallet")}
            onKeyDown={moveAddress}
          >
            Wallet
          </button>
        </div>
      )}
      {meta && (!compact || addressKind === "stealth") ? (
        <>
          <p className="send-note">
            {locked ? "Share this address without unlocking." : "Share this reusable address."}
          </p>
          <ReceiveValue key={meta} label="Stealth address" value={meta} />
        </>
      ) : !stealth.identityReadOnly && !stealth.hasV2Identity ? (
        <>
          {!STEALTH_IDENTITY_V2_LIVE && (
            <p className="send-note">
              {locked ? "Sign to unlock Stealth." : "Sign to set up Stealth."}{" "}
              {STEALTH_SIGN_WARNING}
            </p>
          )}
          <button
            type="button"
            className="send-secondary"
            disabled={stealth.isLoading}
            onClick={setup}
          >
            {locked ? "Unlock Stealth" : "Set up Stealth"}
          </button>
          {mobileMetaMask && setupPending && stealth.isLoading && (
            <p className="send-note" role="status">
              Open MetaMask to review the request.
            </p>
          )}
          {stealth.error && (
            <p role="alert">
              {locked ? "Could not unlock Stealth" : "Stealth setup could not finish"}
            </p>
          )}
        </>
      ) : null}
      {(!compact || !meta || addressKind === "wallet") && (
        <ReceiveValue label="Wallet address" value={address} />
      )}
      {meta && (
        <section className="send-review" aria-label="Wallet lookup">
          <p className="send-note" role="status">
            {entry
              ? matches
                ? `Wallet lookup on · ${chainName(entry.chainId)}`
                : "Stealth payments go to another wallet"
              : registration?.status === "not_published"
                ? "Wallet lookup off on checked networks"
                : registration?.status === "unknown" || !deps || !chainId
                  ? "Wallet lookup status unavailable"
                  : "Checking wallet lookup…"}
          </p>
          {(stealth.hasV2Identity || (entry && !matches)) && (
            <p className="send-note">{STEALTH_IDENTITY_ACTION_COPY.publicationPending}</p>
          )}
          {!stealth.identityReadOnly &&
            !stealth.keysReady &&
            registration?.status === "not_published" && (
              <>
                <p className="send-note">{STEALTH_SIGN_WARNING}</p>
                <button
                  type="button"
                  className="send-secondary"
                  disabled={stealth.isLoading}
                  onClick={() => void stealth.initializeKeys()}
                >
                  {STEALTH_IDENTITY_ACTION_COPY.unlockPublication}
                </button>
              </>
            )}
          {canPublish && !tx && (
            <p className="send-note">Publishing is unavailable on this network.</p>
          )}
          {submission === "failed" && <p role="alert">Publication could not be confirmed</p>}
          {canPublish &&
            tx &&
            chainId &&
            (review ? (
              <section className="send-review" aria-label="Publish wallet lookup?">
                <strong ref={reviewHeading} tabIndex={-1}>
                  Publish wallet lookup?
                </strong>
                <p className="send-note">
                  Anyone can link this wallet to your Stealth receiving address. Payments still use
                  one-time addresses.
                </p>
                <p className="send-note">Publish on {chainName(chainId)}</p>
                <div className="send-review__actions">
                  <button
                    type="button"
                    className="send-secondary"
                    disabled={isSubmitting}
                    onClick={() => setReview(false)}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    className="submit-btn send-cta"
                    disabled={isSubmitting}
                    onClick={() => void approve()}
                  >
                    {isSubmitting ? "Waiting for wallet or network…" : "Confirm in wallet"}
                  </button>
                </div>
              </section>
            ) : (
              <button
                type="button"
                className="send-secondary"
                onClick={() => {
                  setSubmission("idle");
                  setReview(true);
                }}
              >
                Publish wallet lookup
              </button>
            ))}
        </section>
      )}
    </>
  );
}
