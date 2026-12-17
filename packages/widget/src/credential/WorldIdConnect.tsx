/**
 * World ID as a connectable provider in the Trust picker (staging only,
 * where the chain's `credentialProof` `worldId` is set): World checks that
 * the holder is an Orb-verified human, Xochi's World ID issuer (provider 4)
 * signs the credential, and the picker's own flow proves and records it.
 *
 *     (W) World ID                                         [Connect]
 *         Human verified by World ID; credential signed by Xochi's
 *         issuer (staging, simulator)
 *
 * Connect first says plainly what the record makes public (this wallet is a
 * verified human), then:
 *
 * 1. `connecting`: a signed RP context from the World ID issuer, then IDKit
 *    (lazy-loaded, `worldIdKit.ts`): the QR code carries its connector URI;
 * 2. `verifying`: the holder approves in the simulator (staging) or World App, the wallet signs the
 *    World ID credential request and the issuer checks the proof with World;
 * 3. `verified`: the issuer issued the credential; the picker's flow proves
 *    it and asks the holder to confirm the public record, as for any
 *    provider. Declined, the holder proves again from here with the plain
 *    renewal path (no second World round trip).
 *
 * `failed` offers a retry; `used` (409 `WORLD_ID_ALREADY_USED`, the
 * issuer's own nullifier check: this human already verified another wallet)
 * explains and offers none; `unavailable`
 * (503 `WORLD_ID_UNAVAILABLE`) offers a retry from the issuer's
 * `Retry-After`. Another wallet resets the row and drops any World session.
 *
 * Focus: a control that disappears with its state hands focus to the next
 * state's first control (or its message), never to the page.
 */

import { InfoTip } from "../components/InfoTip.js";
import type { Deployment } from "@xochi/sdk/deployments";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getAddress, type Address, type Hex } from "viem";

import { buildQrSvg } from "../lib/qr.js";
import {
  CredentialIssuerRefusedError,
  fetchRpContext,
  requestCredential,
  requestWorldIdCredential,
} from "./flow.js";
import type { ProviderDisplay } from "./providerCatalog.js";
import { issuerOrigin, type CredentialRefusal, type CredentialSignable } from "./request.js";
import { credentialRefusalNotice } from "./summary.js";
import { WORLD_ID_USED_LINE, worldIdRefusalKind } from "./worldIdRefusal.js";
import type { WorldIdConfig } from "./settings.js";
import type { CredentialSource, ProveOutcome } from "./useCredentialProof.js";
import type { IdkitLauncher } from "./worldIdKit.js";
import { useStalledPrompt } from "../lib/useStalledPrompt.js";

export type WorldIdPhase =
  | { kind: "idle" }
  /** What the record makes public, before anything starts. */
  | { kind: "disclosing" }
  /** RP context and IDKit; `uri` once World App can be opened. */
  | { kind: "connecting"; uri: string | null }
  /** Approving in World App (`app`), then the wallet's signature and the issuer's check (`issuer`). */
  | { kind: "verifying"; step: "app" | "issuer" }
  /** The issuer issued the credential; the picker's flow takes over. */
  | { kind: "verified" }
  /**
   * `refusal`: the issuer's, worded at render (its retry time counts down);
   * `retryAtMs` (device ms): when it said to retry; Try again waits until then.
   */
  | { kind: "failed"; message: string; refusal?: CredentialRefusal; retryAtMs?: number | null }
  /** This human already verified another wallet: no retry. */
  | { kind: "used" }
  /** World did not answer; retry from `retryAtMs` (device ms) when the issuer said. */
  | { kind: "unavailable"; retryAtMs: number | null };

export interface WorldIdConnectState {
  phase: WorldIdPhase;
  /** Device milliseconds, ticking while a retry time is pending. */
  nowMs: number;
  /** Connect: show what the record reveals. */
  start: () => void;
  /** Continue after the disclosure (or try again): run World ID. */
  proceed: () => void;
  /** Stop: back to Connect, the World session dropped. */
  cancel: () => void;
  /** After a declined or failed proof, prove again from the World ID issuer (no World round trip). */
  proveAgain: () => void;
}

/** Polling stops this long after the RP context's lifetime (device clock, from the fetch). */
const POLL_GRACE_MS = 60_000;

/** How long between IDKit polls. */
export const WORLD_ID_POLL_MS = 1_500;

const WORLD_ID_SIMULATOR = "https://simulator.worldcoin.org/";

/** The simulator deep link consumes IDKit's connector URI without changing the QR payload. */
function simulatorHref(connectorUri: string): string {
  const simulator = new URL(WORLD_ID_SIMULATOR);
  simulator.searchParams.set("connect_url", connectorUri);
  return simulator.href;
}

/** IDKit's error codes as the holder reads them. */
function idkitFailure(error: string | undefined, simulator: boolean): string {
  switch (error) {
    case "user_rejected":
    case "verification_rejected":
    case "cancelled":
      return simulator
        ? "Declined in the simulator. Try again."
        : "World ID was declined in World App.";
    case "credential_unavailable":
    case "world_id_3_not_available":
      return "This World ID is not Orb-verified.";
    case "max_verifications_reached":
      return WORLD_ID_USED_LINE;
    case "connection_failed":
    case "timeout":
      return simulator
        ? "No answer. Scan in the simulator, not World App."
        : "World App did not answer.";
    case "rp_signature_expired":
    case "timestamp_too_old":
      return "The World ID request expired.";
    default:
      return "World ID could not verify you.";
  }
}

/**
 * An issuer refusal on the World ID path as the holder reads it: World's own
 * verdicts in World ID's words, the issuer's limits and failures as the
 * picker's refusal notice says them (with the retry time it gave).
 */
function refusalMessage(
  refusal: CredentialRefusal,
  retryAtMs: number | null,
  nowMs: number,
  network: string,
): string {
  switch (refusal.code) {
    case "WORLD_ID_INVALID":
      return "World ID did not accept this proof.";
    case "WORLD_ID_EXPIRED":
      return "The World ID request expired.";
    case "WORLD_ID_REQUIRED":
      return "This wallet has no World ID credential yet; verify with World ID.";
    case "ORIGIN_NOT_ALLOWED":
      return "This site may not use the World ID issuer.";
    default:
      return credentialRefusalNotice({
        refusal,
        retryAtMs,
        nowMs,
        network,
        formatTime: (seconds) => clock(seconds * 1_000),
      }).message;
  }
}

/** The phase a refusal leads to. */
function refusedPhase(refusal: CredentialRefusal, retryAtMs: number | null): WorldIdPhase {
  const kind = worldIdRefusalKind(refusal);
  if (kind === "used") return { kind: "used" };
  if (kind === "unavailable") return { kind: "unavailable", retryAtMs };
  return {
    kind: "failed",
    message: refusalMessage(refusal, retryAtMs, Date.now(), "this network"),
    refusal,
    retryAtMs,
  };
}

/**
 * The plain renewal path on World ID's issuer: a wallet it already verified,
 * no World round trip. `own`: the World ID row shows its refusals (else the
 * picker's refusal notice does, as for a Renew from the receipt).
 */
export function worldIdRenewalSource(
  world: WorldIdConfig,
  deployment: Deployment,
  { own, fetchImpl }: { own: boolean; fetchImpl?: typeof fetch },
): CredentialSource {
  return {
    own,
    issuer: issuerOrigin(world.issuerUrl),
    request: ({ holder, now, sign }) =>
      requestCredential({
        issuerUrl: world.issuerUrl,
        deployment,
        holder,
        now,
        sign,
        providerId: world.providerId,
        fetchImpl,
      }),
  };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

export function useWorldIdConnect(params: {
  world: WorldIdConfig | null;
  deployment: Deployment;
  holder: Address | null;
  /** The picker's flow (`useCredentialProof().prove`). */
  prove: (source: CredentialSource) => Promise<ProveOutcome>;
  /** Called before World ID starts (the picker picks the 0x04 proof). */
  onStart?: () => void;
  /**
   * IDKit, from the host (`@xochi/widget/world-id`'s `launchIdkit`, with
   * `@worldcoin/idkit-core` installed). Without one World ID cannot start.
   */
  launch: IdkitLauncher | undefined;
  fetchImpl?: typeof fetch;
  pollMs?: number;
}): WorldIdConnectState {
  const {
    world,
    deployment,
    holder,
    onStart,
    launch,
    fetchImpl,
    pollMs = WORLD_ID_POLL_MS,
  } = params;
  const [phase, setPhase] = useState<WorldIdPhase>({ kind: "idle" });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const run = useRef<AbortController | null>(null);
  // The latest flow: the picker's choice may change between Connect and the proof.
  const prove = useRef(params.prove);
  prove.current = params.prove;

  const stop = useCallback((): void => {
    run.current?.abort(new Error("World ID stopped"));
    run.current = null;
  }, []);

  // Another wallet (or none): the World session is the old wallet's.
  useEffect(() => {
    stop();
    setPhase({ kind: "idle" });
  }, [holder, world, stop]);
  useEffect(() => stop, [stop]);

  const retryAtMs =
    phase.kind === "unavailable" || phase.kind === "failed" ? (phase.retryAtMs ?? null) : null;
  useEffect(() => {
    if (retryAtMs === null) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= retryAtMs) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [retryAtMs]);

  /** Hand a source to the picker's flow and land on the phase its outcome means. */
  const finish = useCallback(
    async (source: CredentialSource, controller: AbortController): Promise<void> => {
      const outcome = await prove.current(source);
      if (controller.signal.aborted) return;
      run.current = null;
      switch (outcome.kind) {
        case "refused":
          setPhase(refusedPhase(outcome.refusal, outcome.retryAtMs));
          return;
        case "failed":
          setPhase(
            outcome.stage === "credential"
              ? { kind: "failed", message: outcome.message }
              : { kind: "verified" },
          );
          return;
        case "skipped":
          // The picker's flow was busy (or locked): never drop the approval silently.
          setPhase({ kind: "failed", message: "Another proof is running." });
          return;
        case "sent":
        case "unsent":
          setPhase({ kind: "verified" });
      }
    },
    [],
  );

  const proceed = useCallback((): void => {
    if (world === null || holder === null || launch === undefined) return;
    stop();
    const controller = new AbortController();
    run.current = controller;
    const { signal } = controller;
    onStart?.();
    setPhase({ kind: "connecting", uri: null });
    const live = (): boolean => !signal.aborted;
    void (async () => {
      try {
        const context = await fetchRpContext(world, fetchImpl);
        // The context's lifetime, counted on this device's clock from now: a
        // skewed device clock never fails a fresh context. IDKit
        // (`rp_signature_expired`) and the issuer (`WORLD_ID_EXPIRED`) judge
        // the real expiry; this only stops polling a session left open.
        const lifetimeMs =
          Math.max(0, context.rp_context.expires_at - context.rp_context.created_at) * 1_000;
        const stopPollingAtMs = Date.now() + lifetimeMs + POLL_GRACE_MS;
        if (!live()) return;
        const session = await launch({
          appId: world.appId,
          action: world.action,
          environment: world.environment,
          rpContext: context.rp_context,
          holder,
        });
        if (!live()) return;
        setPhase({ kind: "connecting", uri: session.connectorURI });
        let result: unknown;
        for (;;) {
          const status = await session.poll(signal);
          if (!live()) return;
          if (status.type === "confirmed") {
            result = status.result;
            break;
          }
          if (status.type === "failed") {
            run.current = null;
            setPhase({
              kind: "failed",
              message: idkitFailure(status.error, world.environment === "staging"),
            });
            return;
          }
          if (status.type === "awaiting_confirmation") setPhase({ kind: "verifying", step: "app" });
          if (Date.now() >= stopPollingAtMs) {
            run.current = null;
            setPhase({ kind: "failed", message: "The World ID request expired." });
            return;
          }
          await sleep(pollMs, signal);
        }
        setPhase({ kind: "verifying", step: "issuer" });
        // The proof is bound to the wallet that started it: another wallet,
        // or a session this row dropped, never signs or posts it.
        const current = (signer: Address): void => {
          if (!live() || getAddress(signer) !== getAddress(holder)) {
            throw new Error("The wallet changed during World ID");
          }
        };
        await finish(
          {
            own: true,
            issuer: issuerOrigin(world.issuerUrl),
            request: async ({ holder: signer, now, sign }) => {
              current(signer);
              const credential = await requestWorldIdCredential({
                issuerUrl: world.issuerUrl,
                deployment,
                holder: signer,
                sign: (typed: CredentialSignable): Promise<Hex> => {
                  current(signer);
                  return sign(typed);
                },
                now,
                idkitResult: result,
                action: world.action,
                environment: world.environment,
                providerId: world.providerId,
                fetchImpl,
              });
              if (live()) setPhase({ kind: "verified" });
              return credential;
            },
          },
          controller,
        );
      } catch (error) {
        if (!live()) return;
        run.current = null;
        console.error("[xochi-widget] World ID connect failed", error);
        if (error instanceof CredentialIssuerRefusedError) {
          setPhase(refusedPhase(error.refusal, error.retryAtMs));
        } else {
          setPhase({ kind: "failed", message: "Could not reach World ID." });
        }
      }
    })();
  }, [world, holder, deployment, launch, fetchImpl, pollMs, onStart, stop, finish]);

  const proveAgain = useCallback((): void => {
    if (world === null || holder === null) return;
    stop();
    const controller = new AbortController();
    run.current = controller;
    setPhase({ kind: "verified" });
    void finish(worldIdRenewalSource(world, deployment, { own: true, fetchImpl }), controller);
  }, [world, holder, deployment, fetchImpl, stop, finish]);

  const start = useCallback((): void => setPhase({ kind: "disclosing" }), []);
  const cancel = useCallback((): void => {
    stop();
    setPhase({ kind: "idle" });
  }, [stop]);

  return { phase, nowMs, start, proceed, cancel, proveAgain };
}

/** What a screen reader hears as the row changes state. */
function announce(phase: WorldIdPhase, name: string): string {
  switch (phase.kind) {
    case "idle":
    case "disclosing":
      return "";
    case "connecting":
      return phase.uri === null ? `Connecting to ${name}` : `${name} is ready to scan`;
    case "verifying":
      return phase.step === "app" ? "Approve in World App" : `Checking your ${name} proof`;
    case "verified":
      return `Verified by ${name}`;
    case "failed":
      return `${name} failed: ${phase.message}`;
    case "used":
      return `${name} already verified a wallet`;
    case "unavailable":
      return `${name} is not answering`;
  }
}

/** `10:42 AM`: when World may answer again. */
function clock(ms: number): string {
  return new Date(Math.ceil(ms / 60_000) * 60_000).toLocaleTimeString(undefined, {
    timeStyle: "short",
  });
}

/** The QR code World App scans, drawn inline (no image request). */
function ConnectQr({ uri, label }: { uri: string; label: string }) {
  const { size, path } = buildQrSvg(uri, 4);
  return (
    <svg
      className="trust-world__qr"
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

export interface WorldIdRowProps {
  connect: WorldIdConnectState;
  world: WorldIdConfig;
  provider: ProviderDisplay;
  /** The provider's badge (`ProviderBadge`). */
  badge: ReactNode;
  /** The picker's flow is running (proving, confirming): Connect waits. */
  busy: boolean;
  /** The chain the record lands on (`Base Sepolia`). */
  network: string;
}

/** The World ID row and its states. */
export function WorldIdRow({ connect, world, provider, badge, busy, network }: WorldIdRowProps) {
  const { phase, nowMs } = connect;
  const root = useRef<HTMLDivElement | null>(null);
  const target = useRef<HTMLElement | null>(null);
  const simulator = world.environment === "staging";
  const app = simulator ? "the World ID simulator" : "World App";
  const stalledPrompt = useStalledPrompt(phase.kind === "verifying" && phase.step === "issuer");

  // A control that left with its state hands focus on, never to the page.
  useLayoutEffect(() => {
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    const inside = root.current !== null && active !== null && root.current.contains(active);
    if ((lost || inside) && target.current !== null && target.current !== active) {
      if (lost || !target.current.contains(active)) target.current.focus();
    }
  }, [
    phase.kind,
    phase.kind === "connecting" ? phase.uri : null,
    phase.kind === "verifying" ? phase.step : null,
  ]);

  const focusTarget = (element: HTMLElement | null) => {
    target.current = element;
  };
  const waitUntil =
    phase.kind === "unavailable" || phase.kind === "failed" ? (phase.retryAtMs ?? null) : null;
  const waiting = waitUntil !== null && nowMs < waitUntil;

  const body = ((): ReactNode => {
    switch (phase.kind) {
      case "idle":
        return null;
      case "disclosing":
        return (
          <div className="trust-world__panel">
            <p className="trust-world__line" id="world-id-reveals">
              {`Adds a permanent public record on ${network}. `}
              <InfoTip label="What the World ID record reveals">
                <p>
                  It shows this wallet belongs to a verified human. Anyone can read it; it cannot be
                  deleted.
                </p>
              </InfoTip>
            </p>
            <div className="trust-world__actions">
              <button
                ref={focusTarget}
                type="button"
                className="trust-button trust-button--primary"
                aria-describedby="world-id-reveals"
                onClick={connect.proceed}
              >
                Continue
              </button>
              <button type="button" className="trust-button" onClick={connect.cancel}>
                Cancel
              </button>
            </div>
          </div>
        );
      case "connecting":
        return (
          <div className="trust-world__panel">
            {phase.uri === null ? (
              <p className="trust-world__line" ref={focusTarget} tabIndex={-1}>
                Connecting to World ID…
              </p>
            ) : (
              <>
                <p className="trust-world__line">
                  {simulator ? "Use the simulator, not World App. " : `Scan with ${app}. `}
                  {simulator && (
                    <InfoTip label="Why the simulator is required" className="cd-info--inline">
                      <p>Staging answers only simulator.worldcoin.org. World App cannot.</p>
                    </InfoTip>
                  )}
                </p>
                {phase.uri !== "" && (
                  <ConnectQr uri={phase.uri} label={`World ID QR code for ${app}`} />
                )}
                <div className="trust-world__actions">
                  {phase.uri !== "" && (
                    <a
                      ref={focusTarget}
                      className="trust-button trust-world__open"
                      href={simulator ? simulatorHref(phase.uri) : phase.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {simulator ? "Open simulator" : "Open World App"}
                    </a>
                  )}
                  <button type="button" className="trust-button" onClick={connect.cancel}>
                    Cancel
                  </button>
                </div>
              </>
            )}
          </div>
        );
      case "verifying":
        return (
          <div className="trust-world__panel">
            <p className="trust-world__line" ref={focusTarget} tabIndex={-1}>
              {phase.step === "app"
                ? simulator
                  ? "Approve in the simulator."
                  : `Approve the request in ${app}.`
                : stalledPrompt
                  ? "No prompt? Turn off other wallet extensions, then retry."
                  : "Checking your World ID proof. Sign the request in your wallet."}
            </p>
            {phase.step === "app" && (
              <div className="trust-world__actions">
                <button type="button" className="trust-button" onClick={connect.cancel}>
                  Cancel
                </button>
              </div>
            )}
          </div>
        );
      case "verified":
        return (
          <div className="trust-world__panel">
            <p className="trust-world__line" ref={focusTarget} tabIndex={-1}>
              {busy
                ? "Verified by World ID. Proving your credential."
                : "Verified by World ID. Nothing was recorded yet."}
            </p>
            {!busy && (
              <div className="trust-world__actions">
                <button
                  type="button"
                  className="trust-button trust-button--primary"
                  onClick={connect.proveAgain}
                >
                  Prove with World ID
                </button>
              </div>
            )}
          </div>
        );
      case "failed":
        return (
          <div className="trust-world__panel">
            <p
              className="trust-world__line"
              data-tone={waiting ? "wait" : "bad"}
              ref={waiting ? focusTarget : undefined}
              tabIndex={waiting ? -1 : undefined}
            >
              {phase.refusal === undefined
                ? phase.message
                : refusalMessage(phase.refusal, phase.retryAtMs ?? null, nowMs, network)}
            </p>
            <div className="trust-world__actions">
              <button
                ref={waiting ? undefined : focusTarget}
                type="button"
                className="trust-button"
                disabled={waiting || busy}
                onClick={connect.proceed}
              >
                Try again
              </button>
              <button type="button" className="trust-button" onClick={connect.cancel}>
                Close
              </button>
            </div>
          </div>
        );
      case "used":
        return (
          <div className="trust-world__panel">
            <p className="trust-world__line" data-tone="bad" id="world-id-used">
              {`${WORLD_ID_USED_LINE} Prove from that wallet, or with another provider.`}
            </p>
            <div className="trust-world__actions">
              <button
                ref={focusTarget}
                type="button"
                className="trust-button"
                aria-describedby="world-id-used"
                onClick={connect.cancel}
              >
                Close
              </button>
            </div>
          </div>
        );
      case "unavailable":
        return (
          <div className="trust-world__panel">
            <p
              className="trust-world__line"
              data-tone="wait"
              ref={waiting ? focusTarget : undefined}
              tabIndex={waiting ? -1 : undefined}
            >
              {waiting && phase.retryAtMs !== null
                ? `World ID is not answering. Try again after ${clock(phase.retryAtMs)}.`
                : "World ID is not answering. Try again."}
            </p>
            <div className="trust-world__actions">
              <button
                ref={waiting ? undefined : focusTarget}
                type="button"
                className="trust-button"
                disabled={waiting || busy}
                onClick={connect.proceed}
              >
                {waiting && phase.retryAtMs !== null
                  ? `Try again after ${clock(phase.retryAtMs)}`
                  : "Try again"}
              </button>
              {/* Back to the picker's own Prove (World ID's steps hold its body). */}
              <button type="button" className="trust-button" onClick={connect.cancel}>
                Close
              </button>
            </div>
          </div>
        );
    }
  })();

  const tag =
    phase.kind === "verified"
      ? "verified"
      : phase.kind === "used"
        ? "already used"
        : phase.kind === "unavailable"
          ? "unavailable"
          : phase.kind === "failed"
            ? "failed"
            : phase.kind === "connecting"
              ? "connecting"
              : phase.kind === "verifying"
                ? "verifying"
                : null;

  return (
    <div ref={root} className="trust-world" data-state={phase.kind}>
      <div className="trust-provider__row trust-world__row">
        {badge}
        <span className="trust-provider__text">
          <span className="trust-provider__nameline">
            <span className="trust-provider__name">{provider.name}</span>
            {/* Its caption is the (i)'s note: the row stays one line. */}
            {provider.caption !== null && (
              <InfoTip label={`About ${provider.name}`}>
                <p>{provider.caption}</p>
              </InfoTip>
            )}
          </span>
        </span>
        {phase.kind === "idle" ? (
          <button
            ref={focusTarget}
            type="button"
            className="trust-button trust-world__connect"
            aria-label={`Connect ${provider.name}`}
            disabled={busy}
            onClick={connect.start}
          >
            Connect
          </button>
        ) : (
          tag !== null && (
            <span className="trust-world__state" data-state={phase.kind}>
              {tag}
            </span>
          )
        )}
      </div>
      <p role="status" className="sr-only">
        {announce(phase, provider.name)}
      </p>
      {body}
    </div>
  );
}
